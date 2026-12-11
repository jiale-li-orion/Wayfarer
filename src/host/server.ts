import net from "node:net";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { grace } from "../core/lifecycle";
import { WorkbenchServer } from "../workbench/server";
import type { BootstrappedMap } from "../runtime/bootstrap";
import {
  capabilities,
  HOST_METHODS,
  HOST_PROTOCOL,
  HOST_TOPICS,
  MAX_FRAME,
  type ClientRole,
  type EventFrame,
  type HandshakeArgs,
  type HandshakeResult,
  type Snapshot,
} from "./protocol";

export interface HostServerInput {
  runtime: BootstrappedMap;
  mapId: string;
  generation: string;
  socket: string;
  /** Map state root, reported in snapshots. */
  storage: string;
  /** Controller token; only a client that read the token file may stop the Host. */
  token: string;
  startedAt: number;
  /** Exit after this long with no connections and no running work. 0 disables. */
  idleMs?: number;
  eventHistory?: number;
  maxBuffered?: number;
  maxConnections?: number;
  log: (line: string) => void;
  onIdle?: (reason: string) => void;
  /** The controller asked to stop; the caller owns the full shutdown order. */
  onShutdown?: (reason: string) => void;
}

interface Connection {
  id: string;
  generation: string;
  socket: net.Socket;
  role: ClientRole;
  client: string;
  controller: boolean;
  attached: boolean;
  /** null means every topic; an empty set means none. */
  topics: Set<string> | null;
  pending: Set<Promise<void>>;
  buffer: string;
  resync: boolean;
  closed: boolean;
}

export class HostServer {
  private server?: net.Server;
  private readonly connections = new Map<string, Connection>();
  private sequence = 0;
  private history: EventFrame[] = [];
  private closed = false;
  private stopping?: Promise<void>;
  private idle?: NodeJS.Timeout;
  private workbench?: Promise<WorkbenchServer>;
  private workbenchPages = 0;
  private readonly eventHandler = (event: any) => this.publish(event);

  constructor(private readonly input: HostServerInput) {}

  async listen(): Promise<void> {
    if (process.platform !== "win32")
      await fs.mkdir(path.dirname(this.input.socket), { recursive: true });
    if (process.platform !== "win32")
      await fs.rm(this.input.socket, { force: true });
    const server = net.createServer((socket) => this.accept(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.input.socket, () => {
        server.off("error", reject);
        resolve();
      });
    });
    if (process.platform !== "win32")
      await fs.chmod(this.input.socket, 0o600).catch(() => {});
    this.input.runtime.core.on("event", this.eventHandler);
    this.rearmIdle();
    this.input.log(
      JSON.stringify({
        stage: "host.listen",
        socket: this.input.socket,
        mapId: this.input.mapId,
        generation: this.input.generation,
        pid: process.pid,
      }),
    );
  }

  stats() {
    return {
      pid: process.pid,
      generation: this.input.generation,
      mapId: this.input.mapId,
      socket: this.input.socket,
      state: this.closed ? "closed" : this.stopping ? "closing" : "running",
      connections: this.connections.size,
      attached: [...this.connections.values()].filter((c) => c.attached).length,
      pendingRequests: [...this.connections.values()].reduce(
        (sum, c) => sum + c.pending.size,
        0,
      ),
      events: this.sequence,
      idleMs: this.input.idleMs ?? 0,
    };
  }

  private accept(socket: net.Socket) {
    if (this.closed || this.connections.size >= (this.input.maxConnections ?? 16)) {
      socket.end(JSON.stringify({ error: "Host is closing" }) + "\n");
      return;
    }
    const connection: Connection = {
      id: randomUUID(),
      generation: randomUUID(),
      socket,
      role: "user",
      client: "unknown",
      controller: false,
      attached: false,
      topics: null,
      pending: new Set(),
      buffer: "",
      resync: false,
      closed: false,
    };
    this.connections.set(connection.generation, connection);
    socket.setNoDelay?.(true);
    socket.on("data", (chunk) => this.receive(connection, chunk.toString("utf8")));
    socket.on("error", () => this.release(connection, "socket-error"));
    socket.on("close", () => this.release(connection, "disconnect"));
    socket.on("drain", () => {
      if (!connection.resync) return;
      connection.resync = false;
      this.send(connection, {
        event: { type: "resync", reason: "backlog" },
        seq: this.sequence,
      });
    });
    this.send(connection, {
      ready: {
        protocol: HOST_PROTOCOL,
        host: {
          pid: process.pid,
          generation: this.input.generation,
          mapId: this.input.mapId,
          startedAt: this.input.startedAt,
          socket: this.input.socket,
        },
        capabilities: capabilities(),
      },
    });
    this.rearmIdle();
  }

  private receive(connection: Connection, chunk: string) {
    if (connection.closed) return;
    connection.buffer += chunk;
    if (connection.buffer.length > MAX_FRAME) {
      this.send(connection, { error: "Frame too large" });
      connection.socket.destroy();
      return;
    }
    for (;;) {
      const end = connection.buffer.indexOf("\n");
      if (end < 0) return;
      const line = connection.buffer.slice(0, end);
      connection.buffer = connection.buffer.slice(end + 1);
      if (!line.trim()) continue;
      let frame: any;
      try {
        frame = JSON.parse(line);
      } catch {
        this.send(connection, { error: "Malformed frame" });
        continue;
      }
      void this.handle(connection, frame);
    }
  }

  private async handle(connection: Connection, frame: any) {
    const id = frame?.id;
    const method = frame?.method;
    if (typeof method !== "string") {
      this.send(connection, { id, error: "Missing method" });
      return;
    }
    const request = (async () => {
      try {
        const result = await this.route(connection, method, frame.args ?? {}, id);
        if (id !== undefined) this.send(connection, { id, result });
      } catch (error) {
        this.input.log(
          JSON.stringify({
            stage: "host.request",
            method,
            client: connection.client,
            error: String(error),
          }),
        );
        this.send(connection, { id, error: String((error as Error)?.message ?? error) });
      }
    })();
    const tracked = request.finally(() => connection.pending.delete(tracked));
    connection.pending.add(tracked);
  }

  private async route(
    connection: Connection,
    method: string,
    args: any,
    id: unknown,
  ): Promise<unknown> {
    switch (method) {
      case "handshake":
        return this.handshake(connection, args);
      case "ping":
        return {
          pid: process.pid,
          generation: this.input.generation,
          mapId: this.input.mapId,
          connections: this.connections.size,
          lastEvent: this.sequence,
          request: id,
        };
      case "snapshot":
        this.requireAttached(connection);
        return this.snapshot();
      case "roots": {
        this.requireAttached(connection);
        // The folders an MCP client may bind this map to. Only a user-side
        // caller (the window or the launcher) knows them.
        if (connection.role !== "user")
          throw Error("Only a user client may publish workspace roots");
        const roots = Array.isArray(args?.roots) ? args.roots : [];
        return { roots: this.input.runtime.setRoots(roots) };
      }
      case "subscribe": {
        this.requireAttached(connection);
        const topics = Array.isArray(args.topics) ? args.topics : HOST_TOPICS;
        for (const topic of topics)
          if (!HOST_TOPICS.includes(topic))
            throw Error(`Unknown topic ${topic}`);
        connection.topics = new Set(topics);
        this.replay(connection, args.since);
        return { subscribed: topics, lastEvent: this.sequence };
      }
      case "unsubscribe":
        this.requireAttached(connection);
        connection.topics = new Set();
        return { subscribed: [], lastEvent: this.sequence };
      case "openWorkbench": {
        this.requireAttached(connection);
        if (!connection.controller) throw Error("Only the controller may open Workbench");
        return { url: (await this.openWorkbench()).url };
      }
      case "shutdown": {
        this.requireAttached(connection);
        if (!connection.controller)
          throw Error("Only the controller may stop the Host");
        setImmediate(() => this.input.onShutdown?.("request"));
        return { stopping: true, request: id };
      }
      default:
        return this.dispatch(connection, method, args);
    }
  }

  private openWorkbench(): Promise<WorkbenchServer> {
    if (this.workbench) return this.workbench;
    const core = this.input.runtime.core;
    const client = randomUUID();
    const host = this;
    const call = (method: string, args: Record<string, unknown>) =>
      core.dispatch(method, args, "user", client);
    core.attachClient(client);
    this.workbench = WorkbenchServer.start({
      mapId: this.input.mapId,
      log: this.input.log,
      onPageCount: (count) => {
        this.workbenchPages = count;
        this.rearmIdle();
      },
      channel: {
        mapId: this.input.mapId,
        pid: process.pid,
        generation: this.input.generation,
        get lastEvent() { return host.sequence; },
        snapshot: () => this.snapshot(),
        systemResources: (endpoints) => call("systemResources", {
          endpoints: endpoints ?? core.endpoints.configs().map((e) => e.id),
          trends: false,
        }),
        jobsPage: (cursor, limit) => call("jobsPage", { cursor, limit }),
        job: (id, fields) => call("job", { id, fields }),
        jobControl: (id, action) => call("jobControl", { id, action }),
        operation: (operationId) => call("operation", { operationId }),
        list: (ref, cursor) => call("list", { ref, cursor }),
        stat: (ref) => call("stat", { ref }),
        read: async (ref, offset, length) =>
          Buffer.from((await call("read", { ref, offset, length })).data, "base64"),
        onEvent: (listener) => {
          const forward = (event: EventFrame["event"]) =>
            listener({ event, seq: this.sequence });
          core.on("event", forward);
          return () => core.off("event", forward);
        },
        close: () => core.releaseClient(client),
      },
    }).catch((error: unknown) => {
      core.releaseClient(client);
      this.workbench = undefined;
      throw error;
    });
    return this.workbench;
  }

  private async dispatch(
    connection: Connection,
    method: string,
    args: any,
  ): Promise<unknown> {
    this.requireAttached(connection);
    const spec = Object.hasOwn(HOST_METHODS, method) && HOST_METHODS[method];
    if (!spec) throw Error(`Method ${method} is not wired on the Host`);
    if (connection.role === "agent" && !spec.agents)
      throw Error(`${method} requires a user client`);
    if (spec.mutating) {
      if (typeof args?.operationId !== "string" || !args.operationId)
        throw Error("operationId is required for a mutating request");
    }
    return this.input.runtime.core.dispatch(
      method,
      args,
      connection.role === "agent" ? "agent" : "user",
      connection.generation,
    );
  }

  private requireAttached(connection: Connection) {
    if (!connection.attached) throw Error("Handshake is required first");
  }

  private async handshake(
    connection: Connection,
    args: HandshakeArgs,
  ): Promise<HandshakeResult> {
    if (connection.attached) throw Error("Connection already handshaked");
    if (Number(args?.protocol) !== HOST_PROTOCOL)
      throw Error(
        `Protocol ${args?.protocol} is not supported (host ${HOST_PROTOCOL})`,
      );
    connection.client = String(args.client ?? "unknown");
    connection.role = args.role === "agent" ? "agent" : "user";
    connection.controller = this.matchesToken(args.token);
    if (process.platform === "win32" && !connection.controller)
      throw Error("Host session token is required");
    connection.attached = true;
    this.input.runtime.core.attachClient(connection.generation);
    const resumed = typeof args.generation === "string" && !!args.generation;
    if (typeof args.since === "number") this.replay(connection, args.since);
    this.input.log(
      JSON.stringify({
        stage: "host.handshake",
        client: connection.client,
        role: connection.role,
        resumed,
        since: args.since ?? null,
      }),
    );
    return {
      protocol: HOST_PROTOCOL,
      client: connection.client,
      role: connection.role,
      connection: connection.generation,
      resumed,
      // A reconnecting client asks for what it missed; a fresh one needs the map.
      snapshot: typeof args.since === "number" ? undefined : await this.snapshot(),
      lastEvent: this.sequence,
    };
  }

  private matchesToken(token?: string): boolean {
    if (typeof token !== "string" || !this.input.token) return false;
    const a = Buffer.from(token);
    const b = Buffer.from(this.input.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private replay(connection: Connection, since?: number) {
    if (typeof since !== "number" || since > this.sequence) return;
    const oldest = this.history[0]?.seq ?? this.sequence + 1;
    if (since + 1 < oldest) {
      this.send(connection, {
        event: { type: "resync", reason: "unknown-cursor" },
        seq: this.sequence,
      });
      return;
    }
    for (const frame of this.history)
      if (frame.seq > since) this.send(connection, frame);
  }

  async snapshot(): Promise<Snapshot> {
    const core = this.input.runtime.core;
    const page = await core.jobs.page(undefined, 100);
    return {
      map: {
        id: this.input.mapId,
        pid: process.pid,
        generation: this.input.generation,
        storage: this.input.storage,
        startedAt: this.input.startedAt,
      },
      endpoints: core.endpoints.configs(),
      jobs: page,
      jobStats: core.jobs.stats(),
      connections: this.connections.size,
      lastEvent: this.sequence,
    };
  }

  private publish(event: any) {
    if (this.closed) return;
    const seq = ++this.sequence;
    const frame: EventFrame = { event, seq };
    this.history.push(frame);
    const limit = this.input.eventHistory ?? 256;
    if (this.history.length > limit)
      this.history.splice(0, this.history.length - limit);
    for (const connection of this.connections.values()) {
      if (!connection.attached || connection.closed) continue;
      if (connection.topics && !connection.topics.has(event?.type)) continue;
      this.send(connection, frame);
    }
    this.rearmIdle();
  }

  private send(connection: Connection, frame: unknown) {
    if (connection.closed || connection.socket.destroyed) return;
    if (
      connection.socket.writableLength >
      (this.input.maxBuffered ?? 4 * 1024 * 1024)
    ) {
      // A slow consumer reads a snapshot later instead of buffering forever.
      connection.resync = true;
      return;
    }
    connection.socket.write(JSON.stringify(frame) + "\n");
  }

  private release(connection: Connection, reason: string) {
    if (connection.closed) return;
    connection.closed = true;
    this.connections.delete(connection.generation);
    if (connection.attached) {
      this.input.runtime.core.releaseClient(connection.generation);
      this.input.log(
        JSON.stringify({
          stage: "host.disconnect",
          client: connection.client,
          reason,
        }),
      );
    }
    this.rearmIdle();
  }

  private rearmIdle() {
    clearTimeout(this.idle);
    this.idle = undefined;
    const idleMs = this.input.idleMs ?? 0;
    if (this.closed || !idleMs) return;
    if (this.connections.size || this.workbenchPages) return;
    if (this.input.runtime.core.hasBackgroundJobs()) return;
    this.idle = setTimeout(() => {
      this.idle = undefined;
      if (this.closed || this.connections.size || this.workbenchPages) return;
      if (this.input.runtime.core.hasBackgroundJobs()) return;
      this.input.onIdle?.("idle");
    }, idleMs);
    this.idle.unref?.();
  }

  stop(reason: string, deadline = Date.now() + 5000): Promise<void> {
    return (this.stopping ??= this.close(reason, deadline));
  }

  private async close(reason: string, deadline: number): Promise<void> {
    this.closed = true;
    clearTimeout(this.idle);
    this.idle = undefined;
    this.input.runtime.core.off("event", this.eventHandler);
    const connections = [...this.connections.values()];
    // Stop accepting first, but do not wait for the listening socket to report
    // closed: net.Server.close() only calls back once every connection is gone,
    // and the connections below are closed after this point.
    const listening = new Promise<void>((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
    }).catch(() => {});
    for (const connection of connections)
      this.send(connection, { event: { type: "shutdown", reason } });
    for (const connection of connections) connection.socket.end();
    const pending = connections.flatMap((connection) => [
      ...connection.pending,
    ]);
    await grace(
      Promise.allSettled(pending),
      () => {
        for (const connection of connections) connection.socket.destroy();
      },
      Math.max(0, deadline - Date.now()),
    );
    for (const connection of connections) {
      connection.socket.destroy();
      this.release(connection, "shutdown");
    }
    await (await this.workbench?.catch(() => undefined))?.close();
    await grace(listening, () => {}, 1000);
    if (process.platform !== "win32")
      await fs.rm(this.input.socket, { force: true }).catch(() => {});
    this.input.log(
      JSON.stringify({ stage: "host.closed", reason, stats: this.stats() }),
    );
  }
}
