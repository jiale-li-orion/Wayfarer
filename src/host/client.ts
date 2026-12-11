import net from "node:net";
import { randomUUID } from "node:crypto";
import {
  HOST_PROTOCOL,
  type ClientRole,
  type EventFrame,
  type HandshakeArgs,
  type HandshakeResult,
  type ReadyFrame,
  type Snapshot,
} from "./protocol";

export interface HostClientOptions {
  /** Name shown in host logs: vscode, workbench, codex, dsh. */
  client: string;
  role?: ClientRole;
  /** Previous connection generation, when reconnecting. */
  generation?: string;
  /** Last event sequence already applied. */
  since?: number;
  token?: string;
  timeoutMs?: number;
}

/**
 * Thin client for the Host contract. Every caller keeps three identities:
 * a request `id` (per call), a connection generation (per socket) and the
 * `operationId` it chose for durable work. Losing the socket costs the first
 * two; the third is what makes a replay return the same receipt.
 */
export class HostClient {
  private sequence = 0;
  private closed = false;
  private buffer = "";
  private pending = new Map<
    string,
    { resolve: (value: any) => void; reject: (error: Error) => void }
  >();
  private listeners = new Set<(frame: EventFrame) => void>();
  handshake!: HandshakeResult;
  private constructor(
    private readonly socket: net.Socket,
    readonly ready: ReadyFrame["ready"],
  ) {
    socket.on("data", (chunk) => this.receive(chunk.toString("utf8")));
    socket.on("error", (error) => this.failAll(error));
    socket.on("close", () => {
      this.closed = true;
      this.failAll(Error("Host connection closed"));
    });
  }

  static async connect(
    socketPath: string,
    options: HostClientOptions,
  ): Promise<HostClient> {
    const socket = net.createConnection(socketPath);
    try {
      socket.setNoDelay?.(true);
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", reject);
      });
      const timeout = options.timeoutMs ?? 15000;
      const ready = await new Promise<ReadyFrame["ready"]>((resolve, reject) => {
        let buffer = "";
        const timer = setTimeout(
          () => reject(Error("Host did not send ready")),
          timeout,
        );
        const onData = (chunk: Buffer) => {
          buffer += chunk.toString("utf8");
          const end = buffer.indexOf("\n");
          if (end < 0) return;
          clearTimeout(timer);
          socket.off("data", onData);
          try {
            const frame = JSON.parse(buffer.slice(0, end));
            if (!frame.ready) throw Error("Unexpected first frame");
            resolve(frame.ready);
          } catch (error) {
            reject(error as Error);
          }
        };
        socket.on("data", onData);
      });
      if (ready.protocol !== HOST_PROTOCOL)
        throw Error(`Host protocol ${ready.protocol} does not match ${HOST_PROTOCOL}`);
      const handshakeArgs: HandshakeArgs = {
        client: options.client,
        protocol: HOST_PROTOCOL,
        role: options.role ?? "user",
        generation: options.generation,
        since: options.since,
        token: options.token,
      };
      const client = new HostClient(socket, ready);
      client.handshake = await client.request<HandshakeResult>(
        "handshake",
        handshakeArgs,
        timeout,
      );
      if (typeof options.since === "number") client.sequence = options.since;
      return client;
    } catch (error) {
      socket.destroy();
      throw error;
    }
  }

  get generation() {
    return this.handshake.connection;
  }

  get lastEvent() {
    return this.sequence;
  }

  request<T = any>(
    method: string,
    args: any = {},
    timeoutMs = 60000,
  ): Promise<T> {
    if (this.closed) return Promise.reject(Error("Host connection closed"));
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.socket.write(JSON.stringify({ id, method, args }) + "\n");
    });
  }

  subscribe(topics?: string[], since?: number): Promise<unknown> {
    return this.request("subscribe", { topics, since });
  }

  onEvent(listener: (frame: EventFrame) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): Promise<Snapshot> {
    return this.request("snapshot");
  }

  /** Wait for one event of a type, or for a predicate to accept a frame. */
  next(
    predicate: (frame: EventFrame) => boolean,
    timeoutMs = 30000,
  ): Promise<EventFrame> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(Error("Timed out waiting for a host event"));
      }, timeoutMs);
      const off = this.onEvent((frame) => {
        if (!predicate(frame)) return;
        clearTimeout(timer);
        off();
        resolve(frame);
      });
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.socket.end();
    this.failAll(Error("Host connection closed"));
  }

  private receive(chunk: string) {
    this.buffer += chunk;
    for (;;) {
      const end = this.buffer.indexOf("\n");
      if (end < 0) return;
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      if (!line.trim()) continue;
      let frame: any;
      try {
        frame = JSON.parse(line);
      } catch {
        continue;
      }
      if (frame.event) {
        if (typeof frame.seq === "number") this.sequence = frame.seq;
        for (const listener of this.listeners) listener(frame);
        continue;
      }
      if (frame.id !== undefined) {
        const entry = this.pending.get(frame.id);
        if (!entry) continue;
        this.pending.delete(frame.id);
        if (frame.error !== undefined) entry.reject(Error(String(frame.error)));
        else entry.resolve(frame.result);
      }
    }
  }

  private failAll(error: Error) {
    for (const [, entry] of this.pending) entry.reject(error);
    this.pending.clear();
  }
}
