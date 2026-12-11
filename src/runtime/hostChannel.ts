import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { HostClient } from "../host/client";
import {
  HOST_PROTOCOL,
  hostSocket,
  statusPath,
  tokenPath,
  type EventFrame,
  type HostStatus,
  type Snapshot,
} from "../host/protocol";
import { describeOwner } from "../host/owner";
import type { EndpointConfig, Entry, Job, Ref } from "../shared/types";

/**
 * The VS Code side of a map that lives in a Host process.
 *
 * This module deliberately imports nothing from `vscode`: the window decides
 * whether to use it, but the channel itself is testable with plain node. It
 * owns exactly two responsibilities — getting a Host for a map (attach to a
 * live one, otherwise launch it and wait for `ready`) and turning the narrow
 * map surface the canvas needs into requests.
 */
export interface HostChannelOptions {
  storage: string;
  mapId: string;
  /** Extension root; the built Host bundle is `dist/host.cjs` below it. */
  extensionPath?: string;
  /** Entry to launch. Tests pass the TypeScript entry with `execArgv`. */
  entry?: string;
  execArgv?: string[];
  helper?: string;
  endpoints?: EndpointConfig[];
  limits?: unknown;
  /** Folders MCP clients may bind this map to; the Host cannot read them itself. */
  roots?: Ref[];
  /** Start the WSL/SSH MCP relay inside the Host, so agents outlive the window. */
  mcp?: boolean;
  /** Idle exit after the last client leaves and no job is busy. 0 keeps it up. */
  idleMs?: number;
  client?: string;
  log?: (line: string) => void;
  /** Reuse a live Host for this map instead of launching a second one. */
  attach?: boolean;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface TransferRequest {
  sources: Ref[];
  target: Ref;
  mode: "copy" | "move";
  conflict: "skip" | "rename" | "overwrite";
  [key: string]: unknown;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function readStatus(storage: string): Promise<HostStatus | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(statusPath(storage), "utf8"));
    return Number.isInteger(parsed?.pid) ? (parsed as HostStatus) : undefined;
  } catch {
    return undefined;
  }
}

export class HostChannel {
  private readonly listeners = new Set<(frame: EventFrame) => void>();
  private readonly off: () => void;
  private ended = false;

  private constructor(
    readonly client: HostClient,
    readonly mapId: string,
    readonly socket: string,
    readonly status: HostStatus | undefined,
    readonly launched: ChildProcess | undefined,
    private readonly options: HostChannelOptions,
  ) {
    this.off = client.onEvent((frame) => {
      for (const listener of this.listeners) listener(frame);
    });
  }

  /**
   * Return a channel for `mapId`, launching a Host only when none is running.
   * A conflict frame means another process won the directory; the caller joins
   * it instead of starting a second executor.
   */
  static async open(options: HostChannelOptions): Promise<HostChannel> {
    const storage = path.resolve(options.storage);
    const socket = hostSocket(storage, options.mapId);
    const timeout = options.timeoutMs ?? 20000;
    const log = options.log ?? (() => {});
    if (options.attach !== false) {
      const live = await readStatus(storage);
      if (live?.mapId === options.mapId && alive(live.pid)) {
        try {
          const client = await HostClient.connect(live.socket || socket, {
            client: options.client ?? "vscode",
            token: await token(storage),
            timeoutMs: Math.min(timeout, 5000),
          });
          log(`host.attach pid=${live.pid} generation=${client.generation}`);
          return new HostChannel(client, options.mapId, live.socket || socket, live, undefined, options);
        } catch (error) {
          log(`host.attach.failed ${String(error)}`);
        }
      }
    }
    const { child, ready } = await launch(options, storage, socket, timeout);
    const client = await HostClient.connect(ready.socket, {
      client: options.client ?? "vscode",
      token: await token(storage),
      timeoutMs: timeout,
    });
    log(`host.launch pid=${ready.pid} generation=${client.generation}`);
    return new HostChannel(client, options.mapId, ready.socket, ready, child, options);
  }

  get generation() {
    return this.client.generation;
  }

  get pid() {
    return this.client.ready.host.pid;
  }

  get lastEvent() {
    return this.client.lastEvent;
  }

  view(): Promise<any> {
    return this.client.request("view");
  }

  setView(args: Record<string, unknown>): Promise<any> {
    return this.client.request("setView", args);
  }

  navigate(ref?: Ref): Promise<any> {
    return this.client.request("navigate", ref ? { ref } : {});
  }

  history(direction: number): Promise<any> {
    return this.client.request("history", { direction });
  }

  list(
    ref: Ref,
    cursor?: string,
    refresh?: boolean,
  ): Promise<{ entries: Entry[]; cursor?: string }> {
    return this.client.request("list", { ref, cursor, refresh });
  }

  stat(ref: Ref): Promise<Entry> {
    return this.client.request("stat", { ref });
  }

  async read(ref: Ref, offset = 0, length = 1048576): Promise<Buffer> {
    const answer = await this.client.request<{ data: string; encoding: string }>(
      "read",
      { ref, offset, length },
    );
    return Buffer.from(answer.data, "base64");
  }

  jobsPage(cursor?: string, limit?: number): Promise<any> {
    return this.client.request("jobsPage", { cursor, limit });
  }

  /** Machine summary. `trends` stays off until the detail pages move over. */
  systemResources(endpoints?: string[], trends = false): Promise<{ machines: any[] }> {
    return this.client.request("systemResources", { endpoints, trends });
  }

  job(id: string, fields?: string[]): Promise<any> {
    return this.client.request("job", fields ? { id, fields } : { id });
  }

  jobControl(id: string, action: "pause" | "resume" | "cancel"): Promise<Job> {
    // Control is a mutating request, so it carries its own durable identity.
    return this.client.request("jobControl", {
      id,
      action,
      operationId: `control-${randomUUID()}`,
    });
  }

  operation(operationId: string): Promise<any> {
    return this.client.request("operation", { operationId });
  }

  /** Replace the folders MCP clients may match this map against. */
  setRoots(roots: Ref[]): Promise<{ roots: Ref[] }> {
    return this.client.request("roots", { roots });
  }

  openWorkbench(): Promise<{ url: string }> {
    return this.client.request("openWorkbench");
  }

  snapshot(): Promise<Snapshot> {
    return this.client.request("snapshot");
  }

  subscribe(topics?: string[], since?: number): Promise<unknown> {
    return this.client.subscribe(topics, since);
  }

  /**
   * Submit durable work. `operationId` is chosen by the caller and stored
   * before the request leaves, so a window that dies mid-flight can come back
   * and ask for the same receipt.
   */
  async transfer(input: TransferRequest, operationId: string): Promise<Job> {
    return this.client.request<Job>("transfer", { ...input, operationId });
  }

  onEvent(listener: (frame: EventFrame) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Ask the Host to stop. Only the controller may, so the token is read. */
  async stop(reason = "client"): Promise<void> {
    const owned = await token(path.resolve(this.options.storage));
    await this.client
      .request("shutdown", { reason, token: owned }, 5000)
      .catch(() => {});
  }

  /** Leave the Host running: closing a window must not cancel work. */
  close() {
    if (this.ended) return;
    this.ended = true;
    this.off();
    this.listeners.clear();
    this.client.close();
  }
}

async function token(storage: string) {
  return fs.readFile(tokenPath(storage), "utf8").catch(() => undefined);
}

interface Launched {
  child: ChildProcess;
  ready: HostStatus;
}

async function launch(
  options: HostChannelOptions,
  storage: string,
  socket: string,
  timeout: number,
): Promise<Launched> {
  const extensionPath = options.extensionPath
    ? path.resolve(options.extensionPath)
    : undefined;
  const entry =
    options.entry ??
    (extensionPath ? path.join(extensionPath, "dist", "host.cjs") : undefined);
  if (!entry) throw Error("HostChannel needs an entry or an extensionPath");
  const args = [
    ...(options.execArgv ?? []),
    entry,
    "--storage",
    storage,
    "--map-id",
    options.mapId,
    "--global-storage",
    path.dirname(storage),
    "--socket",
    socket,
    "--idle-ms",
    String(options.idleMs ?? 0),
  ];
  if (options.helper) args.push("--helper", path.resolve(options.helper));
  if (options.mcp) args.push("--start-mcp");
  if (options.roots?.length) args.push("--roots", JSON.stringify(options.roots));
  if (options.endpoints?.length)
    args.push("--endpoints", JSON.stringify(options.endpoints));
  if (options.limits) args.push("--limits", JSON.stringify(options.limits));

  const child = spawn(process.execPath, args, {
    cwd: extensionPath ?? process.cwd(),
    env: { ...process.env, ...options.env, ELECTRON_RUN_AS_NODE: "1" },
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  });
  let spawnError: Error | undefined;
  let exitCode: number | null | undefined;
  child.once("error", (error) => { spawnError = error; });
  child.once("exit", (code) => { exitCode = code; });
  child.unref();

  // A detached process cannot use its launcher's pipes as a readiness channel.
  // The Host publishes the status only after its socket and token are ready.
  const deadline = Date.now() + timeout;
  for (;;) {
    if (spawnError) throw spawnError;
    const ready = await readStatus(storage);
    if (
      ready?.mapId === options.mapId &&
      alive(ready.pid) &&
      (ready.pid === child.pid || options.attach !== false)
    )
      return { child, ready };
    if (exitCode !== undefined && exitCode !== 3)
      throw Error(`Host exited with ${exitCode} before ready; see host.log`);
    if (Date.now() >= deadline) {
      if (exitCode === undefined) child.kill();
      throw Error(`Host for map ${options.mapId} did not become ready; see host.log`);
    }
    await delay(40);
  }
}

/** Finish the prior Host before the window loads the same journal. */
export async function handoffHost(storage: string, mapId: string): Promise<void> {
  const owner = await describeOwner(storage);
  if (owner?.kind !== "host") return;
  const status = await readStatus(storage);
  if (status?.mapId !== mapId || status.pid !== owner.pid)
    throw Error("Host is starting; retry the window mode after it is ready");
  const client = await HostClient.connect(status.socket, {
    client: "window-handoff",
    token: await token(storage),
    timeoutMs: 5000,
  });
  try {
    await client.request("shutdown", { reason: "window-handoff" }, 5000);
  } finally {
    client.close();
  }
  const deadline = Date.now() + 10000;
  while ((await describeOwner(storage))?.generation === owner.generation) {
    if (Date.now() >= deadline) throw Error("Host has not released the map");
    await delay(50);
  }
}

export const HOST_PROTOCOL_VERSION = HOST_PROTOCOL;
