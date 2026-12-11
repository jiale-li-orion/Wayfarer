import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { HostClient } from "../src/host/client";
import {
  hostSocket,
  logPath,
  statusPath,
  tokenPath,
} from "../src/host/protocol";

const root = path.resolve(".");
const entry = path.join(root, "src/host/main.ts");
const helper = path.join(root, "helpers/endpoint.py");
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Host {
  child: ChildProcess;
  frames: any[];
  stderr: string[];
  exited: Promise<number | null>;
  waitFor(predicate: (frame: any) => boolean, timeoutMs?: number): Promise<any>;
}

function startHost(input: {
  storage: string;
  mapId: string;
  globalStorage: string;
  socket: string;
  endpoints: unknown[];
  extra?: string[];
}): Host {
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      entry,
      "--storage",
      input.storage,
      "--map-id",
      input.mapId,
      "--global-storage",
      input.globalStorage,
      "--helper",
      helper,
      "--socket",
      input.socket,
      "--endpoints",
      JSON.stringify(input.endpoints),
      ...(input.extra ?? []),
    ],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
  );
  const frames: any[] = [];
  const stderr: string[] = [];
  let buffer = "";
  child.stdout!.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const end = buffer.indexOf("\n");
      if (end < 0) break;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      try {
        frames.push(JSON.parse(line));
      } catch {}
    }
  });
  child.stderr!.on("data", (chunk) => stderr.push(chunk.toString("utf8")));
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => resolve(code)),
  );
  const waitFor = async (
    predicate: (frame: any) => boolean,
    timeoutMs = 40000,
  ) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = frames.find(predicate);
      if (found) return found;
      if (Date.now() > deadline)
        throw Error(
          `Host frame not seen; frames=${JSON.stringify(frames)} stderr=${stderr.join("")}`,
        );
      await delay(10);
    }
  };
  return { child, frames, stderr, exited, waitFor };
}

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "workspace-map-host-"));
  const source = path.join(dir, "source");
  const target = path.join(dir, "target");
  await fs.mkdir(source);
  await fs.mkdir(target);
  const storage = path.join(dir, "state");
  const mapId = "host-test";
  const endpoints = [
    { id: "a", kind: "local", root: source, name: "A" },
    { id: "b", kind: "local", root: target, name: "B" },
  ];
  return {
    dir,
    source,
    target,
    storage,
    mapId,
    endpoints,
    globalStorage: path.join(dir, "global"),
    socket: hostSocket(storage, mapId),
    host: (extra?: string[]) =>
      startHost({
        storage,
        mapId,
        globalStorage: path.join(dir, "global"),
        socket: hostSocket(storage, mapId),
        endpoints,
        extra,
      }),
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

async function sha256(file: string) {
  return createHash("sha256").update(await fs.readFile(file)).digest("hex");
}

async function finish(client: HostClient, id: string) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const job = await client.request("job", { id, fields: ["summary"] });
    if (["completed", "failed", "cancelled"].includes(job.state)) return job;
    await delay(25);
  }
  throw Error("Job did not finish");
}

test("one executor per map and a stale owner is taken over", async () => {
  const f = await fixture();
  const first = f.host();
  const second = f.host();
  try {
    await Promise.all([
      first.waitFor((frame) => frame.ready || frame.conflict),
      second.waitFor((frame) => frame.ready || frame.conflict),
    ]);
    const ready = [...first.frames, ...second.frames].filter((f) => f.ready);
    const conflicts = [...first.frames, ...second.frames].filter(
      (f) => f.conflict,
    );
    assert.equal(ready.length, 1, "exactly one process executes the map");
    assert.equal(conflicts.length, 1, "the other reports the owner");
    const winner = first.frames.some((f) => f.ready) ? first : second;
    const loser = winner === first ? second : first;
    assert.equal(await loser.exited, 3);
    assert.equal(conflicts[0].conflict.owner.pid, ready[0].ready.pid);

    const client = await HostClient.connect(f.socket, { client: "test", token: await fs.readFile(tokenPath(f.storage), "utf8") });
    assert.equal((await client.request("ping")).pid, ready[0].ready.pid);
    client.close();

    // An abrupt death leaves records behind; the next process takes them over.
    winner.child.kill("SIGKILL");
    await winner.exited;
    const third = f.host();
    const readyThird = await third.waitFor((frame) => frame.ready);
    assert.notEqual(readyThird.ready.generation, ready[0].ready.generation);

    const token = await fs.readFile(tokenPath(f.storage), "utf8");
    const controller = await HostClient.connect(f.socket, {
      client: "test",
      token,
    });
    await controller.request("shutdown", { reason: "test" });
    controller.close();
    assert.equal(await third.exited, 0);
    const left = await fs.readdir(f.storage);
    assert(!left.includes("owner.lock.json"), `left: ${left.join(",")}`);
    await assert.rejects(fs.stat(statusPath(f.storage)));
  } finally {
    first.child.kill("SIGKILL");
    second.child.kill("SIGKILL");
    await f.cleanup();
  }
});

test("a dropped reply is replayed from the receipt by operationId", async () => {
  const f = await fixture();
  const host = f.host();
  try {
    await host.waitFor((frame) => frame.ready);
    const payload = Buffer.alloc(1024 * 1024);
    for (let offset = 0; offset < payload.length; offset += 4096)
      payload.writeUInt32LE(offset, offset);
    await fs.writeFile(path.join(f.source, "payload.bin"), payload);

    const asker = await HostClient.connect(f.socket, { client: "vscode", token: await fs.readFile(tokenPath(f.storage), "utf8") });
    const dropped = asker.request(
      "transfer",
      {
        operationId: "pr2-copy-1",
        sources: [{ endpoint: "a", path: f.source }],
        target: { endpoint: "b", path: f.target },
        mode: "copy",
        conflict: "rename",
      },
      60000,
    );
    dropped.catch(() => {});
    // The frame is flushed by end(); the caller then loses the reply path.
    asker.close();
    await assert.rejects(dropped);

    const viewer = await HostClient.connect(f.socket, { client: "workbench", token: await fs.readFile(tokenPath(f.storage), "utf8") });
    let receipt: any;
    for (let attempt = 0; attempt < 400; attempt++) {
      receipt = await viewer.request("operation", { operationId: "pr2-copy-1" });
      if (receipt?.id) break;
      await delay(25);
    }
    assert(receipt?.id?.startsWith("op-"), "receipt survives the lost reply");
    const job = await finish(viewer, receipt.id);
    assert.equal(job.state, "completed", job.error);
    const copied = path.join(f.target, "source", "payload.bin");
    assert.equal(await sha256(copied), await sha256(path.join(f.source, "payload.bin")));
    assert.equal((await fs.stat(path.join(f.source, "payload.bin"))).size, payload.length);

    // The same operationId with different input is an explicit conflict.
    await assert.rejects(
      viewer.request("transfer", {
        operationId: "pr2-copy-1",
        sources: [{ endpoint: "a", path: f.target }],
        target: { endpoint: "b", path: f.target },
        mode: "copy",
        conflict: "rename",
      }),
      /different arguments/,
    );
    viewer.close();
  } finally {
    host.child.kill("SIGKILL");
    await host.exited;
    await f.cleanup();
  }
});

test("a reconnect resumes from a snapshot and events stay with their connection", async () => {
  const f = await fixture();
  const host = f.host();
  try {
    await host.waitFor((frame) => frame.ready);
    await fs.writeFile(path.join(f.source, "big.bin"), Buffer.alloc(512 * 1024, 7));
    const first = await HostClient.connect(f.socket, { client: "workbench", token: await fs.readFile(tokenPath(f.storage), "utf8") });
    await first.subscribe(["job"]);
    const submitted = await first.request(
      "transfer",
      {
        operationId: "pr2-copy-2",
        sources: [{ endpoint: "a", path: f.source }],
        target: { endpoint: "b", path: f.target },
        mode: "copy",
        conflict: "rename",
      },
      60000,
    );
    const event = (await first.next(
      (frame) =>
        frame.event?.type === "job" &&
        (frame.event as any).job?.id === submitted.id,
    )) as any;
    assert.equal(event.event.job.id, submitted.id);
    const applied = first.lastEvent;
    first.close();
    await delay(100);

    const again = await HostClient.connect(f.socket, {
      client: "workbench",
      token: await fs.readFile(tokenPath(f.storage), "utf8"),
      generation: first.generation,
      since: applied,
    });
    assert.equal(again.handshake.resumed, true);
    const snapshot = await again.snapshot();
    assert.equal(snapshot.map.id, f.mapId);
    assert(snapshot.jobs.active.length + snapshot.jobs.history.length >= 1);
    assert.notEqual(again.generation, first.generation);
    const job = await finish(again, submitted.id);
    assert.equal(job.state, "completed", job.error);
    again.close();

    const token = await fs.readFile(tokenPath(f.storage), "utf8");
    const controller = await HostClient.connect(f.socket, {
      client: "test",
      token,
    });
    await controller.request("shutdown", { reason: "test" });
    controller.close();
    assert.equal(await host.exited, 0);
    const log = (await fs.readFile(logPath(f.storage), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const closed = log.filter((record) => record.stage === "map.closed").at(-1);
    assert(closed, "map.closed recorded");
    assert.equal(closed.jobs.running, 0);
    assert.equal(closed.jobs.heldLocks, 0);
    assert.equal(closed.jobs.progressTimers, 0);
    assert.equal(closed.directories.clients, 0);
    assert.equal(closed.directories.uiCursors, 0);
    const stopped = log.filter((record) => record.stage === "host.closed").at(-1);
    assert.equal(stopped.stats.state, "closed");
    assert.equal(stopped.stats.connections, 0);
    assert.equal(stopped.stats.pendingRequests, 0);
  } finally {
    host.child.kill("SIGKILL");
    await host.exited;
    await f.cleanup();
  }
});

test("the Host outlives the launcher that started it", async () => {
  const f = await fixture();
  const launcher = spawn(
    process.execPath,
    [
      "-e",
      `const {spawn}=require("node:child_process");const c=spawn(process.execPath,${JSON.stringify([
        "--import",
        "tsx",
        entry,
        "--storage",
        f.storage,
        "--map-id",
        f.mapId,
        "--global-storage",
        f.globalStorage,
        "--helper",
        helper,
        "--socket",
        f.socket,
        "--endpoints",
        JSON.stringify(f.endpoints),
      ])},{detached:true,stdio:"ignore"});c.unref();`,
    ],
    { cwd: root },
  );
  try {
    await new Promise<void>((resolve, reject) => {
      launcher.once("exit", (code) =>
        code === 0 ? resolve() : reject(Error(`launcher exited ${code}`)),
      );
    });
    let status: any;
    for (let attempt = 0; attempt < 400; attempt++) {
      status = await fs
        .readFile(statusPath(f.storage), "utf8")
        .then(JSON.parse, () => undefined);
      if (status) break;
      await delay(25);
    }
    assert(status, "launcher's Host published its status");
    assert.doesNotThrow(() => process.kill(status.pid, 0));
    const client = await HostClient.connect(status.socket, { client: "test", token: await fs.readFile(tokenPath(f.storage), "utf8") });
    assert.equal((await client.request("ping")).pid, status.pid);
    client.close();
    const token = await fs.readFile(tokenPath(f.storage), "utf8");
    const controller = await HostClient.connect(status.socket, {
      client: "test",
      token,
    });
    await controller.request("shutdown", { reason: "test" });
    controller.close();
    for (let attempt = 0; attempt < 200; attempt++) {
      try {
        process.kill(status.pid, 0);
      } catch {
        return;
      }
      await delay(25);
    }
    throw Error("Host did not exit after shutdown");
  } finally {
    launcher.kill("SIGKILL");
    await f.cleanup();
  }
});
