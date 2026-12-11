import path from "node:path";
import { createHash } from "node:crypto";
import type { EndpointConfig } from "../shared/types";

/**
 * The Host client contract.
 *
 * One newline-delimited JSON stream serves every client: the VS Code window,
 * the Workbench page and the MCP agents. Identity is split on purpose:
 * - `id` belongs to one request,
 * - connection generation belongs to one socket,
 * - `operationId` belongs to the caller and survives reconnects and restarts.
 * A client that loses a reply reconnects and asks for the receipt by
 * `operationId`; the Host answers from Jobs, not from its own memory.
 */
export const HOST_PROTOCOL = 1;

export type ClientRole = "user" | "agent";

export interface ReadyFrame {
  ready: {
    protocol: number;
    host: {
      pid: number;
      generation: string;
      mapId: string;
      startedAt: number;
      socket: string;
    };
    capabilities: Capabilities;
  };
}

export interface Capabilities {
  protocol: number;
  methods: { name: string; mutating: boolean }[];
  topics: string[];
  /** Frame fields the caller must keep for a reconnect. */
  identity: { request: string; connection: string; operation: string };
}

export interface HandshakeArgs {
  client: string;
  protocol: number;
  role?: ClientRole;
  /** Previous connection generation, when reconnecting. */
  generation?: string;
  /** Last event sequence the client already applied. */
  since?: number;
  /** Only the controller may stop the Host; it proves it read the token file. */
  token?: string;
}

export interface HandshakeResult {
  protocol: number;
  client: string;
  role: ClientRole;
  connection: string;
  resumed: boolean;
  /** Present when the caller cannot resume: fresh map summary to re-render. */
  snapshot?: Snapshot;
  lastEvent: number;
}

export interface HostMethod {
  mutating: boolean;
  /** Agent clients may call it; user clients always may. */
  agents: boolean;
  description: string;
}

/**
 * Methods that reach Core, mapped onto its existing dispatch surface. Anything
 * not listed here is refused, so a new capability is an explicit change.
 */
export const HOST_METHODS: Record<string, HostMethod> = {
  list: { mutating: false, agents: true, description: "Page one directory" },
  stat: { mutating: false, agents: true, description: "Read one entry" },
  read: { mutating: false, agents: true, description: "Bounded chunk read" },
  jobs: { mutating: false, agents: true, description: "Job summaries" },
  jobsPage: { mutating: false, agents: true, description: "Paged job history" },
  job: { mutating: false, agents: true, description: "Job detail or fields" },
  transfer: { mutating: true, agents: true, description: "Submit a transfer" },
  jobControl: { mutating: true, agents: true, description: "Pause, resume, cancel" },
  operation: { mutating: false, agents: true, description: "Receipt by operationId" },
  systemResources: { mutating: false, agents: true, description: "Machine summary" },
  // View state is per map, not per client: the window that opened it owns it,
  // agents only read it, so navigation stays a user-client action.
  view: { mutating: false, agents: true, description: "Current map view" },
  navigate: { mutating: false, agents: true, description: "Move the map root" },
  history: { mutating: false, agents: false, description: "Step through history" },
  setView: { mutating: false, agents: false, description: "Save viewport and filters" },
  endpointControl: {
    mutating: true,
    agents: false,
    description: "Connect or disconnect an endpoint",
  },
};

const agentSessionMethods = new Set([
  "clientAttach", "endpoints", "listClose", "resources", "diagnostics",
]);

export function allowsHostAgent(method: string): boolean {
  return agentSessionMethods.has(method) ||
    (Object.hasOwn(HOST_METHODS, method) && HOST_METHODS[method].agents);
}

export const HOST_TOPICS = ["job", "branch", "offline", "endpoints", "view"];

/** Host-local methods answered by the server, never forwarded to Core. */
export const HOST_LOCAL = [
  "handshake",
  "ping",
  "snapshot",
  "roots",
  "subscribe",
  "unsubscribe",
  "openWorkbench",
  "shutdown",
];

export function capabilities(): Capabilities {
  return {
    protocol: HOST_PROTOCOL,
    methods: [
      ...HOST_LOCAL.map((name) => ({ name, mutating: name === "shutdown" })),
      ...Object.entries(HOST_METHODS).map(([name, method]) => ({
        name,
        mutating: method.mutating,
      })),
    ],
    topics: HOST_TOPICS,
    identity: { request: "id", connection: "generation", operation: "operationId" },
  };
}

export interface Snapshot {
  map: {
    id: string;
    pid: number;
    generation: string;
    storage: string;
    startedAt: number;
  };
  endpoints: EndpointConfig[];
  jobs: {
    /** Summaries without checkpoint, input, result or logs. */
    active: Record<string, unknown>[];
    history: Record<string, unknown>[];
    cursor?: string;
    total: number;
  };
  jobStats: unknown;
  connections: number;
  lastEvent: number;
}

export interface EventFrame {
  event: { type: string; [key: string]: unknown };
  seq: number;
}

export const statusPath = (storage: string) => path.join(storage, "host.json");
export const tokenPath = (storage: string) => path.join(storage, "host.token");
export const logPath = (storage: string) => path.join(storage, "host.log");

export interface HostStatus {
  pid: number;
  generation: string;
  mapId: string;
  storage: string;
  socket: string;
  startedAt: number;
  protocol: number;
}

/**
 * A per-user, per-map endpoint. Windows uses a named pipe, so the socket is not
 * reachable by other accounts; other platforms use a unix socket inside the
 * map directory, which already carries its own mode.
 */
export function hostSocket(storage: string, mapId: string): string {
  const digest = createHash("sha256")
    .update(`${storage}\0${mapId}`)
    .digest("hex")
    .slice(0, 16);
  // String.raw + path.win32.join keeps the pipe prefix readable without a
  // trailing backslash inside the literal.
  return process.platform === "win32"
    ? path.win32.join(String.raw`\\.\pipe`, `wayfarer-host-${digest}`)
    : path.join(storage, "host.sock");
}

export const MAX_FRAME = 8 * 1024 * 1024;
