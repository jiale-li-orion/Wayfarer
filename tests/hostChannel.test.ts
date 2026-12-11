import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { HostChannel } from "../src/runtime/hostChannel";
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

  const again = await f.open();
  try {
    assert.equal(again.mapId, "trial");
    const receipt = await again.operation("pr3-copy-1");
    assert(receipt?.id, "a new window reads the old receipt by operationId");
    const page = await again.jobsPage();
    assert(page.history.some((job: any) => job.id === receipt.id));
    await again.navigate({ endpoint: "b", path: f.target });
    const listed = await again.list({ endpoint: "b", path: f.target });
    assert(listed.entries.some((e) => e.name === "payload.bin"));
  } finally {
    await again.stop("test");
    await again.close();
  }
  for (let attempt = 0; attempt < 200; attempt++) {
    const left = await fs.readdir(f.storage).catch((): string[] => []);
    if (!left.includes("host.json")) break;
    await delay(25);
  }
  const left = await fs.readdir(f.storage).catch((): string[] => []);
  assert(!left.includes("owner.lock.json"), `left: ${left.join(",")}`);
  await f.cleanup();
});
