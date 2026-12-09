import { createHash } from "node:crypto";
import { parse } from "smol-toml";
import type { Endpoints } from "../adapters/registry";
import { pathApi } from "../shared/paths";
import type { Entry, Ref } from "../shared/types";
import type { JobContext } from "./jobs";

export const verificationPath = ".wayfarer/verification.json";
const configPath = ".testing-skill.toml";
const tiers = ["smoke", "pr", "extended"];
const evidenceKinds = ["design", "source", "isolated", "live"];
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

type Source = { path: string; line?: number; label?: string };
type Evidence = {
  id: string;
  kind: "design" | "source" | "isolated" | "live";
  verdict: string;
  summary: string;
  commit?: string;
  source?: Source;
  jobId?: string;
};
type Measurement = {
  baseline: string;
  candidate: string;
  changedConditions: string[];
  attribution: string;
  buckets: {
    name: string;
    baselineRate: number;
    candidateRate: number;
    baselineCount: number;
    candidateCount: number;
  }[];
};
type Contract = {
  id: string;
  behavior: string;
  failure: string;
  oracle: string;
  source: Source;
  evidence: Evidence[];
  measurement?: Measurement;
};
type Verification = {
  version: 1;
  title: string;
  before: string[];
  after: string[];
  contracts: Contract[];
  rounds: {
    id: string;
    contract: string;
    budget: string;
    finding: string;
    next: string;
    jobId?: string;
  }[];
  counterexamples: {
    id: string;
    contract: string;
    summary: string;
    reproduce: Source;
  }[];
};
type Step = {
  id: string;
  argv: string[];
  timeoutSeconds: number;
  cwd?: string;
};
type Plan = {
  ref: Ref;
  tier: string;
  commit?: string;
  dirty?: boolean;
  steps: Step[];
  fingerprint: string;
  configSha256: string;
  contract?: string;
  round?: string;
};

function rows(value: unknown, label: string, limit: number): unknown[] {
  if (!Array.isArray(value) || value.length > limit)
    throw Error("无效验证记录 · " + label);
  return value;
}
function object(value: unknown): Record<string, any> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw Error("验证记录应为对象");
  return value;
}
function text(value: unknown, label: string, max = 2000): string {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw Error("无效验证记录 · " + label);
  return value;
}
function id(value: unknown) {
  const result = text(value, "ID", 100);
  if (!/^[A-Za-z0-9._-]+$/.test(result)) throw Error("无效验证记录 ID");
  return result;
}
function optional(value: unknown, label: string) {
  return value === undefined ? undefined : text(value, label, 160);
}
function projectPath(value: unknown) {
  const path = text(value, "项目相对路径", 1000);
  if (
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes(":") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw Error("验证资料需使用项目内相对路径");
  return path;
}
function source(value: unknown): Source {
  const s = object(value);
  if (s.line !== undefined && (!Number.isSafeInteger(s.line) || s.line <= 0))
    throw Error("源码行号无效");
  return {
    path: projectPath(s.path),
    line: s.line,
    label: optional(s.label, "源码标签"),
  };
}
function unique<T extends { id: string }>(items: T[]): T[] {
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw Error("验证记录 ID 重复");
  return items;
}
function measurement(value: unknown): Measurement | undefined {
  if (value === undefined) return undefined;
  const item = object(value);
  const rate = (v: unknown) => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1)
      throw Error("评测比例应在 0 到 1 之间");
    return v;
  };
  const count = (v: unknown) => {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1)
      throw Error("评测样本数应为正整数");
    return v;
  };
  return {
    baseline: text(item.baseline, "基线条件"),
    candidate: text(item.candidate, "候选条件"),
    changedConditions: rows(item.changedConditions, "条件变化", 20).map((v) =>
      text(v, "条件变化"),
    ),
    attribution: text(item.attribution, "归因范围"),
    buckets: rows(item.buckets, "评测分桶", 60).map((v) => {
      const bucket = object(v);
      return {
        name: text(bucket.name, "分桶"),
        baselineRate: rate(bucket.baselineRate),
        candidateRate: rate(bucket.candidateRate),
        baselineCount: count(bucket.baselineCount),
        candidateCount: count(bucket.candidateCount),
      };
    }),
  };
}
export function parseVerification(raw: string): Verification {
  const file = object(JSON.parse(raw));
  if (file.version !== 1) throw Error("架构验证记录需要 version: 1");
  const contracts = unique(
    rows(file.contracts, "契约", 80).map((value) => {
      const c = object(value);
      const evidence = unique(
        rows(c.evidence ?? [], "证据", 100).map((value) => {
          const e = object(value);
          if (!evidenceKinds.includes(e.kind)) throw Error("未知证据类型");
          return {
            id: id(e.id),
            kind: e.kind,
            verdict: text(e.verdict, "证据结论", 120),
            summary: text(e.summary, "证据说明"),
            commit: optional(e.commit, "证据版本"),
            source: e.source === undefined ? undefined : source(e.source),
            jobId: e.jobId === undefined ? undefined : id(e.jobId),
          };
        }),
      );
      return {
        id: id(c.id),
        behavior: text(c.behavior, "行为契约"),
        failure: text(c.failure, "故障"),
        oracle: text(c.oracle, "独立判据"),
        source: source(c.source),
        measurement: measurement(c.measurement),
        evidence,
      };
    }),
  );
  function contract(value: unknown) {
    const key = id(value);
    if (!contracts.some((row) => row.id === key))
      throw Error("找不到关联契约 " + key);
    return key;
  }
  return {
    version: 1,
    title: text(file.title, "标题", 150),
    before: rows(file.before, "原路径", 12).map((v) => text(v, "节点", 160)),
    after: rows(file.after, "新路径", 12).map((v) => text(v, "节点", 160)),
    contracts,
    rounds: unique(
      rows(file.rounds ?? [], "轮次", 100).map((value) => {
        const r = object(value);
        return {
          id: id(r.id),
          contract: contract(r.contract),
          budget: text(r.budget, "预算"),
          finding: text(r.finding, "发现"),
          next: text(r.next, "下一步或停止理由"),
          jobId: r.jobId === undefined ? undefined : id(r.jobId),
        };
      }),
    ),
    counterexamples: unique(
      rows(file.counterexamples ?? [], "反例", 100).map((value) => {
        const c = object(value);
        return {
          id: id(c.id),
          contract: contract(c.contract),
          summary: text(c.summary, "反例"),
          reproduce: source(c.reproduce),
        };
      }),
    ),
  };
}

export function parseTestingPlan(raw: string, tier: string): Step[] {
  if (!tiers.includes(tier)) throw Error("未知测试层级");
  const cfg = object(parse(raw));
  const steps = rows(object(object(cfg.tiers)[tier]).steps, "测试命令", 24).map(
    (name) => {
      const key = id(name);
      const entry = object(cfg.commands)[key];
      const spec = Array.isArray(entry) ? { cmd: entry } : object(entry);
      const argv = rows(spec.cmd, "命令参数", 80).map((arg) => {
        if (typeof arg !== "string" || arg.length > 4000 || arg.includes("\0"))
          throw Error("测试命令必须使用 argv 字符串数组");
        return arg;
      });
      const timeoutSeconds = spec.timeout_seconds ?? 1800;
      if (
        !argv[0]?.trim() ||
        !Number.isSafeInteger(timeoutSeconds) ||
        timeoutSeconds < 1
      )
        throw Error("测试命令或超时无效 · " + key);
      const cwd =
        spec.cwd == null || spec.cwd === "."
          ? undefined
          : projectPath(spec.cwd);
      return { id: key, argv, timeoutSeconds, ...(cwd ? { cwd } : {}) };
    },
  );
  if (!steps.length) throw Error("该层级没有测试命令");
  return unique(steps);
}

const notFound = (error: any) =>
  ["ENOENT", 2].includes(error?.code) ||
  error?.type === "FileNotFoundError" ||
  /ENOENT|FileNotFoundError/.test(String(error));

export class Testing {
  constructor(private endpoints: Endpoints) {}
  private project(ref: Ref) {
    const endpoint = this.endpoints.get(ref.endpoint);
    const api = pathApi(endpoint.config);
    if (!api.isAbsolute(ref.path)) throw Error("请选择绝对项目路径");
    return { endpoint, api, root: api.normalize(ref.path) };
  }
  ref(ref: Ref, file: string): Ref {
    const { api, root } = this.project(ref);
    return { endpoint: ref.endpoint, path: api.join(root, projectPath(file)) };
  }
  private async read(ref: Ref, file: string) {
    const { endpoint } = this.project(ref);
    const { path } = this.ref(ref, file);
    try {
      const entry = await endpoint.call<Entry>("stat", { path });
      if (entry.kind !== "file" || entry.size > 512 * 1024)
        throw Error("记录需为 512 KiB 以内的普通文件 · " + file);
      const encoded = await endpoint.call<string>("read", {
        path,
        offset: 0,
        length: entry.size,
      });
      const body = Buffer.from(encoded, "base64");
      if (body.length !== entry.size) throw Error("文件读取未完成 · " + file);
      return body.toString("utf8");
    } catch (error) {
      if (!notFound(error)) throw error;
    }
  }
  private async git(ref: Ref, args: string[]) {
    const { endpoint, root } = this.project(ref);
    if (!(await endpoint.call("which", { name: "git" }))) return undefined;
    const { id } = await endpoint.call<{ id: string }>("execStart", {
      argv: ["git", ...args],
      cwd: root,
    });
    let output = "",
      truncated = false;
    try {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const status = await endpoint.call<{
          code: number | null;
          output: string;
          truncated?: boolean;
        }>("execPoll", { id });
        output += status.output;
        truncated ||= !!status.truncated || output.length > 512 * 1024;
        if (truncated) throw Error("Git 输出过大，请缩小检查范围");
        if (status.code !== null) return status.code === 0 ? output : undefined;
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      throw Error("Git 查询超时");
    } catch (error) {
      await endpoint.call("execCancel", { id }).catch(() => {});
      throw error;
    }
  }
  private async revision(ref: Ref) {
    const commit = (await this.git(ref, ["rev-parse", "HEAD"]))?.trim();
    if (!commit) return {};
    const status = await this.git(ref, [
      "status",
      "--porcelain",
      "-z",
      "--untracked-files=normal",
    ]);
    return { commit, dirty: status === undefined ? undefined : !!status };
  }
  async inspect(ref: Ref, view: string, selection?: string, offset = 0) {
    const raw = await this.read(ref, verificationPath);
    const verification = raw === undefined ? undefined : parseVerification(raw);
    if (view === "audit") return this.audit(ref, offset);
    const version = await this.revision(ref);
    const base = {
      ref,
      version,
      record: this.ref(ref, verificationPath),
      configured: (await this.read(ref, configPath)) !== undefined,
    };
    if (!verification) return base;
    const { contracts, rounds, counterexamples, ...header } = verification;
    if (view === "contract") {
      const selected = contracts.find((row) => row.id === selection);
      if (!selected) throw Error("找不到契约 " + (selection ?? ""));
      return {
        ...base,
        contract: selected,
        rounds: rounds.filter((r) => r.contract === selection),
        counterexamples: counterexamples.filter(
          (r) => r.contract === selection,
        ),
      };
    }
    const start = pageOffset(offset);
    const latest = rounds.at(-1);
    return {
      ...base,
      ...header,
      contracts: contracts
        .slice(start, start + 20)
        .map(({ id, behavior, source, evidence }) => ({
          id,
          behavior,
          source,
          evidenceCount: evidence.length,
        })),
      latest,
      next: start + 20 < contracts.length ? start + 20 : undefined,
    };
  }
  private async audit(ref: Ref, offset: number) {
    const paths = [
      "test",
      "tests",
      "**/test/**",
      "**/tests/**",
      "**/__tests__/**",
      "**/*.spec.*",
      "**/*.test.*",
      "**/test_*.py",
      "**/*_test.go",
      "reports",
      "**/test-results/**",
      "**/playwright-report/**",
      "**/.stryker-tmp/**",
      "**/.testing-skill/reports/**",
      "**/coverage/**",
    ];
    const head = (
      await this.git(ref, ["merge-base", "HEAD", "origin/main"])
    )?.trim();
    const gitPaths = [
      "--",
      ...paths.map((pattern) =>
        pattern.includes("*") ? ":(glob)" + pattern : pattern,
      ),
    ];
    const [branch, working] = await Promise.all([
      head
        ? this.git(ref, [
            "diff",
            "--name-status",
            "--no-renames",
            "-z",
            head,
            "HEAD",
            ...gitPaths,
          ])
        : undefined,
      this.git(ref, [
        "status",
        "--porcelain",
        "-z",
        "--no-renames",
        "--untracked-files=all",
        ...gitPaths,
      ]),
    ]);
    const changes = new Map<
      string,
      { path: string; branch?: string; working?: string; generated: boolean }
    >();
    const put = (path: string, kind: "branch" | "working", status: string) => {
      const row = changes.get(path) ?? {
        path,
        generated:
          /(^|\/)(reports|coverage|test-results|playwright-report|\.stryker-tmp)(\/|$)/.test(
            path,
          ),
      };
      row[kind] = status;
      changes.set(path, row);
    };
    const committed = (branch ?? "").split("\0").filter(Boolean);
    for (let i = 0; i < committed.length - 1; i += 2)
      put(committed[i + 1], "branch", committed[i]);
    for (const row of (working ?? "").split("\0").filter(Boolean))
      put(row.slice(3), "working", row.slice(0, 2));
    const all = [...changes.values()].sort(
      (a, b) =>
        Number(b.generated) - Number(a.generated) ||
        a.path.localeCompare(b.path),
    );
    const start = pageOffset(offset);
    return {
      ref,
      baseline: head,
      available: working !== undefined,
      total: all.length,
      rows: all.slice(start, start + 40),
      next: start + 40 < all.length ? start + 40 : undefined,
    };
  }
  async plan(
    ref: Ref,
    tier: string,
    contract?: string,
    round?: string,
  ): Promise<Plan> {
    const raw = await this.read(ref, configPath);
    if (raw === undefined) throw Error("项目尚未配置 .testing-skill.toml");
    let record: string | undefined;
    if (contract || round) {
      if (!contract) throw Error("请先选轮次所属契约");
      record = await this.read(ref, verificationPath);
      if (!record) throw Error("项目尚无架构验证记录");
      const data = parseVerification(record);
      if (
        !data.contracts.some((c) => c.id === contract) ||
        (round &&
          !data.rounds.some((r) => r.id === round && r.contract === contract))
      )
        throw Error("验证契约或轮次已变更，请重新读取");
    }
    const version = await this.revision(ref);
    const steps = parseTestingPlan(raw, tier);
    const fingerprint = digest(
      JSON.stringify([ref, tier, contract, round, raw, record, version]),
    );
    return {
      ref,
      tier,
      contract,
      round,
      steps,
      fingerprint,
      configSha256: digest(raw),
      ...version,
    };
  }
  async run(ctx: JobContext) {
    const input = ctx.job.input as Plan;
    const plan = await this.plan(
      input.ref,
      input.tier,
      input.contract,
      input.round,
    );
    if (plan.fingerprint !== input.fingerprint)
      throw Error("预览后的配置、版本或验证记录已变更");
    const { endpoint, root, api } = this.project(plan.ref);
    const realRoot = await endpoint.call<string>("realpath", { path: root });
    const result = {
      plan,
      steps: [] as {
        id: string;
        exitCode: number | null;
        durationMs: number;
        status: string;
      }[],
    };
    ctx.job.result = result;
    for (const step of plan.steps) {
      ctx.check();
      ctx.log("运行 " + step.id + " · " + JSON.stringify(step.argv));
      const start = performance.now();
      const deadline = start + step.timeoutSeconds * 1000;
      const cwd = step.cwd
        ? await endpoint.call<string>("realpath", {
            path: api.resolve(root, step.cwd),
          })
        : realRoot;
      const relative = api.relative(realRoot, cwd);
      if (
        relative === ".." ||
        relative.startsWith(".." + api.sep) ||
        api.isAbsolute(relative)
      )
        throw Error("测试目录指向项目外 · " + step.id);
      const resolved = /[\\/]/.test(step.argv[0])
        ? api.resolve(cwd, step.argv[0])
        : await endpoint.call<string | null>("which", { name: step.argv[0] });
      ctx.check();
      const argv = resolved ? [resolved, ...step.argv.slice(1)] : step.argv;
      const { id, pid } = await endpoint.call<{ id: string; pid: number }>(
        "execStart",
        { argv, cwd },
      );
      ctx.job.checkpoint.process = { id, pid };
      let status = "interrupted",
        exitCode: number | null = null;
      try {
        await ctx.save();
        for (;;) {
          ctx.check();
          if (performance.now() >= deadline) {
            status = "timeout";
            break;
          }
          const reading = await endpoint.call<{
            code: number | null;
            output: string;
            truncated?: boolean;
          }>("execPoll", { id });
          if (reading.output) ctx.log(reading.output);
          if (reading.truncated) ctx.log("输出超出进程缓冲，已截断");
          exitCode = reading.code;
          ctx.check();
          const remaining = deadline - performance.now();
          if (remaining <= 0) {
            status = "timeout";
            break;
          }
          if (exitCode !== null) {
            status = exitCode === 0 ? "passed" : "failed";
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, Math.min(200, remaining)));
        }
      } finally {
        if (exitCode === null) {
          const last = await endpoint
            .call<{ code: number | null; output: string }>("execCancel", { id })
            .catch(() => undefined);
          if (last?.output) ctx.log(last.output);
          exitCode = last?.code ?? null;
        }
        result.steps.push({
          id: step.id,
          exitCode,
          status,
          durationMs: Math.round(performance.now() - start),
        });
        if (exitCode !== null) delete ctx.job.checkpoint.process;
      }
      if (status !== "passed")
        throw Error("测试步骤 " + step.id + " · " + status);
    }
    return result;
  }
}
function pageOffset(value: number) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
