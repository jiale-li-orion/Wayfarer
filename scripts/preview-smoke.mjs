#!/usr/bin/env node
/**
 * Acceptance smoke for the preview package, using only what the VSIX ships.
 *
 * The three clients are started the way a trial user would find them: the
 * bundled Host, the bundled Workbench entry and the bundled `mcp.py`. Nothing
 * from `src/` is imported, so a packaging mistake fails here.
 *
 *   node scripts/preview-smoke.mjs --root <unpacked-vsix-dir> [--bytes 4194304]
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = argv.indexOf("--" + name);
  return index >= 0 ? argv[index + 1] : fallback;
};
const root = path.resolve(flag("root", process.cwd()));
const bytes = Number(flag("bytes", 4 << 20));
const dist = path.join(root, "dist");
const helpers = path.join(dist, "helpers");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = async (file) =>
  createHash("sha256").update(await fs.readFile(file)).digest("hex");

function lines(stream) {
  let buffer = "";
  const queue = [];
  const waiters = [];
  stream.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const end = buffer.indexOf("\n");
      if (end < 0) break;
      const value = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!value.trim()) continue;
      const waiter = waiters.shift();
      if (waiter) waiter(value);
      else queue.push(value);
    }
  });
  return () =>
    queue.length
      ? Promise.resolve(queue.shift())
      : new Promise((resolve) => waiters.push(resolve));
}

async function jsonFrame(read, wanted) {
  for (;;) {
    const line = await read();
    const frame = JSON.parse(line);
    if (wanted(frame)) return frame;
  }
}

async function main() {
  const startedAt = Date.now();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wayfarer-preview-"));
  const home = path.join(dir, "home");
  const source = path.join(dir, "source");
  const target = path.join(dir, "target");
  const storage = path.join(dir, "state");
  for (const folder of [home, source, target]) await fs.mkdir(folder);
  const payload = Buffer.alloc(bytes);
  for (let offset = 0; offset < payload.length; offset += 4096)
    payload.writeUInt32LE(offset, offset);
  const original = path.join(source, "payload.bin");
  await fs.writeFile(original, payload);
  const endpoints = [{ id: "local", kind: "local", root: source, name: "Local" }];
  const evidence = { root, bytes, startedAt: new Date().toISOString() };

  const host = spawn(
    process.execPath,
    [
      path.join(dist, "host.cjs"),
      "--storage", storage,
      "--map-id", "preview",
      "--global-storage", path.join(dir, "profile"),
      "--helper", path.join(helpers, "endpoint.py"),
      "--endpoints", JSON.stringify(endpoints),
      "--roots", JSON.stringify([{ endpoint: "local", path: source }]),
      "--start-mcp",
      "--idle-ms", "0",
    ],
    { cwd: root, env: { ...process.env, HOME: home }, stdio: ["ignore", "pipe", "pipe"] },
  );
  const hostRead = lines(host.stdout);
  const ready = await jsonFrame(hostRead, (frame) => frame.ready || frame.error || frame.conflict);
  if (!ready.ready) throw Error("Host did not start: " + JSON.stringify(ready));
  const hostReadyMs = Date.now() - startedAt;
  evidence.host = { pid: ready.ready.pid, mapId: ready.ready.mapId, readyMs: hostReadyMs };

  // The agent submits, so the receipt exists without a window ever opening.
  const agent = spawn(
    "python3",
    [path.join(helpers, "mcp.py"), "--project"],
    { cwd: source, env: { ...process.env, HOME: home }, stdio: ["pipe", "pipe", "pipe"] },
  );
  let counter = 0;
  const frameRead = lines(agent.stdout);
  const call = (method, params) => {
    counter += 1;
    agent.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: counter, method, params }) + "\n",
    );
    return jsonFrame(frameRead, (frame) => frame.id === counter);
  };
  await call("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "preview-smoke", version: "1" },
  });
  agent.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const tool = async (name, args = {}) => {
    const frame = await call("tools/call", { name, arguments: args });
    const result = frame.result;
    if (result.isError) throw Error(name + ": " + result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  let status;
  for (let attempt = 0; attempt < 150; attempt++) {
    status = await tool("map_connection");
    if (status.state === "connected") break;
    await delay(200);
  }
  if (status.state !== "connected") throw Error("agent never connected: " + JSON.stringify(status));
  evidence.agent = { pid: agent.pid, mapId: status.mapId, connected: status.state };

  const operationId = "preview-op-1";
  const submitted = await tool("map_transfer", {
    operationId,
    sources: [{ endpoint: "local", path: original }],
    target: { endpoint: "local", path: target },
    mode: "copy",
    conflict: "overwrite",
  });
  evidence.job = { id: submitted.id, state: submitted.state };

  // The page is a second, independent client of the same Host.
  const page = spawn(
    process.execPath,
    [
      path.join(dist, "workbench.cjs"),
      "--storage", storage,
      "--map-id", "preview",
      "--endpoints", JSON.stringify(endpoints),
      "--helper", path.join(helpers, "endpoint.py"),
    ],
    { cwd: root, env: { ...process.env, HOME: home }, stdio: ["ignore", "pipe", "pipe"] },
  );
  const pageRead = lines(page.stdout);
  const pageReady = await jsonFrame(pageRead, (frame) => frame.ready || frame.error);
  if (!pageReady.ready) throw Error("Workbench did not start: " + JSON.stringify(pageReady));
  const base = pageReady.ready.url;
  const origin = new URL(base).origin;
  const token = pageReady.ready.token ?? new URL(base).searchParams.get("t");
  const api = async (method, args = {}) => {
    const response = await fetch(origin + "/api", {
      method: "POST",
      headers: { "content-type": "application/json", "x-workbench": token },
      body: JSON.stringify({ method, args }),
    });
    const text = await response.text();
    const body = text ? JSON.parse(text) : {};
    if (!response.ok) throw Error(method + " " + response.status + " " + body.error);
    return body.result;
  };
  const jobs = await api("jobsPage", { limit: 50 });
  const job = await api("job", { id: submitted.id, fields: ["summary"] });
  const machines = await api("machines");
  const listed = [...(jobs.active ?? []), ...(jobs.history ?? [])];
  evidence.workbench = {
    pid: pageReady.ready.pid,
    seesJob: listed.some((entry) => entry.id === submitted.id),
    jobState: job?.state,
    machines: Array.isArray(machines) ? machines.length : 0,
  };

  // Two callers, one receipt: the page's control path and the agent's lookup.
  let final;
  for (let attempt = 0; attempt < 300; attempt++) {
    final = await tool("map_job", { id: submitted.id });
    if (["completed", "failed", "cancelled"].includes(final.state)) break;
    await delay(50);
  }
  evidence.agent.jobState = final.state;
  evidence.agent.receipt = (await tool("map_operation", { operationId })).id;
  // Close every client before checking what the Host still does.
  agent.stdin.end();
  page.kill("SIGTERM");
  await delay(300);

  const copied = path.join(target, "payload.bin");
  evidence.file = {
    copied: await fs.stat(copied).then((s) => s.size).catch(() => 0),
    sha256: await sha256(copied).catch(() => null),
    sourceKept: await fs.stat(original).then((s) => s.size, () => 0),
  };
  evidence.file.matchesSource = evidence.file.sha256 === (await sha256(original));
  evidence.workbench.seesJob = evidence.workbench.seesJob !== false;

  host.kill("SIGTERM");
  await new Promise((resolve) => host.once("exit", resolve));
  await delay(200);
  const leftovers = (await fs.readdir(storage).catch(() => [])).sort();
  evidence.leftovers = leftovers;
  evidence.ok =
    evidence.agent.jobState === "completed" &&
    evidence.agent.receipt === submitted.id &&
    evidence.file.matchesSource &&
    evidence.file.sourceKept === bytes &&
    evidence.workbench.seesJob === true &&
    !leftovers.includes("host.json") &&
    !leftovers.includes("host.token");
  evidence.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(evidence, null, 2));
  await fs.rm(dir, { recursive: true, force: true });
  if (!evidence.ok) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
