import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { bootstrapMap } from "../src/runtime/bootstrap";
import { MapOwner } from "../src/host/owner";
import { handoffHost, HostChannel } from "../src/runtime/hostChannel";
import type { EndpointConfig } from "../src/shared/types";

const root = path.resolve(".");
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "workspace-map-trial-"));
  const source = path.join(dir, "source");
  const target = path.join(dir, "target");
  await fs.mkdir(source);
  await fs.mkdir(target);
  const storage = path.join(dir, "state");
  const endpoints: EndpointConfig[] = [
    { id: "a", kind: "local", root: source, name: "A" },
    { id: "b", kind: "local", root: target, name: "B" },
  ];
  return {
    dir,
    source,
    target,
    storage,
    endpoints,
    open: () =>
      HostChannel.open({
        storage,
        mapId: "trial",
        entry: path.join(root, "src/host/main.ts"),
        execArgv: ["--import", "tsx"],
        helper: path.join(root, "helpers/endpoint.py"),
        endpoints,
        client: "vscode",
        timeoutMs: 40000,
      }),
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

async function finish(channel: HostChannel, id: string) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const job = await channel.job(id, ["summary"]);
    if (["completed", "failed", "cancelled"].includes(job.state)) return job;
    await delay(25);
  }
  throw Error("Job did not finish");
}

test("the window channel browses, transfers and reads the receipt back", async () => {
  const f = await fixture();
  const first = await f.open();
  let workbenchUrl: string | undefined;
  try {
    // The channel launches the Host itself; the launcher keeps only a handle.
    assert(first.pid > 0);
    const view = await first.navigate({ endpoint: "a", path: f.source });
    assert.equal(view.root.endpoint, "a");

    const payload = Buffer.alloc(256 * 1024);
    for (let offset = 0; offset < payload.length; offset += 4096)
      payload.writeUInt32LE(offset, offset);
    await fs.writeFile(path.join(f.source, "payload.bin"), payload);

    const page = await first.list({ endpoint: "a", path: f.source });
    assert(page.entries.some((e) => e.name === "payload.bin"), "list sees the file");
    const entry = await first.stat({ endpoint: "a", path: path.join(f.source, "payload.bin") });
    assert.equal(entry.size, payload.length);

    const chunk = await first.read(
      { endpoint: "a", path: path.join(f.source, "payload.bin") },
      4096,
      16,
    );
    assert.equal(chunk.length, 16);
    assert.equal(chunk.readUInt32LE(0), 4096);

    const job = await first.transfer(
      {
        sources: [{ endpoint: "a", path: path.join(f.source, "payload.bin") }],
        target: { endpoint: "b", path: f.target },
        mode: "copy",
        conflict: "rename",
      },
      "pr3-copy-1",
    );
    assert(job.id.startsWith("op-"), "the transfer is durable");
    const done = await finish(first, job.id);
    assert.equal(done.state, "completed", done.error);

    const copied = path.join(f.target, "payload.bin");
    const digest = (file: string) =>
      createHash("sha256").update(readFileSync(file)).digest("hex");
    assert.equal(digest(copied), digest(path.join(f.source, "payload.bin")));
    assert.equal((await fs.stat(path.join(f.source, "payload.bin"))).size, payload.length);

    const receipt = await first.operation("pr3-copy-1");
    assert.equal(receipt.id, job.id, "the receipt is the same job");
    workbenchUrl = (await first.openWorkbench()).url;
    // A second call with the same id and different input is an explicit conflict.
    await assert.rejects(
      first.transfer(
        {
          sources: [{ endpoint: "a", path: path.join(f.source, "payload.bin") }],
          target: { endpoint: "b", path: f.source },
          mode: "copy",
          conflict: "skip",
        },
        "pr3-copy-1",
      ),
      /different arguments/,
    );
  } finally {
    // Closing the window must not stop the map.
    first.close();
  }

  const response = await fetch(new URL("/api", workbenchUrl!), {
    method: "POST",
    headers: { "content-type": "application/json", "x-workbench": new URL(workbenchUrl!).searchParams.get("t")! },
    body: JSON.stringify({ method: "operation", args: { operationId: "pr3-copy-1" } }),
  });
  assert.ok(response.ok, "the Workbench page remains reachable after the window socket closes");
  const viewed = await response.json() as { result: { id: string } };
  const again = await f.open();
  try {
    assert.equal(again.mapId, "trial");
    const receipt = await again.operation("pr3-copy-1");
    assert.equal(receipt?.id, viewed.result.id, "the Workbench and new window read the same receipt");
    const page = await again.jobsPage();
    assert(page.history.some((job: any) => job.id === receipt.id));
    await again.navigate({ endpoint: "b", path: f.target });
    const listed = await again.list({ endpoint: "b", path: f.target });
    assert(listed.entries.some((e) => e.name === "payload.bin"));
  } finally {
    again.close();
  }
  try {
    await handoffHost(f.storage, "trial");
    const owner = await MapOwner.claim(f.storage, { mapId: "trial", kind: "window" });
    const window = await bootstrapMap({
      storage: f.storage,
      globalStorage: f.dir,
      mapId: "trial",
      helper: path.resolve("helpers/endpoint.py"),
      endpoints: f.endpoints,
      startMcp: false,
    });
    try {
      const receipt = await window.core.dispatch("operation", { operationId: "pr3-copy-1" });
      assert.equal(receipt.state, "completed");
      assert.equal(receipt.id, (await window.core.jobs.page()).history[0].id);
      assert.equal(await fs.readFile(path.join(f.target, "payload.bin")).then((data) => data.length), 256 * 1024);
    } finally {
      await window.dispose();
      await owner.release();
    }
  } finally {
    await f.cleanup();
  }
});
