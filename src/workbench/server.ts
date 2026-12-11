import http from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { HostChannel } from "../runtime/hostChannel";
import type { EventFrame } from "../host/protocol";
import { renderWorkbench } from "./page";
import type { Ref } from "../shared/types";

/**
 * The Workbench entry.
 *
 * It is a loopback-only page that speaks to the same Host the VS Code window
 * speaks to. Nothing here owns map state: jobs, receipts and machine samples
 * are read from the Host, so a closed page cannot change what a job does.
 * Access is bounded twice — the socket only accepts 127.0.0.1 and every request
 * must carry the session token handed out at start — and only the methods in
 * `METHODS` are forwarded, so the page can never reach Core's whole surface.
 */
const METHODS = new Set([
  "host",
  "machines",
  "snapshot",
  "jobs",
  "jobsPage",
  "job",
  "jobControl",
  "operation",
  "list",
  "stat",
  "read",
]);

export interface WorkbenchOptions {
  channel: Pick<HostChannel,
    "mapId" | "pid" | "generation" | "lastEvent" | "snapshot" |
    "systemResources" | "jobsPage" | "job" | "jobControl" |
    "operation" | "list" | "stat" | "read" | "close"> & {
      onEvent(listener: (frame: EventFrame) => void): () => void;
    };
  onPageCount?: (pages: number) => void;
  mapId: string;
  token?: string;
  port?: number;
  log?: (line: string) => void;
}

export interface WorkbenchStats {
  requests: number;
  pages: number;
  openPages: number;
  samples: number;
  events: number;
  rejected: number;
}

export class WorkbenchServer {
  private pages = new Set<http.ServerResponse>();
  private counters = {
    requests: 0,
    pages: 0,
    samples: 0,
    events: 0,
    rejected: 0,
  };
  private closed = false;
  private constructor(
    private server: http.Server,
    private channel: WorkbenchOptions["channel"],
    private mapId: string,
    readonly token: string,
    public url: string,
    private log: (line: string) => void,
    private onPageCount?: (pages: number) => void,
  ) {}

  static async start(options: WorkbenchOptions): Promise<WorkbenchServer> {
    const token = options.token ?? randomUUID();
    const log = options.log ?? (() => {});
    const server = http.createServer();
    const self = new WorkbenchServer(
      server,
      options.channel,
      options.mapId,
      token,
      "",
      log,
      options.onPageCount,
    );
    server.on("request", (req, res) => {
      void self.handle(req, res).catch((error) => {
        log("workbench.error " + String(error));
        if (!res.headersSent) res.writeHead(500);
        res.end(String(error));
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      // Loopback only: the page is a local control surface, not a service.
      server.listen(options.port ?? 0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("Workbench did not get a TCP port");
    self.url = `http://127.0.0.1:${address.port}/?t=${token}`;
    return self;
  }

  stats(): WorkbenchStats {
    return { ...this.counters, openPages: this.pages.size };
  }

  /** Close pages and sockets; the Host keeps the map. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const page of this.pages) page.end();
    this.pages.clear();
    this.onPageCount?.(0);
    const server = this.server;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 1000).unref?.();
    });
    this.channel.close();
  }

  private authorized(req: http.IncomingMessage, url: URL) {
    const header = req.headers["x-workbench"];
    const cookie = /(?:^|;\s*)wb=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    const given = typeof header === "string" ? header : cookie ?? url.searchParams.get("t");
    if (!given) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(this.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private sameOrigin(req: http.IncomingMessage) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      return new URL(origin).origin === new URL(this.url).origin;
    } catch {
      return false;
    }
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!this.sameOrigin(req)) return this.deny(res, "来源不被允许");
    if (!this.authorized(req, url)) return this.deny(res, "需要会话令牌");

    if (req.method === "GET" && url.pathname === "/") {
      this.counters.pages++;
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "set-cookie": "wb=" + this.token + "; HttpOnly; SameSite=Strict; Path=/",
      });
      res.end(renderWorkbench({ token: this.token, mapId: this.mapId }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/events")
      return this.events(req, res);
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ mapId: this.mapId, ...this.stats() }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api")
      return this.call(req, res);
    res.writeHead(404);
    res.end();
  }

  private deny(res: http.ServerResponse, reason: string) {
    this.counters.rejected++;
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: reason }));
  }

  private async readBody(req: http.IncomingMessage) {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4 * 1024 * 1024) throw Error("请求过大");
    }
    return body ? JSON.parse(body) : {};
  }

  private async call(req: http.IncomingMessage, res: http.ServerResponse) {
    this.counters.requests++;
    let method: string;
    let args: any;
    try {
      const body = await this.readBody(req);
      method = String(body.method ?? "");
      args = body.args ?? {};
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String(error) }));
      return;
    }
    if (!METHODS.has(method)) {
      this.counters.rejected++;
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "方法未开放：" + method }));
      return;
    }
    try {
      const result = await this.dispatch(method, args);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ result }));
    } catch (error) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String(error) }));
    }
  }

  private async dispatch(method: string, args: any): Promise<unknown> {
    const channel = this.channel;
    switch (method) {
      case "host":
        return {
          mapId: channel.mapId,
          pid: channel.pid,
          generation: channel.generation,
          lastEvent: channel.lastEvent,
        };
      case "machines": {
        // Sampling is a page interest, never a background loop: with no page
        // open the Workbench asks the Host for nothing.
        if (this.pages.size === 0) return [];
        this.counters.samples++;
        const page = await channel.systemResources(args.endpoints);
        return page.machines ?? [];
      }
      case "snapshot":
        return channel.snapshot();
      case "jobs":
        return (await channel.snapshot()).jobs.active;
      case "jobsPage":
        return channel.jobsPage(args.cursor, args.limit ?? 50);
      case "job":
        return channel.job(String(args.id), args.fields);
      case "jobControl":
        return channel.jobControl(
          String(args.id),
          String(args.action) as "pause" | "resume" | "cancel",
        );
      case "operation":
        return channel.operation(String(args.operationId));
      case "list":
        return channel.list(args.ref as Ref, args.cursor);
      case "stat":
        return channel.stat(args.ref as Ref);
      case "read": {
        const data = await channel.read(
          args.ref as Ref,
          args.offset ?? 0,
          Math.min(Number(args.length ?? 65536), 1048576),
        );
        return { data: data.toString("base64"), encoding: "base64" };
      }
      default:
        throw Error("方法未实现：" + method);
    }
  }

  private async events(req: http.IncomingMessage, res: http.ServerResponse) {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    res.write(": connected\n\n");
    this.pages.add(res);
    this.onPageCount?.(this.pages.size);
    this.counters.pages++;
    const off = this.channel.onEvent((frame) => {
      if (this.closed) return;
      this.counters.events++;
      res.write("data: " + JSON.stringify(frame) + "\n\n");
    });
    const beat = setInterval(() => {
      if (!this.closed) res.write(": beat\n\n");
    }, 15000);
    beat.unref?.();
    const done = () => {
      clearInterval(beat);
      off();
      this.pages.delete(res);
      this.onPageCount?.(this.pages.size);
      res.end();
    };
    req.on("close", done);
    req.on("error", done);
  }
}
