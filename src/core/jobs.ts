import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Job } from "../shared/types";
import { Profiler } from "./log";
import { grace, TransportLost } from "./lifecycle";
export class Stopped extends Error {
  constructor(public state: "paused" | "cancelled") {
    super(state);
  }
}
export interface JobContext {
  job: Job;
  check: () => void;
  progress: (fields: Partial<Job>) => void;
  log: (s: string) => void;
  save: () => Promise<void>;
  touch: (key: string) => void;
}
type Runner = (ctx: JobContext) => Promise<any>;
export type JobCapacity = {
  queued?: number;
  queuedPerEndpoint?: number;
  runningTransfersPerEndpoint?: number;
};
export class QueueCapacityExceeded extends Error {
  constructor(
    public scope: "workspace" | "endpoint",
    public limit: number,
  ) {
    super("JOB_QUEUE_FULL " + scope + " limit=" + limit);
  }
}
export class Jobs extends EventEmitter {
  readonly records = new Map<string, Job>();
  private runners = new Map<string, Runner>();
  private running = new Set<string>();
  private requests = new Map<string, "paused" | "cancelled">();
  private held = new Map<string, string[]>();
  private locks = new Map<string, string[]>();
  private writes = Promise.resolve();
  private timers = new Map<string, NodeJS.Timeout>();
  private closed = false;
  private closing?: Promise<void>;
  private executions = new Map<string, Promise<void>>();
  private cleanups = new Map<string, (j: Job) => Promise<void>>();
  private submissions = new Map<string, Promise<any>>();
  private logs = new Set<Promise<void>>();
  private receipts = new Set<string>();
  private pendingAdmission = new Set<string>();
  private lastLane = new Map<string, string>();
  private rejected = 0;
  private get operationsDir() {
    return path.join(this.dir, "operations");
  }
  registerCleanup(kind: string, cleanup: (j: Job) => Promise<void>) {
    this.cleanups.set(kind, cleanup);
  }
  async operation(
    id: string,
    fingerprint: string,
    create: (jobId: string) => Promise<any>,
  ) {
    if (!id || id.length > 256) throw Error("Invalid operationId");
    const jobId = "op-" + createHash("sha256").update(id).digest("hex");
    const existing = this.submissions.get(jobId);
    if (existing) {
      await existing;
      return this.receipt(id, fingerprint);
    }
    const work = (async () => {
      const old = await this.receipt(id, fingerprint);
      if (old) return old;
      const result = await create(jobId);
      const job = this.get(result.id);
      await this.writes;
      return this.summary(job);
    })();
    this.submissions.set(jobId, work);
    try {
      return await work;
    } finally {
      this.submissions.delete(jobId);
    }
  }
  async receipt(id: string, fingerprint?: string) {
    const jobId = "op-" + createHash("sha256").update(id).digest("hex");
    let job = this.records.get(jobId);
    if (!job) {
      const locator = await fs
        .readFile(path.join(this.operationsDir, jobId + ".json"), "utf8")
        .then(JSON.parse, (error) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
      if (!locator) return undefined;
      job = await this.stored(jobId, locator.created);
    }
    if (fingerprint && job!.operationFingerprint !== fingerprint)
      throw Error("operationId already used for different arguments");
    await this.writes;
    return this.summary(job!);
  }
  resumeInterrupted() {
    if (this.closed) return;
    for (const job of this.records.values())
      if (
        job.kind === "transfer" &&
        job.state === "paused" &&
        ["shutdown", "process-interrupted"].includes(job.pauseReason ?? "")
      ) {
        job.state = "queued";
        job.pauseReason = undefined;
      }
    this.pump();
  }
  pauseEndpoint(endpoint: string) {
    for (const job of this.records.values()) {
      if (job.kind !== "transfer" || this.terminal(job)) continue;
      const input = job.input;
      if (
        input.target?.endpoint !== endpoint &&
        !input.sources?.some((r: any) => r.endpoint === endpoint)
      )
        continue;
      if (job.pauseReason === "user" || job.state === "failed") continue;
      job.pauseReason = "endpoint-disconnected";
      if (this.running.has(job.id)) this.requests.set(job.id, "paused");
      else job.state = "paused";
      void this.save(job).catch((error) =>
        this.profile.record("journal.write", {
          job: job.id,
          error: String(error),
        }),
      );
    }
  }

  private get historyDir() {
    return path.join(this.dir, "history");
  }
  private historyCount = 0;
  private transferRevision = 0;
  private transferPages = new Map<
    string,
    { history: ReturnType<Jobs["summary"]>[]; total: number; cursor?: string }
  >();
  private transferKinds = new Map<string, string | null>();
  private readonly recentLimit = 100;
  private readonly checkpointRetries = new Map<string, Map<string, string>>();
  private readonly separateOnAppend = new Set<string>();
  private terminal(j: Pick<Job, "state">) {
    return j.state === "completed" || j.state === "cancelled";
  }
  private archiveName(j: Pick<Job, "created" | "id">) {
    return String(j.created).padStart(16, "0") + "-" + j.id + ".json";
  }
  private trimHistory() {
    const recent = [...this.records.values()]
      .filter((j) => this.terminal(j))
      .sort((a, b) => b.updated - a.updated);
    for (const j of recent.slice(this.recentLimit)) {
      this.records.delete(j.id);
      this.locks.delete(j.id);
      this.dirty.delete(j.id);
      this.inputs.delete(j.id);
      this.receipts.delete(j.id);
    }
  }
  private dirty = new Map<string, Set<string>>();
  private inputs = new Set<string>();
  constructor(
    private dir: string,
    private profile: Profiler,
    private transferLimit = 2,
    private capacity: JobCapacity = {},
  ) {
    super();
    for (const value of Object.values(capacity)) {
      if (!Number.isSafeInteger(value) || value < 1)
        throw Error("Invalid job capacity");
    }
  }
  register(kind: string, runner: Runner) {
    this.runners.set(kind, runner);
  }
  async init() {
    await fs.mkdir(this.historyDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.operationsDir, { recursive: true, mode: 0o700 });
    for await (const entry of await fs.opendir(this.historyDir))
      if (entry.name.endsWith(".json")) this.historyCount++;
    for (const f of await fs.readdir(this.dir)) {
      if (
        !f.endsWith(".json") ||
        f.endsWith(".input.json") ||
        f.endsWith(".result.json")
      )
        continue;
      try {
        const j: Job = JSON.parse(
          await fs.readFile(path.join(this.dir, f), "utf8"),
        );
        const version = (j as any).journalVersion;
        if (this.terminal(j)) {
          // Legacy journals keep their payload and remain readable by id.
          await fs.rename(
            path.join(this.dir, f),
            path.join(this.historyDir, this.archiveName(j)),
          );
          this.historyCount++;
          continue;
        }
        if (version >= 2) {
          if (j.state !== "completed")
            j.input = JSON.parse(
              await fs.readFile(
                path.join(this.dir, j.id + ".input.json"),
                "utf8",
              ),
            );
          this.inputs.add(j.id);
          j.checkpoint = {};
          if (j.state !== "completed") {
            const journal = path.join(this.dir, j.id + ".checkpoint.jsonl");
            if (
              await fs.stat(journal).then(
                () => true,
                () => false,
              )
            ) {
              // A prior writer may have stopped before the final newline.
              this.separateOnAppend.add(j.id);
              for await (const line of createInterface({
                input: createReadStream(journal),
                crlfDelay: Infinity,
              })) {
                if (!line) continue;
                try {
                  const update = JSON.parse(line);
                  if (update.deleted) delete j.checkpoint[update.key];
                  else j.checkpoint[update.key] = update.value;
                } catch (error) {
                  this.profile.record("journal.partial", {
                    job: j.id,
                    error: String(error),
                  });
                }
              }
            }
          }
        }
        this.track(j, !(version >= 2));
        if (["queued", "running"].includes(j.state)) {
          j.state = "paused";
          if (
            j.kind === "transfer" &&
            (version >= 3 || (j as any).lifecycleVersion === 1)
          )
            j.pauseReason ??= "process-interrupted";
          j.progress = "执行中断，检查点已保留";
        }
        if (j.state === "completed") {
          j.input = undefined;
          j.result = undefined;
          j.logs = [];
        }
        this.records.set(j.id, j);
        this.locks.set(j.id, j.checkpoint.locks ?? []);
      } catch (e) {
        this.profile.record("journal.read", { file: f, error: String(e) });
      }
    }
  }
  private lane(j: Pick<Job, "kind" | "input">): string {
    const input = j.input;
    return (
      input?.target?.endpoint ??
      input?.ref?.endpoint ??
      input?.endpoint ??
      "local"
    );
  }
  private reserve(j: Pick<Job, "kind" | "input">) {
    const entries = [...this.records.values()].filter(
      (job) => job.state === "queued",
    );
    const queued = this.capacity.queued ?? 256;
    const perEndpoint = this.capacity.queuedPerEndpoint ?? 64;
    const endpoint = this.lane(j);
    const issue =
      entries.length >= queued
        ? new QueueCapacityExceeded("workspace", queued)
        : entries.filter((job) => this.lane(job) === endpoint).length >=
            perEndpoint
          ? new QueueCapacityExceeded("endpoint", perEndpoint)
          : undefined;
    if (issue) {
      this.rejected++;
      this.profile.record("job.backpressure", {
        scope: issue.scope,
        limit: issue.limit,
        kind: j.kind,
      });
      throw issue;
    }
  }
  private admit(j: Job) {
    this.pendingAdmission.add(j.id);
    void this.save(j).then(
      () => {
        this.pendingAdmission.delete(j.id);
        this.pump();
      },
      (error) => {
        this.pendingAdmission.delete(j.id);
        if (j.state === "queued") {
          j.state = "failed";
          j.error = "Task journal: " + String(error);
          this.emit("change", j);
        }
        this.pump();
      },
    );
  }
  submit(
    kind: string,
    input: any,
    locks: string[] = [],
    identity?: {
      id: string;
      operationId: string;
      operationFingerprint: string;
    },
  ): Job {
    if (this.closed) throw Error("Session is closing");
    if (!this.runners.has(kind)) throw Error("Unknown task kind");
    this.reserve({ kind, input });
    const now = Date.now();
    const j: Job = {
      id: identity?.id ?? randomUUID(),
      ...(identity ?? {}),
      ...(kind === "transfer" && input.workloadId
        ? { workloadId: input.workloadId, workloadPhase: input.workloadPhase }
        : {}),
      kind,
      state: "queued",
      created: now,
      updated: now,
      bytes: 0,
      files: 0,
      input,
      logs: [],
      checkpoint: { locks },
    };
    if (this.records.has(j.id)) throw Error("Task already exists");
    this.track(j, true);
    this.records.set(j.id, j);
    this.locks.set(j.id, locks);
    this.admit(j);
    this.emit("change", j);
    return j;
  }
  private track(j: Job, initial: boolean) {
    const changed = new Set<string>(initial ? Object.keys(j.checkpoint) : []);
    this.dirty.set(j.id, changed);
    j.checkpoint = new Proxy(j.checkpoint, {
      set(target, key, value) {
        changed.add(String(key));
        return Reflect.set(target, key, value);
      },
      deleteProperty(target, key) {
        changed.add(String(key));
        return Reflect.deleteProperty(target, key);
      },
    });
  }
  get(id: string) {
    const j = this.records.get(id);
    if (!j) throw Error("Unknown task");
    return j;
  }
  summary(j: Job) {
    const { checkpoint, input, result, logs, ...summary } = j;
    return summary;
  }
  stats() {
    const states: Record<string, number> = {};
    for (const j of this.records.values())
      states[j.state] = (states[j.state] ?? 0) + 1;
    return {
      records: this.records.size,
      rejected: this.rejected,
      pendingAdmission: this.pendingAdmission.size,
      historyOnDisk: this.historyCount,
      retainedTerminal: [...this.records.values()].filter((j) =>
        this.terminal(j),
      ).length,
      running: this.running.size,
      runners: this.executions.size,
      submissions: this.submissions.size,
      logWrites: this.logs.size,
      closing: this.closed,
      heldLocks: this.held.size,
      progressTimers: this.timers.size,
      states,
    };
  }
  list() {
    return [...this.records.values()]
      .sort((a, b) => b.created - a.created)
      .map((j) => this.summary(j));
  }
  durable() {
    return this.writes;
  }
  busyCount() {
    let count = 0;
    for (const j of this.records.values())
      if (j.state === "running" || j.state === "queued") count++;
    return count;
  }
  active() {
    return this.list().filter((j) => !this.terminal(j));
  }
  /** Cursor is an immutable created/id key. Concurrent completions cannot shift a page. */
  async page(cursor?: string, limit = 50, transfers?: { workloadId?: string }) {
    limit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    await this.writes;
    const matches = (j: Pick<Job, "kind" | "workloadId">) =>
      !transfers ||
      (j.kind === "transfer" &&
        (!transfers.workloadId || j.workloadId === transfers.workloadId));
    const revision = this.transferRevision;
    const filterKey = JSON.stringify([
      transfers?.workloadId ?? null,
      cursor ?? null,
      limit,
    ]);
    const cached = transfers && this.transferPages.get(filterKey);
    if (cached) return { ...cached, active: this.active().filter(matches) };
    let filteredCount = 0;
    const names: string[] = [];
    for await (const entry of await fs.opendir(this.historyDir)) {
      if (!entry.name.endsWith(".json")) continue;
      if (transfers) {
        let meta = this.transferKinds.get(entry.name);
        if (meta === undefined) {
          let archived;
          try {
            archived = JSON.parse(
              await fs.readFile(path.join(this.historyDir, entry.name), "utf8"),
            );
          } catch (error) {
            this.profile.record("journal.read", {
              file: entry.name,
              error: String(error),
            });
            continue;
          }
          meta =
            archived.kind === "transfer"
              ? String(archived.workloadId ?? "")
              : null;
          if (this.transferKinds.size >= 4096)
            this.transferKinds.delete(this.transferKinds.keys().next().value!);
          this.transferKinds.set(entry.name, meta);
        }
        if (
          meta === null ||
          (transfers.workloadId && transfers.workloadId !== meta)
        )
          continue;
        filteredCount++;
      }
      if (cursor && entry.name >= cursor) continue;
      names.push(entry.name);
      names.sort((a, b) => b.localeCompare(a));
      if (names.length > limit + 1) names.pop();
    }
    const hasMore = names.length > limit;
    const chosen = names.slice(0, limit);
    const history = [];
    for (const name of chosen) {
      try {
        history.push(
          this.summary(
            JSON.parse(
              await fs.readFile(path.join(this.historyDir, name), "utf8"),
            ),
          ),
        );
      } catch (error) {
        this.profile.record("journal.read", {
          file: name,
          error: String(error),
        });
      }
    }
    const result = {
      active: this.active().filter(matches),
      history,
      cursor: hasMore ? chosen.at(-1) : undefined,
      total: transfers ? filteredCount : this.historyCount,
    };
    if (transfers && this.transferRevision === revision) {
      if (this.transferPages.size >= 32)
        this.transferPages.delete(this.transferPages.keys().next().value!);
      this.transferPages.set(filterKey, {
        history,
        cursor: result.cursor,
        total: result.total,
      });
    }
    return result;
  }
  private async stored(id: string, created?: number) {
    if (!id || path.basename(id) !== id || id.includes("\\"))
      throw Error("Invalid task id");
    const current = await fs
      .readFile(path.join(this.dir, id + ".json"), "utf8")
      .catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
    if (current) return JSON.parse(current);
    if (created !== undefined)
      return JSON.parse(
        await fs.readFile(
          path.join(this.historyDir, this.archiveName({ id, created })),
          "utf8",
        ),
      );
    for await (const entry of await fs.opendir(this.historyDir)) {
      if (entry.name.endsWith("-" + id + ".json"))
        return JSON.parse(
          await fs.readFile(path.join(this.historyDir, entry.name), "utf8"),
        );
    }
    throw Error("Unknown task");
  }
  private detailPage(j: Job, offset: number, limit: number) {
    const { checkpoint, ...detail } = j;
    let result = j.result;
    const entries = Array.isArray(result) ? result : result?.entries;
    if (Array.isArray(entries))
      result = {
        ...(Array.isArray(result) ? {} : result),
        entries: entries.slice(offset, offset + limit),
        offset,
        total: entries.length,
        hasMore: offset + limit < entries.length,
      };
    return {
      ...detail,
      result,
      checkpointFile: path.join(this.dir, j.id + ".checkpoint.jsonl"),
      resultFile: path.join(this.dir, j.id + ".result.json"),
    };
  }
  async selectedSummary(id: string) {
    const j = this.records.get(id) ?? (await this.stored(id));
    return this.summary(j);
  }
  async details(id: string, offset = 0, limit = 200) {
    offset = Math.max(0, Math.floor(offset));
    limit = Math.max(1, Math.min(1000, Math.floor(limit)));
    const j = this.records.get(id);
    if (j && !this.terminal(j)) return this.detailPage(j, offset, limit);
    try {
      await this.writes;
    } catch {
      if (j) return this.detailPage(j, offset, limit);
      throw Error("Task journal write failed");
    }
    const stored = await this.stored(id);
    const payload = await fs
      .readFile(path.join(this.dir, id + ".result.json"), "utf8")
      .then(JSON.parse, () => ({
        result: stored.result,
        logs: stored.logs ?? [],
      }));
    const input = await fs
      .readFile(path.join(this.dir, id + ".input.json"), "utf8")
      .then(JSON.parse, () => stored.input);
    return this.detailPage(
      { ...stored, ...payload, input, checkpoint: {} },
      offset,
      limit,
    );
  }
  control(id: string, action: "pause" | "resume" | "cancel") {
    const j = this.get(id);
    if (j.kind === "package" && action === "pause")
      throw Error("包管理器支持取消；管理器执行状态会保留。");
    if (j.kind === "testing" && action !== "cancel")
      throw Error("测试支持取消，重新执行需提交新计划");
    if (action === "resume") {
      if (!["paused", "failed"].includes(j.state))
        throw Error("Task is not resumable");
      if (j.kind === "package" && j.checkpoint.process)
        throw Error(
          "Package manager process state must be checked; submit a new command",
        );
      this.reserve(j);
      j.pauseReason = undefined;
      j.state = "queued";
      j.error = undefined;
      this.requests.delete(id);
      this.admit(j);
      this.emit("change", j);
      return j;
    } else {
      const state = action === "pause" ? "paused" : "cancelled";
      if (action === "pause") j.pauseReason = "user";
      if (["completed", "cancelled"].includes(j.state)) return j;
      if (this.running.has(id)) this.requests.set(id, state);
      else if (state === "cancelled" && this.cleanups.has(j.kind)) {
        j.state = "running";
        this.running.add(id);
        this.requests.set(id, "cancelled");
        const cleanup = this.cancel(j)
          .catch((error) => {
            j.error = "Task journal: " + String(error);
            this.profile.record("journal.write", {
              job: j.id,
              error: String(error),
            });
            this.emit("change", j);
          })
          .finally(() => {
            this.running.delete(id);
            this.executions.delete(id);
            this.pump();
          });
        this.executions.set(id, cleanup);
      } else j.state = state;
    }
    void this.save(j)
      .then(() => this.trimHistory())
      .catch((error) =>
        this.profile.record("journal.write", {
          job: j.id,
          error: String(error),
        }),
      );
    this.emit("change", j);
    this.pump();
    return j;
  }
  private conflict(keys: string[]) {
    for (const existing of this.held.values())
      for (const a of keys)
        for (const b of existing)
          if (
            a === b ||
            a.startsWith(b.replace(/\/$/, "") + "/") ||
            b.startsWith(a.replace(/\/$/, "") + "/")
          )
            return true;
    return false;
  }
  private transferEndpoints(job: Job) {
    const endpoints = new Set<string>();
    for (const source of job.input?.sources ?? []) endpoints.add(source.endpoint);
    const target = job.input?.target?.endpoint;
    if (target) endpoints.add(target);
    return endpoints;
  }
  private withinEndpointBudget(job: Job) {
    const limit = this.capacity.runningTransfersPerEndpoint;
    if (job.kind !== "transfer" || limit === undefined) return true;
    const occupied = new Map([...this.transferEndpoints(job)].map((id) => [id, 0]));
    for (const id of this.running) {
      const active = this.get(id);
      if (active.kind !== "transfer") continue;
      for (const endpoint of this.transferEndpoints(active)) {
        const count = occupied.get(endpoint);
        if (count === undefined) continue;
        if (count + 1 >= limit) return false;
        occupied.set(endpoint, count + 1);
      }
    }
    return true;
  }
  private pump() {
    if (this.closed) return;
    const laneGroups = new Map<string, Map<string, Job[]>>();
    for (const job of this.records.values()) {
      if (
        job.state !== "queued" ||
        this.running.has(job.id) ||
        this.executions.has(job.id) ||
        this.pendingAdmission.has(job.id)
      )
        continue;
      let lanes = laneGroups.get(job.kind);
      if (!lanes) laneGroups.set(job.kind, (lanes = new Map()));
      const lane = this.lane(job);
      let list = lanes.get(lane);
      if (!list) lanes.set(lane, (list = []));
      list.push(job);
    }
    for (const [kind, lanes] of laneGroups) {
      const keys = [...lanes.keys()];
      const start =
        (keys.indexOf(this.lastLane.get(kind) ?? "") + 1) % keys.length;
      const byTurn = keys.slice(start).concat(keys.slice(0, start));
      let slots =
        (kind === "transfer" ? this.transferLimit : 2) -
        [...this.running].filter((id) => this.get(id).kind === kind).length;
      while (slots > 0) {
        let started = false;
        for (const lane of byTurn) {
          const list = lanes.get(lane)!;
          const index = list.findIndex(
            (j) =>
              this.withinEndpointBudget(j) && !this.conflict(this.locks.get(j.id) ?? []),
          );
          if (index < 0) continue;
          const [j] = list.splice(index, 1);
          started = true;
          this.lastLane.set(kind, lane);
          this.running.add(j.id);
          this.held.set(j.id, this.locks.get(j.id) ?? []);
          const execution = this.run(j).finally(() => {
            if (this.executions.get(j.id) === execution)
              this.executions.delete(j.id);
            this.pump();
          });
          this.executions.set(j.id, execution);
          if (--slots === 0) break;
        }
        if (!started) break;
      }
    }
  }
  private async run(j: Job) {
    j.state = "running";
    j.updated = Date.now();
    this.profile.record("job.start", {
      job: j.id,
      kind: j.kind,
      queueMs: j.updated - j.created,
    });
    this.emit("change", j);
    const start = performance.now();
    const ctx: JobContext = {
      job: j,
      check: () => {
        const s = this.requests.get(j.id);
        if (s) throw new Stopped(s);
        if (this.closed) throw new Stopped("paused");
      },
      progress: (fields) => {
        Object.assign(j, fields);
        j.updated = Date.now();
        this.schedule(j);
      },
      log: (s) => {
        const writing = fs
          .appendFile(path.join(this.dir, j.id + ".log"), s + "\n", {
            mode: 0o600,
          })
          .catch((error) =>
            this.profile.record("job.log.write", {
              job: j.id,
              error: String(error),
            }),
          );
        this.logs.add(writing);
        void writing.finally(() => this.logs.delete(writing));
        j.logs.push(s.slice(-16384));
        while (j.logs.join("").length > 32768) j.logs.shift();
        this.profile.record("job.output", { job: j.id, text: s.slice(-8192) });
        this.schedule(j);
      },
      touch: (key) => this.dirty.get(j.id)?.add(key),
      save: () => this.save(j),
    };
    try {
      j.result = await this.runners.get(j.kind)!(ctx);
      j.state = "completed";
      j.pauseReason = undefined;
      j.checkpoint = { locks: j.checkpoint.locks };
    } catch (e) {
      if (e instanceof Stopped || this.closed || this.requests.has(j.id)) {
        j.state =
          e instanceof Stopped
            ? e.state
            : (this.requests.get(j.id) ?? "paused");
      } else if (j.kind === "transfer" && e instanceof TransportLost) {
        j.state = "paused";
        j.pauseReason = "network";
        j.error = String(e);
        this.emit("recover", j.id);
      } else {
        j.state = "failed";
        j.error = String(e);
      }
      if (j.state === "cancelled") await this.cleanup(j);
    } finally {
      clearTimeout(this.timers.get(j.id));
      this.timers.delete(j.id);
      j.updated = Date.now();
      this.requests.delete(j.id);
      this.running.delete(j.id);
      this.held.delete(j.id);
      let stored = true;
      await this.save(j).catch((error) => {
        stored = false;
        j.error = "任务记录写入失败：" + String(error);
        this.profile.record("journal.write", {
          job: j.id,
          error: String(error),
        });
      });
      if (this.terminal(j) && stored) {
        j.result = undefined;
        j.input = undefined;
        j.logs = [];
      }
      this.emit("change", j);
      this.profile.record("job.end", {
        job: j.id,
        kind: j.kind,
        state: j.state,
        ms: performance.now() - start,
        bytes: j.bytes,
        MiBps: j.bytes / 1048576 / ((performance.now() - start) / 1000),
        error: j.error,
      });
      this.trimHistory();
      this.pump();
    }
  }
  private schedule(j: Job) {
    if (this.timers.has(j.id)) return;
    this.timers.set(
      j.id,
      setTimeout(() => {
        this.timers.delete(j.id);
        this.emit("change", j);
        void this.save(j).catch((error) =>
          this.profile.record("journal.write", {
            job: j.id,
            error: String(error),
          }),
        );
      }, 200),
    );
  }
  private save(j: Job) {
    const { input, checkpoint, result, logs, ...metadata } = j;
    const completed = this.terminal(metadata);
    const payload =
      completed && (input !== undefined || result !== undefined)
        ? JSON.stringify({ result, logs })
        : undefined;
    const data = JSON.stringify({
      ...metadata,
      ...(!completed ? { result, logs } : {}),
      journalVersion: 2,
      lifecycleVersion: 1,
    });
    const dirty = this.dirty.get(j.id) ?? new Set<string>();
    const changes = new Map(
      [...dirty].map((key) => [
        key,
        JSON.stringify({
          key,
          value: checkpoint[key],
          deleted: !(key in checkpoint),
        }),
      ]),
    );
    dirty.clear();
    const file = completed
        ? path.join(this.historyDir, this.archiveName(j))
        : path.join(this.dir, j.id + ".json"),
      journal = path.join(this.dir, j.id + ".checkpoint.jsonl");
    this.writes = this.writes
      .catch(() => {})
      .then(async () => {
        const retry = this.checkpointRetries.get(j.id);
        const pending = retry ?? changes;
        if (retry) for (const [key, change] of changes) retry.set(key, change);
        try {
          if (!this.inputs.has(j.id) && input !== undefined) {
            await fs.writeFile(
              path.join(this.dir, j.id + ".input.json"),
              JSON.stringify(input),
              { mode: 0o600 },
            );
            this.inputs.add(j.id);
          }
          if (pending.size && !completed) {
            const separator = this.separateOnAppend.has(j.id) ? "\n" : "";
            try {
              await fs.appendFile(
                journal,
                separator + [...pending.values()].join("\n") + "\n",
                { mode: 0o600 },
              );
            } catch (error) {
              this.separateOnAppend.add(j.id);
              throw error;
            }
            this.checkpointRetries.delete(j.id);
            this.separateOnAppend.delete(j.id);
          }
        } catch (error) {
          if (pending.size) this.checkpointRetries.set(j.id, pending);
          throw error;
        }
        if (payload !== undefined)
          await fs.writeFile(
            path.join(this.dir, j.id + ".result.json"),
            payload,
            { mode: 0o600 },
          );
        await fs.writeFile(file + ".tmp", data, { mode: 0o600 });
        await fs.rename(file + ".tmp", file);
        if (metadata.operationId && !this.receipts.has(j.id)) {
          const locator = path.join(this.operationsDir, j.id + ".json");
          await fs.writeFile(
            locator + ".tmp",
            JSON.stringify({ created: j.created }),
            { mode: 0o600 },
          );
          await fs.rename(locator + ".tmp", locator);
          this.receipts.add(j.id);
        }
        if (completed) {
          const previous = await fs
            .stat(path.join(this.dir, j.id + ".json"))
            .catch(() => undefined);
          await fs.rm(path.join(this.dir, j.id + ".json"), { force: true });
          if (previous) this.historyCount++;
          if (metadata.kind === "transfer") {
            this.transferRevision++;
            this.transferPages.clear();
          }
          await fs.rm(journal, { force: true });
          this.checkpointRetries.delete(j.id);
          this.separateOnAppend.delete(j.id);
          this.dirty.delete(j.id);
          this.inputs.delete(j.id);
        }
      });
    return this.writes;
  }
  private async cleanup(j: Job) {
    try {
      await this.cleanups.get(j.kind)?.(j);
    } catch (error) {
      this.profile.record("job.cleanup", { job: j.id, error: String(error) });
    }
  }
  private async cancel(j: Job) {
    await this.cleanup(j);
    j.state = "cancelled";
    j.updated = Date.now();
    await this.save(j);
    this.emit("change", j);
    this.trimHistory();
  }
  async cleanupTask(id: string) {
    const job = this.records.get(id) ?? (await this.stored(id));
    if (job.state !== "cancelled")
      throw Error("Cleanup is for cancelled tasks");
    await this.cleanup(job);
    await this.save(job);
    return this.summary(job);
  }
  dispose(force: () => void = () => {}) {
    return (this.closing ??= this.close(force));
  }
  private async close(force: () => void) {
    this.closed = true;
    for (const id of this.running) {
      const j = this.get(id);
      if (!this.requests.has(id)) {
        this.requests.set(id, "paused");
        j.pauseReason = "shutdown";
      }
    }
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const j of this.records.values())
      if (j.state === "queued" && !this.running.has(j.id)) {
        j.state = "paused";
        j.pauseReason = "shutdown";
        await this.save(j);
      }
    await grace(Promise.all([...this.executions.values()]), force);
    await Promise.all([...this.logs]);
    await this.writes;
  }
}
