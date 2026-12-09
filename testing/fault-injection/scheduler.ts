export class Deferred<T> {
  readonly promise: Promise<T>;
  resolve!: (value: T) => void;
  reject!: (reason: unknown) => void;
  constructor() {
    this.promise = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

export class Barrier {
  private reached = new Deferred<void>();
  private allowed = new Deferred<void>();
  readonly arrived = this.reached.promise;
  async wait() {
    this.reached.resolve();
    await this.allowed.promise;
  }
  release() {
    this.allowed.resolve();
  }
}

type Scheduled = { at: number; order: number; action: () => void };
export class FakeClock {
  private nextOrder = 0;
  private time = 0;
  private readonly events = new Map<number, Scheduled>();
  now() {
    return this.time;
  }
  schedule(delay: number, action: () => void) {
    if (!Number.isFinite(delay) || delay < 0)
      throw Error("invalid timer delay");
    const order = this.nextOrder++;
    this.events.set(order, { at: this.time + delay, order, action });
    return () => this.events.delete(order);
  }
  advance(to: number, maxEvents = 10000) {
    if (!Number.isFinite(to) || to < this.time)
      throw Error("invalid clock advance");
    for (let i = 0; i < maxEvents; i++) {
      const next = [...this.events.values()]
        .filter((e) => e.at <= to)
        .sort((a, b) => a.at - b.at || a.order - b.order)[0];
      if (!next) {
        this.time = to;
        return;
      }
      this.events.delete(next.order);
      this.time = next.at;
      next.action();
    }
    throw Error("controlled timer event budget exhausted");
  }
}
export class ControlledScheduler {
  readonly trace: string[] = [];
  private readonly pending = new Map<string, () => void | Promise<void>>();
  enqueue(id: string, action: () => void | Promise<void>) {
    if (this.pending.has(id)) throw Error("duplicate scheduled event: " + id);
    this.pending.set(id, action);
  }
  ready() {
    return [...this.pending.keys()];
  }
  async run(id: string) {
    const action = this.pending.get(id);
    if (!action) throw Error("event is not ready: " + id);
    this.pending.delete(id);
    this.trace.push(id);
    await action();
  }
}
export class ControlledIterator<T> implements AsyncIterableIterator<T> {
  private readonly values: T[] = [];
  private readonly reads: Deferred<IteratorResult<T>>[] = [];
  private terminal?: { error?: unknown; failed: boolean };
  [Symbol.asyncIterator]() {
    return this;
  }
  push(value: T) {
    if (this.terminal) throw Error("iterator closed");
    const read = this.reads.shift();
    if (read) read.resolve({ value, done: false });
    else this.values.push(value);
  }
  next(): Promise<IteratorResult<T>> {
    if (this.values.length)
      return Promise.resolve({ value: this.values.shift()!, done: false });
    if (this.terminal)
      return this.terminal.failed
        ? Promise.reject(this.terminal.error)
        : Promise.resolve({ value: undefined, done: true });
    const read = new Deferred<IteratorResult<T>>();
    this.reads.push(read);
    return read.promise;
  }
  finish() {
    this.close({ failed: false });
  }
  fail(error: unknown) {
    this.close({ failed: true, error });
  }
  return(): Promise<IteratorResult<T>> {
    this.values.length = 0;
    this.finish();
    return Promise.resolve({ value: undefined, done: true });
  }
  private close(state: { failed: boolean; error?: unknown }) {
    if (this.terminal) return;
    this.terminal = state;
    for (const read of this.reads.splice(0)) {
      if (state.failed) read.reject(state.error);
      else read.resolve({ value: undefined, done: true });
    }
  }
}
export class FaultHooks {
  private readonly faults = new Map<string, () => void | Promise<void>>();
  readonly observations: string[] = [];
  once(point: string, action: () => void | Promise<void>) {
    if (this.faults.has(point)) throw Error("fault already set: " + point);
    this.faults.set(point, action);
  }
  async hit(point: string) {
    this.observations.push(point);
    const action = this.faults.get(point);
    if (!action) return;
    this.faults.delete(point);
    await action();
  }
}
