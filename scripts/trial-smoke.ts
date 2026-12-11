import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { HostChannel } from "../src/runtime/hostChannel";
import type { EndpointConfig } from "../src/shared/types";

/**
 * The trial path exactly as a window runs it: bundled Host, packaged channel,
 * no tsx in the child. Verifies that a 4 MiB copy survives a closed client and
 * that a second client reads the same receipt by operationId.
 */
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = async (file: string) =>
  createHash("sha256").update(await fs.readFile(file)).digest("hex");

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wayfarer-trial-"));
  const source = path.join(dir, "source");
  const target = path.join(dir, "target");
  await fs.mkdir(source);
  await fs.mkdir(target);
  const payload = Buffer.alloc(4 * 1024 * 1024);
  for (let offset = 0; offset < payload.length; offset += 4096)
    payload.writeUInt32LE(offset, offset);
  await fs.writeFile(path.join(source, "payload.bin"), payload);
  const storage = path.join(dir, "state");
  const endpoints: EndpointConfig[] = [
    { id: "a", kind: "local", root: source, name: "A" },
    { id: "b", kind: "local", root: target, name: "B" },
  ];
  const open = (client: string) =>
    HostChannel.open({
      storage,
      mapId: "trial-smoke",
      entry: path.join(process.cwd(), "dist/host.cjs"),
      helper: path.join(process.cwd(), "helpers/endpoint.py"),
      endpoints,
      client,
      timeoutMs: 30000,
    });

  const window = await open("vscode");
  const view = await window.navigate({ endpoint: "a", path: source });
  const page = await window.list({ endpoint: "a", path: source });
  const entry = await window.stat({ endpoint: "a", path: path.join(source, "payload.bin") });
  const job = await window.transfer(
    {
      sources: [{ endpoint: "a", path: path.join(source, "payload.bin") }],
      target: { endpoint: "b", path: target },
      mode: "copy",
      conflict: "rename",
    },
    "trial-copy-1",
  );
  // Close the window mid-flight: the Host owns the job, not this client.
  window.close();
  let state = job.state;
  for (let attempt = 0; attempt < 600 && !["completed", "failed", "cancelled"].includes(state); attempt++) {
    await delay(50);
    const host = await open("vscode");
    try {
      state = (await host.job(job.id, ["summary"])).state;
    } finally {
      host.close();
    }
  }
  const restored = await open("workbench");
  let receipt: any;
  try {
    receipt = await restored.operation("trial-copy-1");
  } finally {
    restored.close();
  }
  const copied = path.join(target, "payload.bin");
  const summary = {
    pid: window.pid,
    mapId: window.mapId,
    root: view.root,
    listed: page.entries.map((e) => e.name),
    bytes: entry.size,
    jobId: job.id,
    state,
    bytesCopied: (await fs.stat(copied)).size,
    sha256: await sha(copied),
    hashesMatch: (await sha(copied)) === (await sha(path.join(source, "payload.bin"))),
    receiptId: receipt?.id ?? null,
    receiptMatches: receipt?.id === job.id,
  };
  const controller = await open("controller");
  try {
    await controller.stop("smoke");
  } finally {
    controller.close();
  }
  for (let attempt = 0; attempt < 200; attempt++) {
    const left = await fs.readdir(storage).catch((): string[] => []);
    if (!left.includes("host.json")) break;
    await delay(25);
  }
  const leftovers = await fs.readdir(storage).catch((): string[] => []);
  console.log(
    JSON.stringify(
      { ...summary, leftovers: leftovers.sort() },
      null,
      2,
    ),
  );
  await fs.rm(dir, { recursive: true, force: true });
  if (!summary.hashesMatch || !summary.receiptMatches || state !== "completed") {
    process.exitCode = 1;
  }
}

void main().catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
