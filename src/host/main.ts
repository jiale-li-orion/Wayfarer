import fs from "node:fs/promises";
import { appendFileSync, existsSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { bootstrapMap, type MapLimits } from "../runtime/bootstrap";
import type { EndpointConfig, Ref } from "../shared/types";
import { HostClient } from "./client";
import { MapOwner, OwnerConflict, describeOwner } from "./owner";
import {
  HOST_PROTOCOL,
  hostSocket,
  logPath,
  statusPath,
  tokenPath,
  type HostStatus,
} from "./protocol";
import { HostServer } from "./server";
import { allowsHostAgent } from "./protocol";

/**
 * Independent Host entry.
 *
 * Order matters and is the whole point of this file: identify the previous
 * owner, wait if the caller asked for an explicit switch, take exclusive
 * ownership of the exact map directory, and only then let Core load its
 * journal and resume interrupted work. Shutdown reverses it: stop accepting,
 * let Core converge and persist, release ownership, publish the final state.
 */
interface Args {
  [key: string]: string | boolean | undefined;
}

function parse(argv: string[]): Args {
  const args: Args = {};
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      args[key] = true;
      continue;
    }
    args[key] = next;
    index++;
  }
  return args;
}

const text = (args: Args, key: string, fallback?: string) =>
  typeof args[key] === "string" ? (args[key] as string) : fallback;
const number = (args: Args, key: string, fallback: number) => {
  const value = Number(text(args, key));
  return Number.isFinite(value) ? value : fallback;
};
const flag = (args: Args, key: string) => args[key] === true || args[key] === "true";

function emit(frame: unknown) {
  process.stdout.write(JSON.stringify(frame) + "\n");
}

async function readJson<T>(value: string): Promise<T> {
  const source = value.startsWith("@") ? await fs.readFile(value.slice(1), "utf8") : value;
  return JSON.parse(source);
}

function resolveHelper(args: Args): string {
  const given = text(args, "helper");
  if (given) return path.resolve(given);
  const candidates = [
    path.join(__dirname, "helpers", "endpoint.py"),
    path.join(__dirname, "..", "..", "helpers", "endpoint.py"),
  ];
  for (const candidate of candidates)
    if (existsSync(candidate)) return candidate;
  return candidates[0];
}

async function main() {
  const args = parse(process.argv.slice(2));
  const storage = text(args, "storage");
  const mapId = text(args, "map-id");
  if (!storage || !mapId) {
    emit({ error: "usage: --storage <dir> --map-id <id> [--helper <path>]" });
    process.exitCode = 2;
    return;
  }
  const storageRoot = path.resolve(storage);
  const globalStorage = path.resolve(
    text(args, "global-storage") ?? path.dirname(storageRoot),
  );
  const socket = text(args, "socket") ?? hostSocket(storageRoot, mapId);
  if (flag(args, "attach")) {
    const status = await readStatus(storageRoot);
    if (status) {
      try {
        const client = await HostClient.connect(status.socket, {
          client: "launcher",
          token: await fs.readFile(tokenPath(storageRoot), "utf8"),
          timeoutMs: 3000,
        });
        await client.request("ping", {}, 3000);
        client.close();
        emit({
          attached: {
            pid: status.pid,
            generation: status.generation,
            socket: status.socket,
            mapId: status.mapId,
          },
        });
        return;
      } catch {}
    }
    emit({ attached: null });
    process.exitCode = 4;
    return;
  }

  const generation = randomUUID();
  const token = randomUUID();
  const takeOver = flag(args, "takeover");
  let owner: MapOwner;
  try {
    owner = await MapOwner.claim(storageRoot, {
      mapId,
      generation,
      waitMs: takeOver ? number(args, "wait-ms", 30000) : 0,
      onWait: (current) =>
        emit({
          waiting: {
            pid: current.pid,
            kind: current.kind,
            generation: current.generation,
          },
        }),
    });
  } catch (error) {
    if (error instanceof OwnerConflict) {
      const running = await describeOwner(storageRoot).catch(() => undefined);
      emit({
        conflict: {
          owner: error.owner,
          running: running ?? null,
          socket,
        },
      });
      process.exitCode = 3;
      return;
    }
    throw error;
  }

  const logFile = logPath(storageRoot);
  const log = (line: string) => {
    try {
      appendFileSync(logFile, line.trimEnd() + "\n", { mode: 0o600 });
    } catch {}
    if (process.env.WAYFARER_HOST_DEBUG) process.stderr.write(line + "\n");
  };
  const limits = text(args, "limits")
    ? await readJson<MapLimits>(text(args, "limits")!)
    : undefined;
  const endpoints = text(args, "endpoints")
    ? await readJson<EndpointConfig[]>(text(args, "endpoints")!)
    : [];
  // Folders an MCP client may bind this map to. A Host cannot see the caller's
  // workspace, so they arrive with the launch and may be replaced later.
  const roots = text(args, "roots")
    ? await readJson<Ref[]>(text(args, "roots")!)
    : [];

  const runtime = await bootstrapMap({
    storage: storageRoot,
    mapId,
    helper: resolveHelper(args),
    globalStorage,
    workspaceName: text(args, "name") ?? mapId,
    limits,
    endpoints,
    // A Host never reads VS Code settings; the caller handed the endpoint set.
    importEndpoints: [],
    startMcp: flag(args, "start-mcp"),
    allowAgent: allowsHostAgent,
    workspaceRoots: () => roots,
    watchMachines: flag(args, "watch-machines"),
    log,
  }).catch(async (error: unknown) => {
    log(JSON.stringify({ stage: "host.bootstrap", error: String(error) }));
    await owner.release();
    throw error;
  });

  const server = new HostServer({
    runtime,
    mapId,
    generation,
    socket,
    storage: storageRoot,
    token,
    startedAt: Date.now(),
    idleMs: number(args, "idle-ms", 0),
    log,
    onIdle: () => void shutdown("idle"),
    onShutdown: () => void shutdown("request"),
  });

  let stopping: Promise<void> | undefined;
  const shutdown = (reason: string) =>
    (stopping ??= (async () => {
      await server.stop(reason);
      await runtime.dispose();
      // Release the directory only after Core has converged and persisted.
      await fs.rm(statusPath(storageRoot), { force: true });
      await fs.rm(tokenPath(storageRoot), { force: true });
      await owner.release();
      emit({
        stopped: {
          reason,
          pid: process.pid,
          mapId,
          stats: server.stats(),
        },
      });
      process.exit(0);
    })());

  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => void shutdown(signal.toLowerCase()));

  try {
    await server.listen();
  } catch (error) {
    log(JSON.stringify({ stage: "host.listen", error: String(error) }));
    await runtime.dispose();
    await owner.release();
    throw error;
  }
  const status: HostStatus = {
    pid: process.pid,
    generation,
    mapId,
    storage: storageRoot,
    socket,
    startedAt: Date.now(),
    protocol: HOST_PROTOCOL,
  };
  await fs.writeFile(tokenPath(storageRoot), token, { mode: 0o600 });
  const pendingStatus = statusPath(storageRoot) + ".tmp";
  await fs.writeFile(pendingStatus, JSON.stringify(status, null, 2), { mode: 0o600 });
  await fs.rename(pendingStatus, statusPath(storageRoot));
  emit({ ready: status });
}

async function readStatus(storage: string): Promise<HostStatus | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(statusPath(storage), "utf8"));
    if (!Number.isInteger(parsed?.pid)) return undefined;
    return parsed as HostStatus;
  } catch {
    return undefined;
  }
}

void main().catch((error) => {
  emit({ error: String(error?.stack ?? error) });
  process.exitCode = 1;
});
