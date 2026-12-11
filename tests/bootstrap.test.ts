import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { bootstrapMap } from "../src/runtime/bootstrap";

async function sha256(file: string) {
  return createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex");
}

async function finish(core: any, id: string, states = ["completed", "failed", "cancelled", "paused"]) {
  const deadline = Date.now() + 30000;
  for (;;) {
    const job = core.jobs.get(id);
    if (states.includes(job.state)) return job;
    if (Date.now() > deadline) throw Error("Task timed out: " + JSON.stringify(job));
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("bootstrap assembles one map outside VS Code and releases it", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "workspace-map-bootstrap-"));
  const source = path.join(dir, "source");
  const target = path.join(dir, "target");
  const state = path.join(dir, "state");
  await fs.mkdir(source);
  await fs.mkdir(target);
  const payload = Buffer.alloc(2 * 1048576);
  for (let offset = 0; offset < payload.length; offset += 4096)
    payload.writeUInt32LE(offset, offset);
  await fs.writeFile(path.join(source, "payload.bin"), payload);
  const lines: string[] = [];
  const runtime = await bootstrapMap({
    storage: state,
    mapId: "bootstrap-test",
    helper: path.resolve("helpers/endpoint.py"),
    globalStorage: path.join(dir, "global"),
    endpoints: [
      { id: "a", kind: "local", root: source, name: "A" },
      { id: "b", kind: "local", root: target, name: "B" },
    ],
    startMcp: false,
    log: (line) => lines.push(line),
  });
  let jobId = "";
  try {
    const submitted = await runtime.core.dispatch(
      "transfer",
      {
        operationId: "bootstrap-copy-1",
        sources: [{ endpoint: "a", path: source }],
        target: { endpoint: "b", path: target },
        mode: "copy",
        conflict: "rename",
      },
      "user",
    );
    jobId = submitted.id;
    // The caller keeps the operation id: replay returns the same receipt.
    const receipt = await runtime.core.dispatch("operation", {
      operationId: "bootstrap-copy-1",
    });
    assert.equal(receipt.id, jobId);
    const job = await finish(runtime.core, jobId);
    assert.equal(job.state, "completed", job.error);
    const copied = path.join(target, "source", "payload.bin");
    assert.equal(await sha256(copied), await sha256(path.join(source, "payload.bin")));
    // Copy keeps the source; the transfer never renames it away.
    assert.equal((await fs.stat(path.join(source, "payload.bin"))).size, payload.length);
  } finally {
    await runtime.dispose();
  }
  const closed = lines
    .map((line) => JSON.parse(line))
    .filter((record) => record.stage === "map.closed")
    .at(-1);
  assert(closed, "map.closed record written on dispose");
  assert.equal(closed.jobs.running, 0);
  assert.equal(closed.jobs.heldLocks, 0);
  assert.equal(closed.jobs.progressTimers, 0);
  assert.equal(closed.directories.clients, 0);
  assert.equal(closed.directories.uiCursors, 0);
  // Persisted view proves the closing path reached the durable write.
  assert((await fs.stat(path.join(state, "view.json"))).size > 0);
  // A disposed map refuses further work instead of half-running.
  await assert.rejects(
    runtime.core.dispatch("list", { ref: { endpoint: "a", path: source } }),
    /closing/,
  );
  await fs.rm(dir, { recursive: true, force: true });
});
