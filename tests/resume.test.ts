import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { Core } from "../src/core/core";
import { Jobs } from "../src/core/jobs";
import { Profiler } from "../src/core/log";
import { TransportLost } from "../src/core/lifecycle";
import { Bridge } from "../src/mcp/bridge";
import { Barrier } from "../testing/fault-injection/scheduler";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(
  read: () => Promise<T> | T,
  valid: (value: T) => boolean,
  ms = 10000,
) {
  const deadline = Date.now() + ms;
  for (;;) {
    const result = await read();
    if (valid(result)) return result;
    if (Date.now() > deadline)
      throw Error("Wait expired: " + JSON.stringify(result));
    await sleep(10);
  }
}
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wm-resume-"));
  const source = path.join(root, "source"),
    target = path.join(root, "target"),
    storage = path.join(root, "state");
  await fs.mkdir(source);
  await fs.mkdir(target);
  const configs = [
    { id: "source", kind: "local" as const, name: "source", root: source },
    { id: "target", kind: "local" as const, name: "target", root: target },
  ];
  const open = async (options?: ConstructorParameters<typeof Core>[3]) => {
    const core = new Core(
      storage,
      path.resolve("helpers/endpoint.py"),
      new Profiler(() => {}),
      options,
    );
    await core.init(configs);
    return core;
  };
  const input = {
    mode: "move",
    conflict: "rename",
    sources: [{ endpoint: "source", path: path.join(source, "中文 file.bin") }],
    target: { endpoint: "target", path: target },
  };
  return {
    root,
    source,
    target,
    storage,
    open,
    input,
    dispose: () => fs.rm(root, { recursive: true, force: true }),
  };
}
const done = (core: Core, id: string) =>
  until(
    () => core.jobs.get(id),
    (j) => !["queued", "running"].includes(j.state),
  );
test("operation receipt survives lost acknowledgement, concurrent retry and archived restart", async () => {
  const f = await fixture();
  let core = await f.open();
  try {
    const args = {
      ref: { endpoint: "target", path: f.target },
      name: "created once",
      operationId: "lost-ack",
    };
    const jobs = await Promise.all(
      Array.from({ length: 10 }, () => core.dispatch("mkdir", args)),
    );
    assert.equal(new Set(jobs.map((j) => j.id)).size, 1);
    assert.equal((await done(core, jobs[0].id)).state, "completed");
    await core.dispose();
    core = await f.open();
    const retry = await core.dispatch("mkdir", args);
    assert.equal(retry.id, jobs[0].id);
    assert.equal(retry.state, "completed");
    assert.equal(
      (await core.dispatch("operation", { operationId: "lost-ack" })).id,
      retry.id,
    );
    await assert.rejects(
      core.dispatch("mkdir", { ...args, name: "different" }),
      /different arguments/,
    );
    assert.deepEqual(await fs.readdir(f.target), ["created once"]);
  } finally {
    await core.dispose();
    await f.dispose();
  }
});
test("shutdown drains finally and auto-resumes verified cross-endpoint move on reopen", async () => {
  const f = await fixture();
  let core = await f.open();
  try {
    const content = Buffer.alloc(24 * 1048576, 91);
    await fs.writeFile(f.input.sources[0].path, content);
    const source = core.endpoints.get("source"),
      read = source.readInto!.bind(source);
    source.readInto = async (...args) => {
      await sleep(25);
      return read(...args);
    };
    const job = await core.dispatch("transfer", {
      ...f.input,
      operationId: "reloaded-move",
    });
    await until(
      () => core.jobs.get(job.id).bytes,
      (n) => n > 0,
    );
    await Promise.all([core.dispose(), core.dispose()]);
    assert.equal(core.jobs.get(job.id).pauseReason, "shutdown");
    assert.deepEqual(core.transfers.stats(), {
      leases: 0,
      buffers: 0,
      bufferBytes: 0,
    });
    assert.equal(core.jobs.stats().runners, 0);
    assert.equal(core.jobs.stats().heldLocks, 0);
    core = await f.open();
    assert.equal((await done(core, job.id)).state, "completed");
    assert.deepEqual(
      await fs.readFile(path.join(f.target, "中文 file.bin")),
      content,
    );
    await assert.rejects(fs.stat(f.input.sources[0].path));
    assert.equal((await fs.readdir(f.target)).length, 1);
  } finally {
    await core.dispose();
    await f.dispose();
  }
});
test("manual pause stays paused; cancellation removes only registered private partials", async () => {
  const f = await fixture();
  let core = await f.open();
  try {
    await fs.writeFile(f.input.sources[0].path, Buffer.alloc(12 * 1048576, 5));
    const source = core.endpoints.get("source"),
      read = source.readInto!.bind(source);
    source.readInto = async (...args) => {
      await sleep(30);
      return read(...args);
    };
    const job = await core.dispatch("transfer", { ...f.input, mode: "copy" });
    await until(
      () => core.jobs.get(job.id).bytes,
      (n) => n > 0,
    );
    core.jobs.control(job.id, "pause");
    await done(core, job.id);
    await core.dispose();
    core = await f.open();
    assert.equal(core.jobs.get(job.id).state, "paused");
    assert.equal(core.jobs.get(job.id).pauseReason, "user");
    const unrelated = path.join(f.target, ".workspace-map-unrelated.partial");
    await fs.writeFile(unrelated, "keep");
    core.jobs.control(job.id, "cancel");
    await done(core, job.id);
    await core.jobs.durable();
    assert.deepEqual(await fs.readdir(f.target), [
      ".workspace-map-unrelated.partial",
    ]);
    assert.equal((await fs.stat(f.input.sources[0].path)).size, 12 * 1048576);
    assert.deepEqual((await core.jobs.details(job.id)).cleanupPending, []);
  } finally {
    await core.dispose();
    await f.dispose();
  }
});
test("cleanup failure keeps ownership in terminal archive and explicit retry reclaims it", async () => {
  const f = await fixture();
  let core = await f.open();
  try {
    await fs.writeFile(f.input.sources[0].path, Buffer.alloc(12 * 1048576, 7));
    const source = core.endpoints.get("source"),
      read = source.readInto!.bind(source);
    source.readInto = async (...args) => {
      await sleep(20);
      return read(...args);
    };
    const job = await core.dispatch("transfer", { ...f.input, mode: "copy" });
    await until(
      () => core.jobs.get(job.id).bytes,
      (n) => n > 0,
    );
    core.jobs.control(job.id, "pause");
    await done(core, job.id);
    const target = core.endpoints.get("target"),
      call = target.call.bind(target);
    target.call = async (method, args) => {
      if (method === "remove") throw Error("denied fixture");
      return call(method, args);
    };
    core.jobs.control(job.id, "cancel");
    await done(core, job.id);
    await core.jobs.durable();
    assert.equal((await core.jobs.details(job.id)).cleanupPending!.length, 1);
    await core.dispose();
    core = await f.open();
    assert.equal(
      (await core.dispatch("jobCleanup", { id: job.id })).cleanupPending.length,
      0,
    );
    assert.deepEqual(await fs.readdir(f.target), []);
  } finally {
    await core.dispose();
    await f.dispose();
  }
});
test("legacy paused records remain manual; lifecycle marker resumes interrupted transfers only", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wm-legacy-"));
  const jobs = new Jobs(root, new Profiler(() => {}));
  let runs = 0;
  jobs.register("transfer", async () => {
    runs++;
  });
  jobs.register("package", async () => {
    runs++;
  });
  try {
    const template = {
      created: 1,
      updated: 1,
      bytes: 0,
      files: 0,
      input: {},
      logs: [],
      checkpoint: {},
      state: "paused",
      kind: "transfer",
    };
    await fs.writeFile(
      path.join(root, "old.json"),
      JSON.stringify({ ...template, id: "old" }),
    );
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        ...template,
        id: "package",
        kind: "package",
        pauseReason: "shutdown",
      }),
    );
    await fs.writeFile(
      path.join(root, "modern.json"),
      JSON.stringify({
        ...template,
        id: "modern",
        state: "running",
        journalVersion: 2,
        lifecycleVersion: 1,
      }),
    );
    await fs.writeFile(path.join(root, "modern.input.json"), "{}");
    await fs.writeFile(
      path.join(root, "modern.checkpoint.jsonl"),
      JSON.stringify({ key: "locks", value: [] }) + "\n",
    );
    await jobs.init();
    jobs.resumeInterrupted();
    await until(
      () => jobs.get("modern").state,
      (state) => state === "completed",
    );
    assert.equal(runs, 1);
    assert.equal(jobs.get("old").state, "paused");
    assert.equal(jobs.get("package").state, "paused");
    jobs.control("old", "resume");
    await until(
      () => jobs.get("old").state,
      (s) => s === "completed",
    );
    assert.equal(runs, 2);
  } finally {
    await jobs.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});
test("network interruption recovers once; source mutation remains a local failed task", async () => {
  const f = await fixture();
  const core = await f.open();
  try {
    const bytes = Buffer.alloc(8 * 1048576, 8);
    await fs.writeFile(f.input.sources[0].path, bytes);
    const source = core.endpoints.get("source"),
      read = source.readInto!.bind(source);
    let lost = false;
    source.readInto = async (...args) => {
      if (!lost) {
        lost = true;
        throw new TransportLost("fixture network loss");
      }
      return read(...args);
    };
    const job = await core.dispatch("transfer", { ...f.input, mode: "copy" });
    assert.equal((await done(core, job.id)).pauseReason, "network");
    await until(
      () => core.jobs.get(job.id).state,
      (s) => s === "completed",
    );
    assert.deepEqual(
      await fs.readFile(path.join(f.target, "中文 file.bin")),
      bytes,
    );
    await until(
      () => core.jobs.stats().runners,
      (n) => n === 0,
    );
    assert.equal(core.jobs.stats().heldLocks, 0);
  } finally {
    await core.dispose();
    await f.dispose();
  }
});
test("shutdown force releases hung runner before checkpoint flush and is idempotent", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wm-drain-"));
  const jobs = new Jobs(root, new Profiler(() => {}));
  let release!: () => void,
    finallyDone = false,
    forced = 0;
  jobs.register("transfer", async (c) => {
    try {
      await new Promise<void>((r) => (release = r));
      c.check();
    } finally {
      finallyDone = true;
      c.job.checkpoint.drained = true;
      await c.save();
    }
  });
  try {
    await jobs.init();
    const job = jobs.submit("transfer", {});
    await until(() => release, Boolean);
    const a = jobs.dispose(() => {
        forced++;
        release();
      }),
      b = jobs.dispose();
    assert.equal(a, b);
    await a;
    assert.equal(forced, 1);
    assert.equal(finallyDone, true);
    assert.equal(jobs.stats().running, 0);
    assert.equal(jobs.stats().runners, 0);
    assert.equal(jobs.get(job.id).checkpoint.drained, true);
  } finally {
    await jobs.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});
test("one MCP client survives 50 rebinds and ten instance replacements with bounded resources", async () => {
  const f = await fixture();
  const oldHome = process.env.HOME;
  process.env.HOME = f.root;
  const mapId = "stable-fixture-map";
  let core = await f.open();
  const endpoint = core.endpoints.configs().find(e => e.kind === "local")!.id;
  const roots = () => [{ endpoint, path: f.source }, { endpoint, path: f.target }];
  const child = path.join(f.source, "nested");
  await fs.mkdir(child);
  await fs.writeFile(path.join(f.source, "marker"), "first project");
  let bridge = new Bridge(core, path.resolve("helpers"), "same-name", mapId, roots);
  let otherCore = new Core(
    path.join(f.root, "other-state"),
    path.resolve("helpers/endpoint.py"),
    new Profiler(() => {}),
  );
  await otherCore.init();
  const other = new Bridge(
    otherCore,
    path.resolve("helpers"),
    "same-name",
    "other-map",
    () => [{endpoint: otherCore.endpoints.configs().find(e => e.kind === "local")!.id, path: f.root}, {endpoint: "another-host", path: child}],
  );
  await bridge.start();
  await other.start();
  const client = spawn("python3", ["-u", path.resolve("helpers/mcp.py"), "--project"], {
    cwd: child,
    stdio: "pipe",
    env: { ...process.env },
  });
  const responses = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void }
  >();
  const notices: any[] = [];
  let seq = 0;
  let stderr = "";
  client.stderr.on("data", (b) => (stderr += b));
  const lines = createInterface({ input: client.stdout });
  lines.on("line", (line) => {
    const value = JSON.parse(line);
    if (value.id != null) {
      const waiting = responses.get(value.id);
      responses.delete(value.id);
      if (value.error) waiting?.reject(Error(value.error.message));
      else waiting?.resolve(value.result);
    } else if (value.params?.data) {
      notices.push(value.params.data);
      if (notices.length > 30) notices.shift();
    }
  });
  const request = (method: string, params: any = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = ++seq;
      responses.set(id, { resolve, reject });
      client.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
      );
    });
  const tool = async (name: string, args: any = {}) => {
    const result = await request("tools/call", {
      name: "map_" + name,
      arguments: args,
    });
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const connected = () =>
    until(
      () => tool("connection"),
      (value) => value.state === "connected",
      5000,
    );
  try {
    await request("initialize", { protocolVersion: "2025-06-18" });
    client.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) +
        "\n",
    );
    const initial = await connected();
    assert.equal(initial.mapId, mapId);
    assert.equal(initial.bindingSource, "project");
    assert.deepEqual(initial.projectRoot, roots()[0]);
    assert.equal(initial.launchDirectory, child);
    const marker = await tool("read", { ref: { endpoint: "source", path: path.join(f.source, "marker") } });
    assert.equal(Buffer.from(marker.data, "base64").toString(), "first project");
    for (let i = 0; i < 50; i++) {
      await tool("bind", { mapId: i % 2 ? mapId : "other-map" });
      await connected();
    }
    await tool("bind", { mapId });
    await connected();
    await until(
      () => other.stats().clients,
      (n) => n === 0,
    );
    assert.equal(otherCore.directories.stats().clients, 0);
    for (let i = 0; i < 10; i++) {
      const old = bridge.id;
      bridge.stopIngress();
      await core.dispose();
      await bridge.dispose();
      core = await f.open();
      bridge = new Bridge(core, path.resolve("helpers"), "same-name", mapId);
      await bridge.start();
      const status = await connected();
      assert.equal(status.mapId, mapId);
      assert.notEqual(status.id, old);
      assert.equal(status.pendingRequests, 0);
      assert.equal(status.recoveryFlows, 1);
      assert.equal(status.waitingPoll, false);
      assert.equal(bridge.stats().clients, 1);
      assert.equal(core.directories.stats().clients, 1);
      const view = await tool("view");
      assert.equal(view.follow, false);
    }
    const liveMap = bridge;
    liveMap.stopIngress();
    await core.dispose();
    await liveMap.dispose();
    await until(() => tool("connection"), v => v.state === "waiting");
    const offlineStarted = Date.now();
    await assert.rejects(tool("endpoints"), /MAP_UNAVAILABLE/);
    assert.ok(Date.now() - offlineStarted < 1000, "offline reads must release the tool slot immediately");
    const offlineStatus = await tool("connection");
    assert.equal(offlineStatus.pendingRequests, 0);
    assert.equal(offlineStatus.recoveryFlows, 1);
    core = await f.open();
    bridge = new Bridge(core, path.resolve("helpers"), "same-name", mapId);
    await bridge.start();
    await connected();
    assert.ok((await tool("endpoints")).length > 0);
    assert.ok(notices.some((n) => n.type === "resumed"));
    await assert.rejects(
      tool("write", {
        ref: { endpoint: "target", path: path.join(f.target, "oversized") },
        content: "x".repeat(9 * 1048576),
      }),
      /exceeds 8 MiB/,
    );
    assert.equal((await tool("connection")).pendingRequests, 0);
    await assert.rejects(fs.stat(path.join(f.target, "oversized")));
    for (const method of ["mkdir", "storageScan"]) {
      const operationId = "ack-dropped-" + method;
      const originalDispatch = core.dispatch.bind(core);
      let restart: Promise<void> | undefined;
      let acceptedId: string | undefined;
      core.dispatch = async (...params) => {
        const result = await originalDispatch(...params);
        if (params[0] === method && params[1]?.operationId === operationId) {
          acceptedId = result.id;
          const oldCore = core,
            oldBridge = bridge;
          oldBridge.stopIngress();
          restart = new Promise<void>((resolve) =>
            setTimeout(async () => {
              await oldCore.dispose();
              await oldBridge.dispose();
              core = await f.open();
              bridge = new Bridge(
                core,
                path.resolve("helpers"),
                "same-name",
                mapId,
              );
              await bridge.start();
              resolve();
            }, 0),
          );
        }
        return result;
      };
      const recovered = await tool(method, {
        ref: { endpoint: "target", path: f.target },
        operationId,
        ...(method === "mkdir" ? { name: "ack recovered" } : {}),
      });
      await restart;
      assert.equal(recovered.id, acceptedId);
      assert.equal(recovered.operationId, operationId);
      assert.equal(
        (await core.dispatch("operation", { operationId })).id,
        recovered.id,
      );
      if (method === "mkdir") {
        assert.equal(
          (
            await until(
              () => core.jobs.details(recovered.id),
              (j) => j.state === "completed",
            )
          ).state,
          "completed",
        );
        assert.equal(
          (await fs.readdir(f.target)).filter(
            (name) => name === "ack recovered",
          ).length,
          1,
        );
      } else {
        assert.equal(
          core.jobs.list().filter((j) => j.operationId === operationId).length,
          1,
        );
      }
    }
    const args = {
      ref: { endpoint: "target", path: f.target },
      name: "mcp operation",
      operationId: "client-once",
    };
    const accepted = await tool("mkdir", args);
    assert.equal((await tool("mkdir", args)).id, accepted.id);
    await done(core, accepted.id);
    client.stdin.end();
    await new Promise<void>((resolve) => client.once("close", () => resolve()));
    await until(
      () => bridge.stats().clients,
      (n) => n === 0,
    );
    assert.equal(core.directories.stats().clients, 0);
    assert.equal(core.directories.stats().clientCursors, 0);
    assert.equal(stderr, "");
  } finally {
    client.kill("SIGKILL");
    lines.close();
    bridge.stopIngress();
    other.stopIngress();
    await core.dispose();
    await otherCore.dispose();
    await bridge.dispose();
    await other.dispose();
    process.env.HOME = oldHome;
    await f.dispose();
  }
});
test("client cursors are isolated and a detached client's late scan is reclaimed", async () => {
  const f = await fixture();
  const core = await f.open();
  try {
    await Promise.all(
      Array.from({ length: 225 }, (_, i) =>
        fs.writeFile(path.join(f.source, String(i)), "x"),
      ),
    );
    core.attachClient("first");
    core.attachClient("second");
    const page = await core.dispatch(
      "list",
      { ref: { endpoint: "source", path: f.source }, refresh: true },
      "agent",
      "first",
    );
    assert.ok(page.cursor);
    await assert.rejects(
      core.dispatch(
        "list",
        { ref: { endpoint: "source", path: f.source }, cursor: page.cursor },
        "agent",
        "second",
      ),
      /another client/,
    );
    core.releaseClient("first");
    await until(
      async () =>
        (await core.endpoints.get("source").call("resources")).cursors,
      (n) => n === 0,
    );
    const endpoint = core.endpoints.get("source"),
      call = endpoint.call.bind(endpoint);
    let release!: () => void;
    endpoint.call = async (method, args) => {
      if (method === "list") await new Promise<void>((r) => (release = r));
      return call(method, args);
    };
    const pending = core
      .dispatch(
        "list",
        { ref: { endpoint: "source", path: f.source }, refresh: true },
        "agent",
        "second",
      )
      .catch(() => undefined);
    await until(() => release, Boolean);
    core.releaseClient("second");
    release();
    await pending;
    assert.equal((await endpoint.call("resources")).cursors, 0);
    assert.equal(core.directories.stats().clientCursors, 0);
  } finally {
    await core.dispose();
    await f.dispose();
  }
});
test("real helper loss auto-resumes; explicit endpoint disconnect remains manual after reconnect", async () => {
  const f = await fixture();
  const core = await f.open();
  const oldPath = process.env.PATH;
  try {
    await fs.writeFile(
      path.join(f.root, "ssh"),
      '#!/bin/sh\nfor arg do last="$arg"; done\nexec /bin/sh -c "$last"\n',
      { mode: 0o700 },
    );
    process.env.PATH = f.root + path.delimiter + oldPath;
    core.endpoints.add({
      id: "remote",
      kind: "ssh",
      name: "fixture SSH",
      host: "fixture",
      root: f.target,
    });
    await fs.writeFile(f.input.sources[0].path, Buffer.alloc(24 * 1048576, 42));
    const source = core.endpoints.get("source"),
      read = source.readInto!.bind(source);
    source.readInto = async (...args) => {
      await sleep(30);
      return read(...args);
    };
    const args = {
      ...f.input,
      mode: "copy",
      target: { endpoint: "remote", path: f.target },
    };
    const job = await core.dispatch("transfer", args);
    await until(
      () => core.jobs.get(job.id).bytes,
      (n) => n > 0,
    );
    const resource = await core.endpoints.get("remote").call("resources");
    process.kill(resource.transfer.pid, "SIGKILL");
    const resumed = await until(
      () => core.jobs.get(job.id),
      (job) => ["completed", "failed"].includes(job.state),
      20000,
    );
    assert.equal(resumed.state, "completed", resumed.error);
    assert.equal(
      (await core.endpoints.get("remote").call("resources")).transferUsers,
      0,
    );
    const second = await core.dispatch("transfer", args);
    await until(
      () => core.jobs.get(second.id).bytes,
      (n) => n > 0,
    );
    await core.dispatch("endpointControl", {
      endpoint: "remote",
      action: "disconnect",
    });
    assert.equal(
      (await done(core, second.id)).pauseReason,
      "endpoint-disconnected",
    );
    await core.dispatch("endpointControl", {
      endpoint: "remote",
      action: "connect",
    });
    await sleep(100);
    assert.equal(core.jobs.get(second.id).state, "paused");
    core.jobs.control(second.id, "resume");
    assert.equal((await done(core, second.id)).state, "completed");
    assert.deepEqual(
      await fs.readFile(path.join(f.target, "中文 file (2).bin")),
      await fs.readFile(f.input.sources[0].path),
    );
  } finally {
    await core.dispose();
    process.env.PATH = oldPath;
    await f.dispose();
  }
});

test("legacy per-request MCP sockets retain pagination across requests", async () => {
  const f = await fixture();
  const previousHome = process.env.HOME;
  process.env.HOME = f.root;
  const core = await f.open();
  const bridge = new Bridge(
    core,
    path.resolve("helpers"),
    "legacy fixture",
    "legacy-map",
  );
  try {
    await Promise.all(
      Array.from({ length: 225 }, (_, i) =>
        fs.writeFile(path.join(f.source, String(i)), "x"),
      ),
    );
    await bridge.start();
    const recordPath = path.join(
      f.root,
      ".local/share/workspace-map/sessions",
      bridge.id + ".json",
    );
    await until(
      () => fs.readFile(recordPath, "utf8").then(JSON.parse, () => undefined),
      Boolean,
    );
    const record = JSON.parse(await fs.readFile(recordPath, "utf8"));
    const request = (args: any) =>
      new Promise<any>((resolve, reject) => {
        const socket = net.createConnection(record.socket);
        let buffer = "";
        socket.on("error", reject);
        socket.on("connect", () =>
          socket.write(
            JSON.stringify({ id: "legacy", method: "list", args }) + "\n",
          ),
        );
        socket.on("data", (data) => {
          buffer += data;
          let end;
          while ((end = buffer.indexOf("\n")) >= 0) {
            const message = JSON.parse(buffer.slice(0, end));
            buffer = buffer.slice(end + 1);
            if (message.id === "legacy") {
              socket.end();
              message.error
                ? reject(Error(message.error))
                : resolve(message.result);
            }
          }
        });
      });
    const ref = { endpoint: "source", path: f.source };
    const first = await request({ ref, refresh: true });
    assert.equal(first.entries.length, 200);
    const second = await request({ ref, cursor: first.cursor });
    assert.equal(second.entries.length, 25);
    assert.equal(second.cursor, undefined);
  } finally {
    bridge.stopIngress();
    await core.dispose();
    await bridge.dispose();
    process.env.HOME = previousHome;
    await f.dispose();
  }
});
test("interrupted package command retains its actual result across restart and receipt retry", async () => {
  const f = await fixture();
  let core = await f.open();
  try {
    const python = path.join(f.root, "fixture-python");
    await fs.writeFile(
      python,
      '#!/usr/bin/env python3\nimport time\nprint("fixture manager ready",flush=True)\ntime.sleep(60)\n',
      { mode: 0o700 },
    );
    const args = {
      endpoint: "source",
      cwd: f.source,
      manager: "pip",
      action: "list",
      python,
      operationId: "package-interrupted",
    };
    const job = await core.dispatch("package", args);
    await until(() => core.jobs.get(job.id).checkpoint.process, Boolean);
    core.jobs.control(job.id, "cancel");
    assert.equal((await done(core, job.id)).state, "cancelled");
    const original = await core.jobs.details(job.id);
    assert.equal(original.result.interrupted, true);
    assert.notEqual(original.result.exitCode, null);
    assert.equal(
      (await core.endpoints.get("source").call("resources")).processes,
      0,
    );
    await core.dispose();
    core = await f.open();
    const duplicate = await core.dispatch("package", args);
    assert.equal(duplicate.id, job.id);
    assert.equal(duplicate.state, "cancelled");
    assert.deepEqual((await core.jobs.details(job.id)).result, original.result);
    assert.equal(core.jobs.stats().running, 0);
  } finally {
    await core.dispose();
    await f.dispose();
  }
});
test("successful final commit remains completed when shutdown arrives at its acknowledgement", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wm-committed-"));
  const jobs = new Jobs(root, new Profiler(() => {}));
  let commit!: () => void;
  jobs.register("package", async () => {
    await new Promise<void>((resolve) => (commit = resolve));
    return { exitCode: 0, committed: true };
  });
  try {
    await jobs.init();
    const task = jobs.submit("package", {});
    await until(() => commit, Boolean);
    const closing = jobs.dispose();
    commit();
    await closing;
    assert.equal(jobs.get(task.id).state, "completed");
    const metadata = JSON.parse(
      await fs.readFile(
        path.join(
          root,
          "history",
          String(task.created).padStart(16, "0") + "-" + task.id + ".json",
        ),
        "utf8",
      ),
    );
    assert.equal(metadata.journalVersion, 2);
    assert.equal(metadata.lifecycleVersion, 1);
    assert.deepEqual((await jobs.details(task.id)).result, {
      exitCode: 0,
      committed: true,
    });
  } finally {
    await jobs.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("shared MCP clients fail over together without replaying a mutation", async () => {
  const {execFileSync}=await import("node:child_process");
  execFileSync("python3", ["tests/test_shared_host.py"], {timeout:20000});
});

test("process loss after publishing file recovers only the recorded destination", { timeout: 30000 }, async () => {
  for (const change of ["none", "replace", "edit", "after-unlink"] as const) {
    const afterUnlink = change === "after-unlink";
    const replaced = change === "replace" || change === "edit";
    const f = await fixture();
    const name = path.basename(f.input.sources[0].path);
    const destination = path.join(f.target, name);
    const content = Buffer.alloc(5 * 1048576, 73);
    const expectedHash = createHash("sha256").update(content).digest("hex");
    let core: Core | undefined;
    let child: ReturnType<typeof spawn> | undefined;
    let childDone: Promise<unknown> | undefined;
    try {
      await fs.writeFile(f.input.sources[0].path, content);
      const code = `
        const { Core } = require("./src/core/core.ts");
        const { Profiler } = require("./src/core/log.ts");
        (async () => {
          const [source, target, storage, args, phase] = process.argv.slice(1);
          const core = new Core(storage, "helpers/endpoint.py", new Profiler(() => {}));
          await core.init([
            { id: "source", kind: "local", name: "source", root: source },
            { id: "target", kind: "local", name: "target", root: target },
          ]);
          const afterUnlink = phase === "after-unlink";
          const endpoint = core.endpoints.get(afterUnlink ? "source" : "target");
          const call = endpoint.call.bind(endpoint);
          endpoint.call = async (method, args) => {
            const result = await call(method, args);
            if ((afterUnlink && method === "remove") || (method === "rename" && args.path.endsWith(".partial"))) {
              process.stdout.write("filesystem step complete\\n");
              await new Promise(() => {});
            }
            return result;
          };
          await core.dispatch("transfer", JSON.parse(args));
          process.stdin.resume();
        })().catch((error) => { console.error(error); process.exitCode = 1; });
      `;
      const input = { ...f.input, operationId: "crash-at-publication" };
      child = spawn(process.execPath,
        ["--import", "tsx", "-e", code, f.source, f.target, f.storage, JSON.stringify(input), change],
        { stdio: ["pipe", "pipe", "pipe"] });
      childDone = new Promise((resolve) => child!.once("close", resolve));
      let output = "", errors = "";
      child.stdout!.on("data", (chunk) => { output += chunk; });
      child.stderr!.on("data", (chunk) => { errors += chunk; });
      await until(() => output.includes("filesystem step complete") || child!.exitCode !== null, Boolean);
      assert.match(output, /filesystem step complete/, errors);
      assert.deepEqual(await fs.readdir(f.target), [name]);
      assert.equal(createHash("sha256").update(await fs.readFile(destination)).digest("hex"), expectedHash);
      if (afterUnlink) await assert.rejects(fs.stat(f.input.sources[0].path), { code: "ENOENT" });
      else assert.deepEqual(await fs.readFile(f.input.sources[0].path), content);
      child.kill("SIGKILL");
      await childDone;

      if (change === "replace") {
        const replacement = path.join(f.target, "replacement.bin");
        await fs.writeFile(replacement, content);
        await fs.rename(replacement, destination);
      }
      if (change === "edit") await fs.writeFile(destination, Buffer.alloc(content.length, 74));

      core = await f.open();
      const receipt = await core.dispatch("operation", { operationId: input.operationId });
      const retry = await core.dispatch("transfer", input);
      assert.equal(retry.id, receipt.id);
      const result = await done(core, receipt.id);
      assert.equal(result.state, replaced ? "failed" : "completed", result.error);
      if (!replaced) await assert.rejects(fs.stat(f.input.sources[0].path), { code: "ENOENT" });
      else {
        assert.match(result.error ?? "", /Destination changed/);
        assert.deepEqual(await fs.readFile(f.input.sources[0].path), content);
      }
      assert.deepEqual(await fs.readdir(f.target), [name]);
      const writtenHash = createHash("sha256").update(await fs.readFile(destination)).digest("hex");
      assert.equal(writtenHash, change === "edit"
        ? createHash("sha256").update(Buffer.alloc(content.length, 74)).digest("hex")
        : expectedHash);
      assert.deepEqual(core.transfers.stats(), { leases: 0, buffers: 0, bufferBytes: 0 });
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      if (childDone) await childDone;
      if (core) await core.dispose();
      await f.dispose();
    }
  }
});

test("a torn publication checkpoint survives ENOSPC and resumes after restart", { timeout: 10000 }, async (t) => {
  const f = await fixture();
  let core = await f.open();
  const source = f.input.sources[0].path;
  const dest = path.join(f.target, path.basename(source));
  const bytes = Buffer.alloc(5 * 1048576, 17);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const waitForState = (instance: Core, ...states: string[]) =>
    new Promise<string>((resolve) => {
      const changed = (job: { state: string }) => {
        if (!states.includes(job.state)) return;
        instance.jobs.off("change", changed);
        resolve(job.state);
      };
      instance.jobs.on("change", changed);
    });
  try {
    await fs.writeFile(source, bytes);
    const append = fs.appendFile;
    let shortWrites = 0;
    t.mock.method(fs, "appendFile", async (...args: Parameters<typeof append>) => {
      const [file, data, options] = args;
      const line = String(data);
      if (
        shortWrites === 0 &&
        typeof file === "string" &&
        file.startsWith(f.storage + path.sep) &&
        file.endsWith(".checkpoint.jsonl") &&
        line.includes('"publishIdentity"')
      ) {
        shortWrites++;
        await append(file, line.slice(0, line.indexOf('"publishIdentity"') + 8), options);
        throw Object.assign(Error("ENOSPC after writing a partial checkpoint"), { code: "ENOSPC" });
      }
      return append(...args);
    });
    const failed = waitForState(core, "failed");
    const input = { ...f.input, operationId: "enospc-before-publication" };
    const job = await core.dispatch("transfer", input);
    await failed;
    assert.equal(shortWrites, 1);
    assert.match(core.jobs.get(job.id).error ?? "", /ENOSPC/);
    await assert.rejects(fs.stat(dest), { code: "ENOENT" });
    assert.deepEqual(await fs.readFile(source), bytes);
    assert.deepEqual(core.transfers.stats(), { leases: 0, buffers: 0, bufferBytes: 0 });

    await core.dispose();
    t.mock.restoreAll();
    const checkpointFile = path.join(f.storage, "jobs", job.id + ".checkpoint.jsonl");
    const closedJournal = await fs.readFile(checkpointFile, "utf8");
    if (closedJournal.endsWith("\n"))
      // A restart must also handle a complete record whose final newline was torn.
      await fs.writeFile(checkpointFile, closedJournal.slice(0, -1));
    core = await f.open();
    const receipt = await core.dispatch("operation", { operationId: input.operationId });
    assert.equal(receipt.id, job.id);
    const persisted = core.jobs.get(job.id).checkpoint["source:" + source];
    assert.equal(persisted.offset, bytes.length, "restart must retain the verified prefix");
    assert.equal(persisted.digest, digest);
    assert.ok(persisted.publishIdentity, "restart must retain the publication identity");

    const target = core.endpoints.get("target");
    const call = target.call.bind(target);
    let verifiedBeforeRename = false;
    target.call = async (method, args) => {
      if (method === "rename") {
        const lines = (await fs.readFile(checkpointFile, "utf8")).trimEnd().split("\n");
        const latest = JSON.parse(lines.at(-1)!);
        assert.equal(latest.value.digest, digest);
        assert.equal(latest.value.publishIdentity, persisted.publishIdentity);
        verifiedBeforeRename = true;
      }
      return call(method, args);
    };
    const completion = waitForState(core, "completed", "failed");
    await core.dispatch("jobControl", { id: job.id, action: "resume" });
    assert.equal(await completion, "completed", core.jobs.get(job.id).error);
    assert.ok(verifiedBeforeRename);
    await assert.rejects(fs.stat(source), { code: "ENOENT" });
    assert.equal(createHash("sha256").update(await fs.readFile(dest)).digest("hex"), digest);
    assert.deepEqual(await fs.readdir(f.target), [path.basename(dest)]);
    assert.equal((await core.dispatch("transfer", input)).id, job.id);
    assert.deepEqual(core.transfers.stats(), { leases: 0, buffers: 0, bufferBytes: 0 });
  } finally {
    t.mock.restoreAll();
    await core.dispose();
    await f.dispose();
  }
});

test("a delayed recovery probe respects a manual pause", { timeout: 10000 }, async () => {
  const f = await fixture();
  const core = await f.open();
  const probe = new Barrier();
  let watchdog: NodeJS.Timeout | undefined;
  let automaticResumes = 0;
  const target = core.endpoints.get("target");
  const call = target.call.bind(target);
  target.call = async (method, args) => {
    const result = await call(method, args);
    if (method === "info") await probe.wait();
    return result;
  };
  const control = core.jobs.control.bind(core.jobs);
  core.jobs.control = (id, action) => {
    if (action === "resume") automaticResumes++;
    return control(id, action);
  };
  try {
    const source = core.endpoints.get("source");
    const read = source.readInto!.bind(source);
    let interrupted = false;
    source.readInto = async (...args) => {
      if (!interrupted) {
        interrupted = true;
        throw new TransportLost("fixture network loss");
      }
      return read(...args);
    };
    const input = f.input.sources[0].path;
    const dest = path.join(f.target, path.basename(input));
    await fs.writeFile(input, Buffer.alloc(1024, 42));
    const job = await core.dispatch("transfer", f.input);
    await Promise.race([
      probe.arrived,
      new Promise<never>((_, reject) => {
        watchdog = setTimeout(() => reject(Error("Recovery probe did not reach the barrier")), 5000);
      }),
    ]);
    assert.equal(core.jobs.get(job.id).pauseReason, "network");
    await core.dispatch("jobControl", { id: job.id, action: "pause" });
    probe.release();
    // Drain the fulfilled probe's continuation before inspecting the state.
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(automaticResumes, 0, "a stale probe must not resume a manually paused transfer");
    assert.equal(core.jobs.get(job.id).state, "paused");
    assert.equal(core.jobs.get(job.id).pauseReason, "user");
    await assert.rejects(fs.stat(dest), { code: "ENOENT" });
    assert.ok((await fs.stat(input)).isFile());
    assert.equal((await core.dispatch("diagnostics", {})).lifecycle.recoveryWaiters, 0);

    const finished = new Promise<string>((resolve) => {
      const onChange = (changed: { id: string; state: string }) => {
        if (changed.id !== job.id || !["completed", "failed"].includes(changed.state)) return;
        core.jobs.off("change", onChange);
        resolve(changed.state);
      };
      core.jobs.on("change", onChange);
    });
    await core.dispatch("jobControl", { id: job.id, action: "resume" });
    assert.equal(await finished, "completed");
    assert.equal(automaticResumes, 1);
    assert.deepEqual(await fs.readFile(dest), Buffer.alloc(1024, 42));
    await assert.rejects(fs.stat(input), { code: "ENOENT" });
    assert.deepEqual(core.transfers.stats(), { leases: 0, buffers: 0, bufferBytes: 0 });
  } finally {
    clearTimeout(watchdog);
    probe.release();
    await core.dispose();
    await f.dispose();
  }
});

test("failed recovery probes back off and cancellation clears the retry timer", { timeout: 8000 }, async (t) => {
  const f = await fixture();
  const core = await f.open();
  try {
    await fs.writeFile(f.input.sources[0].path, Buffer.alloc(1024, 19));
    core.endpoints.get("source").readInto = async () => {
      throw new TransportLost("fixture network loss");
    };
    const target = core.endpoints.get("target");
    const call = target.call.bind(target);
    let probeCount = 0;
    let expired = false;
    target.call = async (method, args, signal) => {
      if (method === "info") {
        probeCount++;
        if (probeCount === 1) {
          assert.ok(signal instanceof AbortSignal);
          await new Promise<never>((_, reject) => {
            signal.addEventListener("abort", () => {
              expired = true;
              reject(signal.reason);
            }, { once: true });
          });
        }
        throw new TransportLost("fixture unreachable");
      }
      return call(method, args, signal);
    };

    const waitForState = (state: string) => new Promise<void>((resolve) => {
      const changed = (job: { state: string }) => {
        if (job.state !== state) return;
        core.jobs.off("change", changed);
        resolve();
      };
      core.jobs.on("change", changed);
    });
    let time = 0;
    t.mock.method(performance, "now", () => time);
    const jitter = fc.sample(fc.integer({ min: 0, max: 3 }), { seed: 1423, numRuns: 7 });
    t.mock.method(Math, "random", () => {
      const sample = jitter.shift();
      assert.notEqual(sample, undefined, "probe exceeded the seeded recovery schedule");
      return sample! / 4;
    });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.mock.method(AbortSignal, "timeout", (ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("fixture RPC deadline", "TimeoutError")), ms).unref();
      return controller.signal;
    });
    const paused = waitForState("paused");
    const job = await core.dispatch("transfer", f.input);
    await paused;
    const advance = async (ms: number) => {
      time += ms;
      t.mock.timers.tick(ms);
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    await advance(999);
    assert.equal(probeCount, 0);
    await advance(1);
    assert.equal(probeCount, 1);
    await advance(9999);
    assert.equal(expired, false);
    assert.equal(probeCount, 1);
    await advance(1);
    assert.equal(expired, true);
    assert.equal(core.jobs.get(job.id).pauseReason, "network");
    await advance(1799);
    assert.equal(probeCount, 1);
    await advance(1);
    assert.equal(probeCount, 2);
    let expectedProbes = 2;
    for (const delay of [3400, 6400, 15200, 28500, 25500]) {
      await advance(delay - 1);
      assert.equal(probeCount, expectedProbes);
      await advance(1);
      assert.equal(probeCount, ++expectedProbes);
    }
    assert.equal((await core.dispatch("diagnostics", {})).lifecycle.recoveryWaiters, 1);

    const cancelled = waitForState("cancelled");
    await core.dispatch("jobControl", { id: job.id, action: "cancel" });
    await cancelled;
    await advance(30000);
    assert.equal(probeCount, expectedProbes);
    assert.equal((await core.dispatch("diagnostics", {})).lifecycle.recoveryWaiters, 0);
    assert.equal((await fs.stat(f.input.sources[0].path)).size, 1024);
    assert.deepEqual(await fs.readdir(f.target), []);
    assert.deepEqual(core.transfers.stats(), { leases: 0, buffers: 0, bufferBytes: 0 });
  } finally {
    t.mock.timers.reset();
    t.mock.restoreAll();
    await core.dispose();
    await f.dispose();
  }
});

test("recovering transfers share an endpoint probe without blocking a healthy route", { timeout: 8000 }, async (t) => {
  const f = await fixture();
  const core = await f.open();
  const probe = new Barrier();
  try {
    const work = ["hot-one.bin", "hot-two.bin", "healthy.bin", "late.bin"].map((name) => path.join(f.source, name));
    const [first, second, healthy, late] = work;
    const healthyDir = path.join(f.root, "healthy");
    await fs.mkdir(healthyDir);
    core.endpoints.add({ id: "healthy", kind: "local", name: "healthy", root: healthyDir });
    for (const [i, source] of work.entries())
      await fs.writeFile(source, Buffer.alloc(1024, i + 17));

    const source = core.endpoints.get("source");
    const read = source.readInto!.bind(source);
    const interruptions = new Set([first, second, late]);
    source.readInto = async (...args) => {
      if (interruptions.delete(args[0])) throw new TransportLost("fixture network loss");
      return read(...args);
    };
    const target = core.endpoints.get("target");
    const call = target.call.bind(target);
    let targetProbes = 0;
    let endpointReady = false;
    target.call = async (method, args, signal) => {
      if (method === "info") {
        assert.ok(signal instanceof AbortSignal);
        targetProbes++;
        if (!endpointReady) {
          await probe.wait();
          throw new TransportLost("fixture first probe failed");
        }
      }
      return call(method, args);
    };
    const transfer = (file: string, endpoint = "target", destination = f.target) =>
      core.dispatch("transfer", {
        ...f.input,
        sources: [{ endpoint: "source", path: file }],
        target: { endpoint, path: destination },
      });
    const atState = (id: string, state: string) => new Promise<void>((resolve) => {
      if (core.jobs.get(id).state === state) {
        resolve();
        return;
      }
      const listener = (job: { id: string; state: string }) => {
        if (job.id !== id || job.state !== state) return;
        core.jobs.off("change", listener);
        resolve();
      };
      core.jobs.on("change", listener);
    });

    let time = 0;
    t.mock.method(performance, "now", () => time);
    t.mock.method(Math, "random", () => 0.75);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const advance = async (ms: number) => {
      time += ms;
      t.mock.timers.tick(ms);
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    const hotA = await transfer(first);
    const hotB = await transfer(second);
    await Promise.all([atState(hotA.id, "paused"), atState(hotB.id, "paused")]);
    await advance(1000);
    await probe.arrived;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(targetProbes, 1, "one endpoint needs only one in-flight recovery probe");

    await core.dispatch("jobControl", { id: hotA.id, action: "cancel" });
    await atState(hotA.id, "cancelled");
    probe.release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(core.jobs.get(hotB.id).pauseReason, "network");
    const healthyJob = await transfer(healthy, "healthy", healthyDir);
    await atState(healthyJob.id, "completed");
    assert.deepEqual(await fs.readFile(path.join(healthyDir, "healthy.bin")), Buffer.alloc(1024, 19));
    assert.equal(core.jobs.get(hotB.id).pauseReason, "network");

    const lateJob = await transfer(late);
    await atState(lateJob.id, "paused");
    await advance(1000);
    assert.equal(targetProbes, 1, "a job that pauses later must respect the endpoint cooldown");
    await advance(899);
    assert.equal(targetProbes, 1, "recover just after the jittered 1900 ms cooldown");
    endpointReady = true;
    await advance(1);
    await Promise.all([atState(hotB.id, "completed"), atState(lateJob.id, "completed")]);
    assert.equal(targetProbes, 2, "only one probe may run when the endpoint cooldown expires");
    assert.equal(core.jobs.get(hotA.id).state, "cancelled");
    assert.deepEqual(await fs.readFile(first), Buffer.alloc(1024, 17));
    assert.deepEqual(await fs.readFile(path.join(f.target, "hot-two.bin")), Buffer.alloc(1024, 18));
    assert.deepEqual(await fs.readFile(path.join(f.target, "late.bin")), Buffer.alloc(1024, 20));
    await assert.rejects(fs.stat(second), { code: "ENOENT" });
    await assert.rejects(fs.stat(late), { code: "ENOENT" });
    assert.deepEqual((await fs.readdir(f.target)).sort(), ["hot-two.bin", "late.bin"]);
    assert.equal((await core.dispatch("diagnostics", {})).lifecycle.recoveryWaiters, 0);
    assert.deepEqual(core.transfers.stats(), { leases: 0, buffers: 0, bufferBytes: 0 });
  } finally {
    probe.release();
    t.mock.timers.reset();
    t.mock.restoreAll();
    await core.dispose();
    await f.dispose();
  }
});

test("a transfer endpoint limit preserves execution for an independent short transfer", { timeout: 8000 }, async () => {
  const f = await fixture();
  const core = await f.open({
    transferConcurrency: 2,
    jobCapacity: { runningTransfersPerEndpoint: 1 },
  });
  const slow = new Barrier();
  try {
    const otherSource = path.join(f.root, "other-source");
    const otherTarget = path.join(f.root, "other-target");
    await fs.mkdir(otherSource);
    await fs.mkdir(otherTarget);
    core.endpoints.add({ id: "other-source", kind: "local", name: "other source", root: otherSource });
    core.endpoints.add({ id: "other-target", kind: "local", name: "other target", root: otherTarget });
    const longFile = path.join(f.source, "long.bin");
    const first = Buffer.alloc(2 * 1024 * 1024, 37);
    await fs.writeFile(longFile, first);
    await fs.writeFile(path.join(f.source, "shares-source.bin"), Buffer.alloc(1024, 38));
    await fs.writeFile(path.join(otherSource, "shares-target.bin"), Buffer.alloc(1024, 39));
    await fs.writeFile(path.join(otherSource, "independent.bin"), Buffer.alloc(1024, 40));

    const source = core.endpoints.get("source");
    const read = source.readInto!.bind(source);
    source.readInto = async (...args) => {
      if (args[0] === longFile) await slow.wait();
      return read(...args);
    };
    const transfer = (source: string, file: string, target: string, directory: string) =>
      core.dispatch("transfer", {
        mode: "copy",
        conflict: "skip",
        sources: [{ endpoint: source, path: file }],
        target: { endpoint: target, path: directory },
      });
    const long = await transfer("source", longFile, "target", f.target);
    await slow.arrived;
    const sameSource = await transfer("source", path.join(f.source, "shares-source.bin"), "other-target", otherTarget);
    const sameTarget = await transfer("other-source", path.join(otherSource, "shares-target.bin"), "target", f.target);
    await core.jobs.durable();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(core.jobs.get(sameSource.id).state, "queued", "the running source consumes its endpoint budget");
    assert.equal(core.jobs.get(sameTarget.id).state, "queued", "the running target consumes its endpoint budget");

    const independent = await transfer("other-source", path.join(otherSource, "independent.bin"), "other-target", otherTarget);
    const terminal = (id: string) => new Promise<string>((resolve) => {
      const job = core.jobs.get(id);
      if (["completed", "failed"].includes(job.state)) {
        resolve(job.state);
        return;
      }
      const onChange = (next: { id: string; state: string }) => {
        if (next.id !== id || !["completed", "failed"].includes(next.state)) return;
        core.jobs.off("change", onChange);
        resolve(next.state);
      };
      core.jobs.on("change", onChange);
    });
    assert.equal(await terminal(independent.id), "completed");
    assert.deepEqual(await fs.readFile(path.join(otherTarget, "independent.bin")), Buffer.alloc(1024, 40));
    assert.equal(core.jobs.get(long.id).state, "running");
    assert.equal(core.jobs.get(sameSource.id).state, "queued");
    assert.equal(core.jobs.get(sameTarget.id).state, "queued");

    slow.release();
    assert.deepEqual(await Promise.all([long, sameSource, sameTarget].map((job) => terminal(job.id))), [
      "completed", "completed", "completed",
    ]);
    assert.deepEqual(await fs.readFile(path.join(f.target, "long.bin")), first);
    assert.deepEqual(await fs.readFile(path.join(otherTarget, "shares-source.bin")), Buffer.alloc(1024, 38));
    assert.deepEqual(await fs.readFile(path.join(f.target, "shares-target.bin")), Buffer.alloc(1024, 39));
    assert.deepEqual(core.transfers.stats(), { leases: 0, buffers: 0, bufferBytes: 0 });
  } finally {
    slow.release();
    await core.dispose();
    await f.dispose();
  }
});
