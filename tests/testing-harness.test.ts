import { mkdtemp, rm, readFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Jobs, QueueCapacityExceeded } from "../src/core/jobs";
import { Profiler } from "../src/core/log";
import type { Job } from "../src/shared/types";
import test from "node:test";
import assert from "node:assert/strict";
import {
  Barrier,
  Deferred,
  ControlledIterator,
  ControlledScheduler,
  FakeClock,
  FaultHooks,
} from "../testing/fault-injection/scheduler";

test("replays commit before an interrupted reply and once-only recovery transition", async () => {
  const trace = new ControlledScheduler();
  const faults = new FaultHooks();
  const boundary = new Barrier();
  const clock = new FakeClock();
  const receipt = new Map<string, number>();
  let writes = 0;
  faults.once("reply", async () => {
    await boundary.wait();
    throw Error("reply lost");
  });
  trace.enqueue("commit", async () => {
    receipt.set("job", ++writes);
    await faults.hit("reply");
  });
  const result = assert.rejects(trace.run("commit"), /reply lost/);
  await boundary.arrived;
  clock.schedule(20, () =>
    trace.enqueue("lookup", () => {
      assert.equal(receipt.get("job"), 1);
    }),
  );
  clock.advance(19);
  assert.deepEqual(trace.ready(), []);
  boundary.release();
  await result;
  clock.advance(20);
  await trace.run("lookup");
  assert.equal(writes, 1);
  assert.deepEqual(trace.trace, ["commit", "lookup"]);
});

test("controlled streams distinguish late frame, end and independent failure", async () => {
  const a = new ControlledIterator<number>(),
    b = new ControlledIterator<number>();
  a.push(1);
  const pending = b.next();
  const rejected = assert.rejects(pending, /broken dependency/);
  b.fail(Error("broken dependency"));
  a.finish();
  await rejected;
  assert.deepEqual(await a.next(), { value: 1, done: false });
  assert.deepEqual(await a.next(), { value: undefined, done: true });
  assert.throws(() => a.push(2), /closed/);
});

test("bounded admission preserves queued identity and rotates to another endpoint", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wf-queue-"));
  const jobs = new Jobs(dir, new Profiler(() => {}), 1, {
    queued: 3,
    queuedPerEndpoint: 2,
  });
  const gate = new Barrier(),
    other = new Deferred<void>(),
    traced: string[] = [];
  jobs.register("transfer", async (ctx) => {
    traced.push(ctx.job.input.label);
    if (ctx.job.input.label === "first") await gate.wait();
    if (ctx.job.input.label === "cold") other.resolve();
  });
  const input = (endpoint: string, label: string) => ({
    target: { endpoint },
    label,
  });
  try {
    await jobs.init();
    jobs.submit("transfer", input("hot", "first"));
    await gate.arrived;
    jobs.submit("transfer", input("hot", "hot-a"));
    jobs.submit("transfer", input("hot", "hot-b"));
    assert.throws(
      () => jobs.submit("transfer", input("hot", "too-many-hot")),
      (e) => e instanceof QueueCapacityExceeded && e.scope === "endpoint",
    );
    jobs.submit("transfer", input("cold", "cold"));
    assert.throws(
      () => jobs.submit("transfer", input("third", "too-many-all")),
      (e) => e instanceof QueueCapacityExceeded && e.scope === "workspace",
    );
    assert.equal(jobs.stats().states.queued, 3);
    assert.equal(jobs.stats().rejected, 2);
    await jobs.durable();
    gate.release();
    await other.promise;
    assert.deepEqual(traced.slice(0, 2), ["first", "cold"]);
  } finally {
    gate.release();
    await jobs.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a runner never starts a later job with an uncommitted admission", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wf-admission-"));
  const jobs = new Jobs(dir, new Profiler(() => {}), 2);
  const delayed = new Barrier(),
    started = new Deferred<void>(),
    first = new Deferred<void>();
  let secondId = "",
    actuallyStarted = false;
  const repo = jobs as unknown as { save(job: Job): Promise<void> };
  const persist = repo.save.bind(jobs);
  repo.save = async (job) => {
    if (job.state === "queued" && job.input.delayed) await delayed.wait();
    await persist(job);
  };
  jobs.register("transfer", async (ctx) => {
    if (ctx.job.input.delayed) {
      assert.equal(
        JSON.parse(
          await readFile(path.join(dir, ctx.job.id + ".input.json"), "utf8"),
        ).delayed,
        true,
      );
      actuallyStarted = true;
      started.resolve();
    }
  });
  jobs.on("change", (job: Job) => {
    if (job.state === "completed" && job.id !== secondId) first.resolve();
  });
  try {
    await jobs.init();
    secondId = jobs.submit("transfer", { delayed: true }).id;
    await delayed.arrived;
    jobs.submit("transfer", { delayed: false });
    await first.promise;
    assert.equal(actuallyStarted, false);
    assert.equal(jobs.get(secondId).state, "queued");
    delayed.release();
    await started.promise;
  } finally {
    delayed.release();
    await jobs.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
