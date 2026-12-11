import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HostChannel } from "../src/runtime/hostChannel";
import { WorkbenchServer } from "../src/workbench/server";
import type { EndpointConfig } from "../src/shared/types";

const root = path.resolve(".");
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wayfarer-workbench-"));
  const source = path.join(dir, "source");
  const target = path.join(dir, "target");
  await fs.mkdir(source);
  await fs.mkdir(target);
  await fs.writeFile(path.join(source, "payload.bin"), Buffer.alloc(2 * 1024 * 1024, 3));
  const endpoints: EndpointConfig[] = [
    { id: "a", kind: "local", root: source, name: "A" },
    { id: "b", kind: "local", root: target, name: "B" },
  ];
  return { dir, source, target, endpoints, storage: path.join(dir, "state") };
}

test("the page reads one Host, controls the same job and stops sampling when closed", async () => {
  const f = await fixture();
  const channel = await HostChannel.open({
    storage: f.storage,
    mapId: "bench",
    entry: path.join(root, "src/host/main.ts"),
    execArgv: ["--import", "tsx"],
    helper: path.join(root, "helpers/endpoint.py"),
    endpoints: f.endpoints,
    client: "workbench",
    timeoutMs: 40000,
  });
  const server = await WorkbenchServer.start({
    channel,
    mapId: "bench",
    token: "t0ken",
    log: () => {},
  });
  const base = server.url.replace(/\/\?t=.*$/, "");
  const call = async (method: string, args: any = {}) => {
    const answer = await fetch(base + "/api", {
      method: "POST",
      headers: { "content-type": "application/json", "x-workbench": "t0ken" },
      body: JSON.stringify({ method, args }),
    });
    const body: any = await answer.json();
    return { status: answer.status, body };
  };
  const events: any[] = [];
  try {
    // Loopback page still needs the session token.
    assert.equal((await fetch(base + "/")).status, 401);
    const page = await fetch(server.url);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert(html.includes("Workbench"), "page renders");
    assert(html.includes("作业"), "page has the job panel");

    // A stream stands in for an open page: sampling is page interest.
    const stream = await fetch(base + "/events?t=t0ken");
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    for (;;) {
      const { value } = await reader.read();
      if (value) {
        events.push(Buffer.from(value).toString("utf8"));
        break;
      }
    }
    const host = await call("host");
    assert.equal(host.body.result.mapId, "bench");

    const machines = await call("machines");
    assert.equal(machines.status, 200);
    assert(Array.isArray(machines.body.result), "machines is a list");
    assert(machines.body.result.length >= 1, "endpoints are summarised");
    const card = machines.body.result[0];
    assert(card.id && typeof card.name === "string", "a machine card carries id and name");

    // Submit through the same Host the window would use.
    const job = await channel.transfer(
      {
        sources: [{ endpoint: "a", path: path.join(f.source, "payload.bin") }],
        target: { endpoint: "b", path: f.target },
        mode: "copy",
        conflict: "rename",
      },
      "bench-copy-1",
    );
    let listed: any;
    for (let attempt = 0; attempt < 400; attempt++) {
      listed = await call("jobsPage", { limit: 20 });
      const rows = listed.body.result.history.concat(listed.body.result.active);
      if (rows.some((row: any) => row.id === job.id)) break;
      await delay(25);
    }
    const rows = listed.body.result.history.concat(listed.body.result.active);
    const row = rows.find((r: any) => r.id === job.id);
    assert(row, "the page sees the window's job");
    assert.equal(row.kind, "transfer");

    // Pause then resume through the page reaches the same Jobs queue.
    const paused = await call("jobControl", { id: job.id, action: "pause" });
    assert.equal(paused.status, 200);
    const resume = await call("jobControl", { id: job.id, action: "resume" });
    assert.equal(resume.status, 200);
    let state = "";
    for (let attempt = 0; attempt < 600; attempt++) {
      const detail = await call("job", { id: job.id, fields: ["summary"] });
      state = detail.body.result.state;
      if (["completed", "failed", "cancelled"].includes(state)) break;
      await delay(25);
    }
    assert.equal(state, "completed");
    const receipt = await call("operation", { operationId: "bench-copy-1" });
    assert.equal(receipt.body.result.id, job.id, "the page reads the same receipt");

    // Closed method and closed page behave explicitly.
    const denied = await call("endpointControl", { endpoint: "a", action: "connect" });
    assert.equal(denied.status, 403);

    reader.cancel().catch(() => {});
    await delay(100);
    const samplesBefore = server.stats().samples;
    const idle = await call("machines");
    assert.deepEqual(idle.body.result, [], "no page, no sampling");
    assert.equal(server.stats().samples, samplesBefore);
    assert.equal(server.stats().rejected > 0, true);
  } finally {
    // Closing the page is not a stop: the Host is asked explicitly, so the
    // test does not leave an executor behind.
    await channel.stop("test").catch(() => {});
    await server.close();
    // The Host finishes its own shutdown after `stop`; retry until it is gone.
    await fs.rm(f.dir, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 50,
    });
  }
});
