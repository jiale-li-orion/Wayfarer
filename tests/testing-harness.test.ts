import test from "node:test";
import assert from "node:assert/strict";
import {
  Barrier,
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
