import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const [input, output, diagnostic] = process.argv.slice(2);
if (!input || !output || (diagnostic !== undefined && diagnostic !== "--syscalls"))
  throw Error("Usage: node testing/profiling/transfer-profile.mjs manifest.json new-output-directory [--syscalls]");

const dir = path.resolve(output);
await mkdir(dir);
const manifest = path.resolve(input);
const workload = JSON.parse(await readFile(manifest, "utf8"));
if (!Number.isSafeInteger(workload.deadlineMs) || workload.deadlineMs < 100 || workload.deadlineMs > 600000)
  throw Error("Invalid workload deadline");
const control = ["--import", "tsx", "testing/workloads/transfer.ts", manifest];
const report = path.join(dir, "workload.json");
const options = { stdio: "inherit", timeout: workload.deadlineMs + 30000 };
execFileSync(process.execPath, [
  "--cpu-prof", "--heap-prof", "--diagnostic-dir=" + dir,
  ...control, report,
], options);

const files = await readdir(dir);
async function diagnosticFile(extension) {
  const file = files.find((name) => name.endsWith(extension));
  if (!file) throw Error("Missing " + extension + " profile");
  return JSON.parse(await readFile(path.join(dir, file), "utf8"));
}

const cpu = await diagnosticFile(".cpuprofile");
const durations = new Map();
for (const [i, id] of cpu.samples.entries())
  durations.set(id, (durations.get(id) ?? 0) + cpu.timeDeltas[i]);
const nodes = new Map(cpu.nodes.map((node) => [node.id, node]));
const frames = new Map();
for (const node of cpu.nodes) {
  const frame = node.callFrame;
  const name = frame.functionName || "(anonymous)";
  const url = frame.url.replaceAll(process.cwd(), "<repo>");
  const key = JSON.stringify([name, url, frame.lineNumber, frame.columnNumber]);
  const row = frames.get(key) ?? {
    name, url, line: frame.lineNumber + 1, selfSamples: 0, selfUs: 0,
  };
  row.selfSamples += node.hitCount ?? 0;
  row.selfUs += durations.get(node.id) ?? 0;
  frames.set(key, row);
}
const inclusiveTimes = new Map();
function inclusive(id) {
  if (inclusiveTimes.has(id)) return inclusiveTimes.get(id);
  const node = nodes.get(id);
  const time = (durations.get(id) ?? 0) +
    (node.children ?? []).reduce((total, child) => total + inclusive(child), 0);
  inclusiveTimes.set(id, time);
  return time;
}
const stacks = cpu.nodes.map((node) => ({
  name: node.callFrame.functionName || "(anonymous)",
  url: node.callFrame.url.replaceAll(process.cwd(), "<repo>"),
  line: node.callFrame.lineNumber + 1,
  inclusiveUs: inclusive(node.id),
  selfUs: durations.get(node.id) ?? 0,
}));
const heap = await diagnosticFile(".heapprofile");
const heapSites = new Map();
for (const sample of heap.samples)
  heapSites.set(sample.nodeId, (heapSites.get(sample.nodeId) ?? 0) + sample.size);
const sampled = [];
function collectHeap(node) {
  const bytes = heapSites.get(node.id);
  if (bytes) sampled.push({
    name: node.callFrame.functionName || "(anonymous)",
    url: node.callFrame.url.replaceAll(process.cwd(), "<repo>"),
    line: node.callFrame.lineNumber + 1, bytes,
  });
  for (const child of node.children ?? []) collectHeap(child);
}
collectHeap(heap.head);
const outputFile = path.join(dir, "summary.json");
const summary = {
  cpu: {
    sampleCount: cpu.samples.length,
    hottestSelfFrames: [...frames.values()].sort((a, b) => b.selfUs - a.selfUs).slice(0, 25),
    hottestInclusiveStacks: stacks.filter((row) => !["(root)", "(idle)"].includes(row.name))
      .sort((a, b) => b.inclusiveUs - a.inclusiveUs).slice(0, 25),
  },
  heap: {
    sampledBytes: [...heapSites.values()].reduce((a, b) => a + b, 0),
    hottestAllocationSites: sampled.sort((a, b) => b.bytes - a.bytes).slice(0, 25),
  },
};
await writeFile(outputFile, JSON.stringify(summary, null, 2) + "\n", { flag: "wx" });

if (diagnostic === "--syscalls") {
  if (process.platform !== "linux") throw Error("--syscalls requires Linux strace");
  // Separate from the sampling run. Parallel syscall spans can overlap.
  execFileSync("strace", [
    "-f", "-c", "-w", "-e",
    "trace=openat,read,pread64,write,pwrite64,fsync,fdatasync,rename,renameat,renameat2,futex",
    "-o", path.join(dir, "syscalls.txt"),
    process.execPath, ...control, path.join(dir, "syscall-workload.json"),
  ], options);
}

