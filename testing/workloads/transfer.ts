import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Core } from "../../src/core/core";
import { Profiler } from "../../src/core/log";
import { QueueCapacityExceeded } from "../../src/core/jobs";

type Config = {
  seed: number;
  arrival: "closed" | "constant" | "burst" | "step";
  perSecond?: number;
  clients: number;
  sourceLayout?: "shared" | "distinct";
  transferConcurrency: number;
  requests: number;
  bytes: number;
  deadlineMs: number;
  maxRssBytes: number;
  queued?: number;
  queuedPerEndpoint?: number;
  runningTransfersPerEndpoint?: number;
  expectedRejected?: boolean;
};
type Observation = {
  id: number;
  offeredMs: number;
  issuedMs: number;
  finishedMs: number;
  state: string;
  job?: string;
  queueMs?: number;
  serviceMs?: number;
  bytes: number;
  detail?: string;
};
const terminal = new Set(["completed", "failed", "cancelled", "paused"]);
const hash = (v: Uint8Array | string) =>
  createHash("sha256").update(v).digest("hex");
function assertInteger(n: number, min: number, max: number, name: string) {
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw Error("Invalid " + name);
}
function validated(config: Config) {
  assertInteger(config.seed, 1, 0xffffffff, "seed");
  assertInteger(config.clients, 1, 32, "clients");
  assertInteger(config.transferConcurrency, 1, 32, "transferConcurrency");
  assertInteger(config.requests, 1, 2000, "requests");
  assertInteger(config.bytes, 1, 64 * 1024 * 1024, "bytes");
  assertInteger(config.deadlineMs, 100, 600000, "deadlineMs");
  assertInteger(
    config.maxRssBytes,
    64 * 1024 * 1024,
    8 * 1024 ** 3,
    "maxRssBytes",
  );
  if (config.sourceLayout !== undefined && !["shared", "distinct"].includes(config.sourceLayout))
    throw Error("Invalid source layout");
  const inputs = config.sourceLayout === "distinct" ? config.requests : 1;
  if ((inputs + config.requests) * config.bytes > 2 * 1024 ** 3)
    throw Error("Temporary storage exceeds harness budget");
  if (!["closed", "constant", "burst", "step"].includes(config.arrival))
    throw Error("Invalid arrival");
  if (config.arrival === "constant" || config.arrival === "step")
    assertInteger(config.perSecond ?? 0, 1, 1000, "arrival rate");
  if (config.queued !== undefined)
    assertInteger(config.queued, 1, 2000, "queued");
  if (config.queuedPerEndpoint !== undefined)
    assertInteger(config.queuedPerEndpoint, 1, 2000, "queuedPerEndpoint");
  if (config.runningTransfersPerEndpoint !== undefined)
    assertInteger(config.runningTransfersPerEndpoint, 1, 32, "runningTransfersPerEndpoint");
  return config;
}
function seededBytes(bytes: number, seed: number) {
  const data = Buffer.alloc(bytes);
  let state = seed >>> 0;
  for (let i = 0; i < bytes; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    data[i] = state & 255;
  }
  return data;
}
function offsets(config: Config) {
  let ms = 0;
  return Array.from({ length: config.requests }, (_, i) => {
    const value = ms;
    if (config.arrival === "constant") ms += 1000 / config.perSecond!;
    if (config.arrival === "step")
      ms +=
        1000 /
        (config.perSecond! * (i < Math.ceil(config.requests / 2) ? 1 : 2));
    return value;
  });
}
function distribution(numbers: number[]) {
  if (!numbers.length) return null;
  const a = numbers.slice().sort((x, y) => x - y);
  const percentile = (p: number) => a[Math.ceil(a.length * p) - 1];
  return {
    samples: a.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    tailBelow100Samples: a.length < 100,
  };
}
async function executeWithStorage(config: Config, tmp: string) {
  const source = path.join(tmp, "source"),
    target = path.join(tmp, "target");
  await fs.mkdir(source);
  await fs.mkdir(target);
  const distinct = config.sourceLayout === "distinct";
  const sources: { file: string; digest: string }[] = [];
  // Each source path and its expected bytes are derived before measurement.
  for (let i = 0; i < (distinct ? config.requests : 1); i++) {
    const file = path.join(source, distinct ? `known-${i}.bin` : "known.bin");
    const seed = distinct ? ((config.seed ^ Math.imul(i + 1, 0x9e3779b9)) >>> 0) : config.seed;
    const payload = seededBytes(config.bytes, seed);
    await fs.writeFile(file, payload);
    sources.push({ file, digest: hash(payload) });
  }
  for (let i = 0; i < config.requests; i++)
    await fs.mkdir(path.join(target, String(i)));
  const timings = new Map<string, { queueMs: number; serviceMs?: number }>();
  const events: Observation[] = [];
  let abortReason: string | undefined;
  let peakRss = process.memoryUsage().rss,
    peakQueue = 0,
    peakRuns = 0,
    peakLeases = 0,
    peakBuffers = 0;
  const core = new Core(
    path.join(tmp, "state"),
    path.resolve("helpers/endpoint.py"),
    new Profiler((line) => {
      const event = JSON.parse(line);
      if (event.stage === "job.start")
        timings.set(event.job, { queueMs: event.queueMs });
      if (event.stage === "job.end") {
        const timing = timings.get(event.job);
        if (timing) timing.serviceMs = event.ms;
      }
    }),
    {
      transferConcurrency: config.transferConcurrency,
      jobCapacity: {
        ...(config.queued ? { queued: config.queued } : {}),
        ...(config.queuedPerEndpoint
          ? { queuedPerEndpoint: config.queuedPerEndpoint }
          : {}),
        ...(config.runningTransfersPerEndpoint
          ? { runningTransfersPerEndpoint: config.runningTransfersPerEndpoint }
          : {}),
      },
    },
  );
  let start = performance.now();
  const pending = new Set<string>();
  const cancelling = new Set<string>();
  const cpuStart = process.cpuUsage();
  function sample() {
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    const stats = core.jobs.stats(),
      resources = core.transfers.stats();
    peakQueue = Math.max(peakQueue, stats.states.queued ?? 0);
    peakRuns = Math.max(peakRuns, stats.running);
    peakBuffers = Math.max(peakBuffers, resources.buffers);
    peakLeases = Math.max(peakLeases, resources.leases);
    if (peakRss > config.maxRssBytes) abortReason ??= "rss budget";
    if (performance.now() - start >= config.deadlineMs)
      abortReason ??= "workload deadline";
    if (abortReason)
      for (const jobId of pending)
        if (!cancelling.has(jobId)) {
          cancelling.add(jobId);
          void core
            .dispatch("jobControl", { id: jobId, action: "cancel" })
            .catch(() => {});
        }
  }
  const stop = (reason: string) => {
    abortReason ??= reason;
    sample();
  };
  const sigint = () => stop("SIGINT"),
    sigterm = () => stop("SIGTERM");
  process.once("SIGINT", sigint);
  process.once("SIGTERM", sigterm);
  let interval: ReturnType<typeof setInterval> | undefined;
  try {
    await core.init([
      { id: "source", kind: "local", name: "Harness source", root: source },
      { id: "target", kind: "local", name: "Harness target", root: target },
    ]);
    start = performance.now();
    interval = setInterval(sample, 15);
    async function issue(i: number, offeredMs: number) {
      const issuedMs = performance.now() - start;
      const row: Observation = {
        id: i,
        offeredMs,
        issuedMs,
        finishedMs: issuedMs,
        state: "not-issued",
        bytes: 0,
      };
      events.push(row);
      if (abortReason) {
        row.detail = abortReason;
        return;
      }
      try {
        const dest = path.join(target, String(i));
        const input = sources[distinct ? i : 0];
        const job = await core.dispatch("transfer", {
          sources: [{ endpoint: "source", path: input.file }],
          target: { endpoint: "target", path: dest },
          mode: "copy",
          conflict: "skip",
          operationId: "workload-" + i,
        });
        row.job = job.id;
        pending.add(job.id);
        sample();
        for (;;) {
          const status = core.jobs.get(job.id);
          if (terminal.has(status.state)) {
            row.state = status.state;
            row.detail = status.error;
            row.finishedMs = performance.now() - start;
            pending.delete(job.id);
            if (status.state === "completed") {
              const output = path.join(dest, path.basename(input.file));
              row.bytes = (await fs.stat(output)).size;
              if (
                row.bytes !== config.bytes ||
                hash(await fs.readFile(output)) !== input.digest
              ) {
                row.state = "oracle-failed";
                row.detail = "target bytes differ from fixture";
              }
            }
            return;
          }
          await delay(12);
        }
      } catch (e) {
        row.state =
          e instanceof QueueCapacityExceeded ? "backpressure" : "error";
        row.detail = String(e);
        row.finishedMs = performance.now() - start;
      }
    }
    if (config.arrival === "closed") {
      let next = 0;
      await Promise.all(
        Array.from({ length: config.clients }, async () => {
          while (next < config.requests) {
            const i = next++;
            await issue(i, performance.now() - start);
          }
        }),
      );
    } else {
      const offsetsMs = offsets(config);
      const runs: Promise<void>[] = [];
      for (let i = 0; i < offsetsMs.length; i++) {
        const due = offsetsMs[i];
        const remaining = due - (performance.now() - start);
        if (remaining > 0 && !abortReason)
          await delay(Math.min(remaining, config.deadlineMs));
        runs.push(issue(i, due));
      }
      await Promise.all(runs);
    }
  } finally {
    if (interval) clearInterval(interval);
    process.off("SIGINT", sigint);
    process.off("SIGTERM", sigterm);
    await core.dispose();
  }
  const wallMs = performance.now() - start;
  for (const row of events) {
    const timing = row.job && timings.get(row.job);
    if (timing) Object.assign(row, timing);
  }
  const cpu = process.cpuUsage(cpuStart);
  const successful = events.filter((e) => e.state === "completed");
  const bytes = successful.reduce((n, row) => n + row.bytes, 0);
  const outcomes = Object.fromEntries(
    [...new Set(events.map((e) => e.state))].map((state) => [
      state,
      events.filter((e) => e.state === state).length,
    ]),
  );
  return {
    version: 1,
    config,
    inputSha256: distinct
      ? hash(sources.map((input) => input.digest).join("\n"))
      : sources[0].digest,
    environment: {
      host: os.hostname(),
      arch: process.arch,
      platform: process.platform,
      node: process.version,
      commit: execFileSync("git", ["rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim(),
      dirty: !!execFileSync("git", ["status", "--porcelain"], {
        encoding: "utf8",
      }).trim(),
    },
    abortReason,
    wallMs,
    outcomes,
    successful: successful.length,
    throughputBytesPerSecond: (bytes * 1000) / wallMs,
    endToEnd: distribution(
      successful.map((row) => row.finishedMs - row.offeredMs),
    ),
    queue: distribution(
      events.flatMap((row) => (row.queueMs === undefined ? [] : [row.queueMs])),
    ),
    service: distribution(
      events.flatMap((row) => (row.serviceMs === undefined ? [] : [row.serviceMs])),
    ),
    offeredToIssue: distribution(
      events
        .filter((row) => row.state !== "not-issued")
        .map((row) => Math.max(0, row.issuedMs - row.offeredMs)),
    ),
    resources: {
      peakRss,
      peakQueue,
      peakRuns,
      peakLeases,
      peakBuffers,
      profilerSamplingMs: 15,
      cpuUserMs: cpu.user / 1000,
      cpuSystemMs: cpu.system / 1000,
      final: core.transfers.stats(),
    },
    observations: events.sort((a, b) => a.id - b.id).map(({ job, ...row }) => row),
  };
}

async function execute(config: Config) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "wf-transfer-workload-"));
  try {
    return await executeWithStorage(config, tmp);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
const [manifest, output] = process.argv.slice(2);
if (!manifest || !output)
  throw Error(
    "Usage: node --import tsx testing/workloads/transfer.ts manifest.json report.json",
  );
const config = validated(JSON.parse(await fs.readFile(manifest, "utf8")));
const result = await execute(config);
await fs.writeFile(output, JSON.stringify(result, null, 2) + "\n", {
  flag: "wx",
  mode: 0o600,
});
if (
  result.abortReason ||
  (config.expectedRejected
    ? !(
        result.outcomes.backpressure &&
        result.successful + result.outcomes.backpressure === config.requests
      )
    : result.successful !== config.requests) ||
  result.resources.final.leases ||
  result.resources.final.buffers
)
  process.exitCode = 1;
