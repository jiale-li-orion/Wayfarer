// Smoke test for the bundled Host: dist/host.cjs must run without tsx.
import { spawn } from "node:child_process";
import net from "node:net";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";

const root = process.cwd();
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "host-smoke-"));
const source = path.join(dir, "source");
const target = path.join(dir, "target");
const storage = path.join(dir, "state");
await fs.mkdir(source);
await fs.mkdir(target);
const payload = Buffer.alloc(4 * 1024 * 1024);
for (let offset = 0; offset < payload.length; offset += 4096)
  payload.writeUInt32LE(offset, offset);
await fs.writeFile(path.join(source, "payload.bin"), payload);
const endpoints = [
  { id: "a", kind: "local", root: source, name: "A" },
  { id: "b", kind: "local", root: target, name: "B" },
];
const socket = path.join(storage, "host.sock");
const child = spawn(
  process.execPath,
  [
    path.join(root, "dist/host.cjs"),
    "--storage",
    storage,
    "--map-id",
    "smoke",
    "--global-storage",
    path.join(dir, "global"),
    "--helper",
    path.join(root, "dist/helpers/endpoint.py"),
    "--socket",
    socket,
    "--endpoints",
    JSON.stringify(endpoints),
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);
const stderr = [];
child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));
process.on("unhandledRejection", (error) => {
  console.error("failed:", error);
  child.kill("SIGKILL");
  process.exit(1);
});
let buffer = "";
const frames = [];
child.stdout.on("data", (chunk) => {
  buffer += chunk.toString();
  for (;;) {
    const end = buffer.indexOf("\n");
    if (end < 0) break;
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    if (line.trim()) frames.push(JSON.parse(line));
  }
});
const waitFor = async (predicate, ms = 30000) => {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = frames.find(predicate);
    if (found) return found;
    if (Date.now() > deadline)
      throw Error(`timeout; frames=${JSON.stringify(frames)} stderr=${stderr.join("")}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
const ready = (await waitFor((frame) => frame.ready)).ready;
console.error(`ready pid=${ready.pid}`);
const client = net.createConnection(socket);
await new Promise((resolve, reject) => {
  client.once("connect", resolve);
  client.once("error", reject);
});
let inbox = "";
const pending = new Map();
const events = [];
client.on("data", (chunk) => {
  inbox += chunk.toString();
  for (;;) {
    const end = inbox.indexOf("\n");
    if (end < 0) break;
    const line = inbox.slice(0, end);
    inbox = inbox.slice(end + 1);
    if (!line.trim()) continue;
    const frame = JSON.parse(line);
    if (frame.event) events.push(frame);
    else if (frame.id && pending.has(frame.id)) {
      const { resolve, reject } = pending.get(frame.id);
      pending.delete(frame.id);
      frame.error ? reject(Error(frame.error)) : resolve(frame.result);
    }
  }
});
let counter = 0;
const request = (method, args = {}) =>
  new Promise((resolve, reject) => {
    const id = `smoke-${++counter}`;
    pending.set(id, { resolve, reject });
    client.write(JSON.stringify({ id, method, args }) + "\n");
    setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      reject(Error(`${method} timed out`));
    }, 60000);
  });
await request("handshake", { client: "smoke", protocol: 1, role: "user" });
const snapshot = await request("snapshot");
if (snapshot.map.id !== "smoke") throw Error("bad snapshot map");
await request("subscribe", { topics: ["job"] });
const submitted = await request("transfer", {
  operationId: "smoke-copy-1",
  sources: [{ endpoint: "a", path: source }],
  target: { endpoint: "b", path: target },
  mode: "copy",
  conflict: "rename",
});
console.error(`submitted ${submitted.id}`);
let job;
for (let attempt = 0; attempt < 600; attempt++) {
  job = await request("job", { id: submitted.id, fields: ["summary"] });
  if (["completed", "failed", "cancelled"].includes(job.state)) break;
  await new Promise((resolve) => setTimeout(resolve, 25));
}
if (job.state !== "completed") throw Error(`job ${job.state}: ${job.error}`);
console.error(`job ${job.state} bytes=${job.bytes}`);
const digest = async (file) =>
  createHash("sha256").update(await fs.readFile(file)).digest();
const [sourceSha, targetSha] = await Promise.all([
  digest(path.join(source, "payload.bin")),
  digest(path.join(target, "source", "payload.bin")),
]);
const same = sourceSha.equals(targetSha);
console.error("hashed");
const token = await fs.readFile(path.join(storage, "host.token"), "utf8");
const controller = net.createConnection(socket);
await new Promise((resolve, reject) => {
  controller.once("connect", resolve);
  controller.once("error", reject);
});
let controlInbox = "";
const controlPending = new Map();
controller.on("data", (chunk) => {
  controlInbox += chunk.toString();
  for (;;) {
    const end = controlInbox.indexOf("\n");
    if (end < 0) break;
    const line = controlInbox.slice(0, end);
    controlInbox = controlInbox.slice(end + 1);
    if (!line.trim()) continue;
    const frame = JSON.parse(line);
    if (frame.id && controlPending.has(frame.id)) {
      const entry = controlPending.get(frame.id);
      controlPending.delete(frame.id);
      frame.error ? entry.reject(Error(frame.error)) : entry.resolve(frame.result);
    }
  }
});
const control = (method, args = {}) =>
  new Promise((resolve, reject) => {
    const id = `control-${++counter}`;
    controlPending.set(id, { resolve, reject });
    controller.write(JSON.stringify({ id, method, args }) + "\n");
  });
await control("handshake", {
  client: "smoke-controller",
  protocol: 1,
  role: "user",
  token,
});
console.error("controller ready");
control("shutdown", { reason: "smoke" }).catch(() => {});
console.error("shutdown sent");
const exitCode = await Promise.race([
  new Promise((resolve) => child.once("exit", resolve)),
  new Promise((resolve, reject) =>
    setTimeout(() => reject(Error("Host did not exit")), 20000),
  ),
]);
const stopped = frames.find((frame) => frame.stopped);
const leftovers = await fs.readdir(storage);
console.log(
  JSON.stringify(
    {
      pid: ready.pid,
      jobId: submitted.id,
      state: job.state,
      bytes: job.bytes,
      files: job.files,
      sha256: sourceSha.toString("hex"),
      hashesMatch: same,
      exitCode,
      reason: stopped?.stopped?.reason,
      leftovers,
    },
    null,
    2,
  ),
);
client.destroy();
controller.destroy();
await fs.rm(dir, { recursive: true, force: true });
process.exit(0);
