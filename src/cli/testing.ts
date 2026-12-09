import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Endpoints } from "../adapters/registry";
import { Core } from "../core/core";
import { Profiler } from "../core/log";
import { Testing } from "../core/testing";
import catalog from "../../.agents/skills/testing-skill/tooling/tool-catalog.json";

const verbs = [
  "detect",
  "doctor",
  "recommend",
  "plan",
  "dry-run",
  "execute",
  "collect",
  "analyze",
  "report",
];
const terminal = new Set(["completed", "failed", "cancelled", "paused"]);
const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

async function exists(p: string) {
  return fs.stat(p).then(
    () => true,
    (e) => {
      if (e.code === "ENOENT" || e.code === "ENOTDIR") return false;
      throw e;
    },
  );
}
async function json(file: string) {
  return JSON.parse(await fs.readFile(file, "utf8"));
}
async function atomicJson(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID();
  try {
    await fs.writeFile(temp, JSON.stringify(data, null, 2) + "\n", {
      mode: 0o600,
    });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}
export async function detect(root: string) {
  const files = await fs.readdir(root);
  const present = (patterns: RegExp) =>
    files.filter((f) => patterns.test(f)).sort();
  const locks = present(
    /^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|uv\.lock|poetry\.lock|Pipfile\.lock)$/,
  );
  const pkg = files.includes("package.json")
    ? await json(path.join(root, "package.json"))
    : undefined;
  const stack = {
    node: !!pkg,
    python:
      present(
        /^(pyproject\.toml|setup\.py|uv\.lock|requirements.*\.txt|Pipfile)$/,
      ).length > 0,
    java:
      files.includes("pom.xml") ||
      present(/^(build\.gradle(\.kts)?|gradlew)$/).length > 0,
    go: files.includes("go.mod"),
    rust: files.includes("Cargo.toml"),
  };
  const pm = locks.find((f) => /^(pnpm|yarn|bun|package-lock)/.test(f));
  const packageManager =
    pkg?.packageManager?.split("@")[0] ??
    (pm?.startsWith("package-lock")
      ? "npm"
      : (pm?.split(/[-.]/)[0] ?? (pkg ? "npm" : undefined)));
  return {
    root,
    stack,
    locks,
    packageManager,
    scripts: Object.keys(pkg?.scripts ?? {}).sort(),
    api: present(/^(openapi|swagger)([._-].*)?\.(ya?ml|json)$/i),
    browser: present(/^playwright\.config\./),
    evaluation: present(/^(promptfooconfig|inspect|evals)(\.|$)/i),
    config: files.includes(".testing-skill.toml")
      ? ".testing-skill.toml"
      : null,
    legacy: files.includes(".testing-skill.json"),
  };
}

type Tool = {
  name: string;
  kind: string;
  binary?: string;
  module?: string;
  package?: string;
  role: string;
  when?: string;
};
const builtin: Tool[] = [
  {
    name: "node:test",
    kind: "node_builtin",
    role: "Node unit and integration",
  },
  { name: "Node CPU/Heap", kind: "node_builtin", role: "Runtime profiling" },
  {
    name: "cProfile",
    kind: "python_module",
    module: "cProfile",
    role: "Python call profiling",
  },
  {
    name: "py-spy",
    kind: "command",
    binary: "py-spy",
    role: "Python sampling",
  },
  {
    name: "perf",
    kind: "command",
    binary: "perf",
    role: "Linux system counters",
  },
  {
    name: "strace",
    kind: "command",
    binary: "strace",
    role: "Linux syscall timing",
  },
  {
    name: "WPR",
    kind: "command",
    binary: "wpr",
    role: "Windows system tracing",
  },
];
async function doctor(
  root: string,
  testing: Testing,
  ref: { endpoint: string; path: string },
  which: (name: string) => Promise<string | null>,
) {
  const python =
    (
      await Promise.all(
        [".venv/bin/python", ".venv/Scripts/python.exe"].map(async (p) => {
          const f = path.join(root, p);
          return (await exists(f)) ? f : undefined;
        }),
      )
    ).find(Boolean) ??
    (await which(process.platform === "win32" ? "python" : "python3"));
  const tools: Tool[] = [...Object.values(catalog).flat(), ...builtin];
  const modules = tools.filter((t) => t.module);
  let pythonDetails:
    { version: string; modules: Record<string, string | null> } | undefined;
  if (python) {
    const probe =
      "import sys,json,importlib.util,importlib.metadata as m\n" +
      "r={}\nfor package,module in json.loads(sys.argv[1]):\n" +
      " if importlib.util.find_spec(module):\n" +
      "  try:r[module]=m.version(package)\n" +
      "  except m.PackageNotFoundError:r[module]='available'\n" +
      "print(json.dumps(dict(version=sys.version.split()[0],modules=r)))";
    try {
      pythonDetails = JSON.parse(
        execFileSync(
          python,
          [
            "-I",
            "-c",
            probe,
            JSON.stringify(
              modules.map((t) => [t.package ?? t.module, t.module]),
            ),
          ],
          {
            cwd: root,
            timeout: 5000,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          },
        ),
      );
    } catch {
      /* A broken or unavailable interpreter must not appear as installed. */
    }
  }
  const inventory = await Promise.all(
    tools.map(async (t) => {
      let where: string | null = null,
        version: string | undefined;
      if (t.kind === "node_builtin") {
        where = process.execPath;
        version = process.version;
      } else if (t.module) {
        const found = pythonDetails?.modules[t.module];
        if (found) {
          where = python;
          version = found;
        }
      } else if (
        t.kind === "node_package" &&
        t.package &&
        /^[a-z0-9@/._-]+$/i.test(t.package)
      ) {
        const manifest = path.join(
          path.dirname(testing.ref(ref, "package.json").path),
          "node_modules",
          t.package,
          "package.json",
        );
        if (await exists(manifest)) {
          const pkg = await json(manifest);
          where = manifest;
          version = pkg.version;
        }
      }
      if (!where && t.binary) where = await which(t.binary);
      return {
        name: t.name,
        role: t.role,
        when: t.when,
        available: !!where,
        where,
        version,
      };
    }),
  );
  return {
    node: process.version,
    python: pythonDetails
      ? { path: python, version: pythonDetails.version }
      : null,
    tools: inventory,
  };
}
function markdown(record: any) {
  const plan = record.plan;
  return [
    "# Testing Skill · " + record.state,
    "",
    "Run " + record.runId,
    "Commit " +
      (plan.commit ?? "unknown") +
      (plan.dirty ? " · dirty worktree" : ""),
    "Endpoint " + plan.ref.endpoint + " · " + plan.ref.path,
    "Plan " + plan.fingerprint,
    "Runtime " + record.runtime.platform + " · " + record.runtime.node,
    "",
    ...plan.steps.map((s: any) => {
      const actual = record.steps.find((r: any) => r.id === s.id);
      return (
        "- " +
        s.id +
        " · " +
        JSON.stringify(s.argv) +
        " · " +
        (actual?.status ?? "not-run") +
        " · " +
        (actual?.durationMs ?? "—") +
        " ms · exit " +
        (actual?.exitCode ?? "—")
      );
    }),
    ...(record.error ? ["", String(record.error)] : []),
    "",
    ...record.attachments.map((a: any) => "- " + a.name + " · " + a.sha256),
    "",
  ].join("\n");
}
function reportPath(dir: string, id: string) {
  if (!/^op-[0-9a-f]{64}$/.test(id)) throw Error("Invalid run ID");
  return path.join(dir, "runs", id, "report.json");
}
function compare(before: any, after: any) {
  const diff: string[] = [];
  for (const [key, left, right] of [
    ["command plan", before.plan.steps, after.plan.steps],
    ["target", before.plan.ref, after.plan.ref],
    ["environment", before.runtime, after.runtime],
    ["test configuration", before.plan.configSha256, after.plan.configSha256],
  ] as const)
    if (JSON.stringify(left) !== JSON.stringify(right)) diff.push(key);
  if (
    before.plan.dirty ||
    after.plan.dirty ||
    !before.plan.commit ||
    !after.plan.commit
  )
    diff.push("unfrozen source revision");
  if (before.state !== "completed" || after.state !== "completed")
    diff.push("incomplete or failing steps");
  return {
    baseline: before.runId,
    candidate: after.runId,
    comparable: !diff.length,
    differences: diff,
    steps: before.steps.map((s: any) => {
      const candidate = after.steps.find((r: any) => r.id === s.id);
      return {
        id: s.id,
        baselineMs: s.durationMs,
        candidateMs: candidate?.durationMs,
        ...(!diff.length && candidate
          ? { deltaMs: candidate.durationMs - s.durationMs }
          : {}),
      };
    }),
  };
}

async function main() {
  const { positionals, values: v } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: "string", default: "." },
      tier: { type: "string", default: "smoke" },
      contract: { type: "string" },
      round: { type: "string" },
      plan: { type: "string" },
      run: { type: "string" },
      baseline: { type: "string" },
      candidate: { type: "string" },
      attachment: { type: "string", multiple: true },
      failure: { type: "string" },
      json: { type: "boolean" },
    },
  });
  if (positionals.length > 1) throw Error("One testing command is required");
  const [command] = positionals;
  const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  if (!command || command === "help") {
    print({ commands: verbs });
    return;
  }
  if (!verbs.includes(command) && command !== "import-legacy")
    throw Error("Unknown command: " + command);
  const root = await fs.realpath(path.resolve(v.root));
  const dir = path.join(root, ".testing-skill", "reports");
  if (command === "analyze") {
    print(
      compare(
        await json(reportPath(dir, v.baseline ?? "")),
        await json(reportPath(dir, v.candidate ?? "")),
      ),
    );
    return;
  }
  if (command === "report" || command === "collect") {
    const file = reportPath(dir, v.run ?? ""),
      record = await json(file);
    if (command === "report") {
      if (v.json) print(record);
      else process.stdout.write(markdown(record));
      return;
    }
    for (const input of v.attachment ?? []) {
      const f = await fs.realpath(input);
      const info = await fs.stat(f);
      if (!info.isFile()) throw Error("Attachment must be a file");
      const copy = path.join(path.dirname(file), ".attachment-" + randomUUID());
      try {
        await fs.copyFile(f, copy);
        const hash = createHash("sha256");
        const handle = await fs.open(copy, "r");
        try {
          for await (const chunk of handle.createReadStream({
            autoClose: false,
          }))
            hash.update(chunk);
        } finally {
          await handle.close();
        }
        const name = path.basename(f),
          hashValue = hash.digest("hex");
        const nameOnDisk = hashValue + "-" + name;
        const bytes = (await fs.stat(copy)).size;
        if (
          !record.attachments.some(
            (a: any) => a.sha256 === hashValue && a.name === name,
          )
        ) {
          await fs.rename(copy, path.join(path.dirname(file), nameOnDisk));
          record.attachments.push({
            name,
            path: nameOnDisk,
            sha256: hashValue,
            bytes,
          });
        }
      } finally {
        await fs.rm(copy, { force: true });
      }
    }
    await atomicJson(file, record);
    print(record);
    return;
  }
  if (command === "detect") {
    print(await detect(root));
    return;
  }
  if (command === "import-legacy") {
    const from = await json(path.join(root, ".testing-skill.json"));
    const lines: string[] = [];
    for (const [id, entry] of Object.entries(from.commands ?? {})) {
      if (!/^[a-zA-Z0-9_-]+$/.test(id))
        throw Error("Unsupported command ID: " + id);
      const spec = Array.isArray(entry)
        ? { cmd: entry }
        : (entry as { cmd: unknown; cwd?: string; timeout_ms?: number });
      if (
        !Array.isArray(spec.cmd) ||
        !spec.cmd.length ||
        !spec.cmd.every((arg) => typeof arg === "string")
      )
        throw Error("Invalid argv: " + id);
      const timeoutMs = spec.timeout_ms ?? 1800000;
      if (
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs < 1000 ||
        timeoutMs % 1000
      )
        throw Error(
          "TOML seconds cannot exactly represent timeout_ms for " + id,
        );
      lines.push(
        "[commands." + id + "]",
        "cmd = " + JSON.stringify(spec.cmd),
        "timeout_seconds = " + timeoutMs / 1000,
      );
      if (spec.cwd) lines.push("cwd = " + JSON.stringify(spec.cwd));
      lines.push("");
    }
    for (const [tier, entry] of Object.entries(from.tiers ?? {})) {
      if (!["smoke", "pr", "extended"].includes(tier))
        throw Error("Unsupported tier: " + tier);
      const ids = (entry as { steps: string[] }).steps;
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.some((id) => !Object.hasOwn(from.commands, id))
      )
        throw Error("Unknown tier step: " + tier);
      lines.push("[tiers." + tier + "]", "steps = " + JSON.stringify(ids), "");
    }
    process.stdout.write(lines.join("\n"));
    return;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const direct = path.resolve(here, "../../helpers/endpoint.py");
  const helper = (await exists(direct))
    ? direct
    : path.resolve(here, "../../../helpers/endpoint.py");
  const windows = process.platform === "win32";
  const endpointConfig = {
    id: windows ? "windows-" + path.parse(root).root[0].toLowerCase() : "local",
    kind: windows ? ("windows" as const) : ("local" as const),
    name: os.hostname(),
    root: path.parse(root).root,
  };
  const ref = { endpoint: endpointConfig.id, path: root };
  const endpoints = new Endpoints(helper, () => {});
  const endpoint = endpoints.add(endpointConfig);
  const testing = new Testing(endpoints);
  const which = (name: string) =>
    endpoint.call<string | null>("which", { name });
  let plan;
  try {
    if (command === "doctor" || command === "recommend") {
      const devices = await doctor(root, testing, ref, which);
      if (command === "doctor") print(devices);
      else {
        const project = await detect(root),
          failure = v.failure ?? "integration";
        const relevant: Record<string, string[]> = {
          integration: ["node:test", "pytest", "Vitest"],
          property: ["Hypothesis", "fast-check"],
          mutation: ["mutmut", "StrykerJS"],
          api: ["Schemathesis"],
          browser: ["Playwright Test", "Playwright Python"],
          "model-quality": ["Promptfoo", "Inspect AI"],
          capacity: ["k6"],
          performance: [
            "Node CPU/Heap",
            "cProfile",
            "py-spy",
            "perf",
            "strace",
            "WPR",
          ],
          recovery: ["node:test", "pytest", "fast-check", "Hypothesis"],
        };
        if (!relevant[failure])
          throw Error("Unknown failure family: " + failure);
        const normalized = (s: string) =>
          s.toLowerCase().replace(/[^a-z0-9]/g, "");
        let suggestions = devices.tools.filter((t) =>
          relevant[failure].some((name) =>
            normalized(t.name).includes(normalized(name)),
          ),
        );
        if (project.stack.node && !project.stack.python)
          suggestions = suggestions.filter(
            (t) =>
              ![
                "pytest",
                "Hypothesis",
                "mutmut",
                "cProfile",
                "py-spy",
              ].includes(t.name),
          );
        if (project.stack.python && !project.stack.node)
          suggestions = suggestions.filter(
            (t) =>
              ![
                "node:test",
                "Vitest",
                "fast-check",
                "StrykerJS",
                "Node CPU/Heap",
              ].includes(t.name),
          );
        print({
          failure,
          project,
          suggestions: suggestions.sort(
            (a, b) => Number(b.available) - Number(a.available),
          ),
          constraints:
            failure === "api" && !project.api.length
              ? ["No OpenAPI schema detected"]
              : [],
        });
      }
      return;
    }
    const supplied = v.plan ? await json(v.plan) : undefined;
    if (command === "execute" && !supplied)
      throw Error("execute requires --plan from a reviewed plan");
    plan = await testing.plan(
      ref,
      supplied?.tier ?? v.tier,
      supplied?.contract ?? v.contract,
      supplied?.round ?? v.round,
    );
    if (supplied && supplied.fingerprint !== plan.fingerprint)
      throw Error("The requested plan no longer matches the current project");
    if (command === "plan") {
      print(plan);
      return;
    }
    if (command === "dry-run" || command === "execute") {
      const tools = await Promise.all(
        plan.steps.map(async (s) => {
          const cmd = s.argv[0];
          const resolved = /[\\/]/.test(cmd)
            ? (await exists(path.resolve(ref.path, s.cwd ?? ".", cmd)))
              ? path.resolve(ref.path, s.cwd ?? ".", cmd)
              : null
            : await which(cmd);
          return { id: s.id, path: resolved };
        }),
      );
      const ready = tools.every((t) => !!t.path);
      if (command === "dry-run") {
        print({ plan, ready, tools });
        if (!ready) process.exitCode = 1;
        return;
      }
      if (!ready)
        throw Error(
          "Missing planned tools: " +
            tools
              .filter((t) => !t.path)
              .map((t) => t.id)
              .join(", "),
        );
    }
  } finally {
    await endpoints.dispose();
  }
  if (!plan) throw Error("No validated plan");
  const core = new Core(path.join(dir, "jobs"), helper, new Profiler(() => {}));
  let jobId: string | undefined,
    interrupted = false;
  const cancel = () => {
    interrupted = true;
    if (jobId)
      void core
        .dispatch("jobControl", { id: jobId, action: "cancel" })
        .catch(() => {});
  };
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    await core.init([endpointConfig]);
    const job = await core.dispatch("testingRun", {
      ref,
      tier: plan.tier,
      contract: plan.contract,
      round: plan.round,
      fingerprint: plan.fingerprint,
      operationId: randomUUID(),
    });
    jobId = job.id;
    if (interrupted)
      await core.dispatch("jobControl", { id: jobId, action: "cancel" });
    let status = job;
    while (!terminal.has(status.state)) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      status = await core.dispatch("job", { id: jobId, fields: ["summary"] });
    }
    const detail = await core.jobs.details(job.id, 0, 1000);
    const file = reportPath(dir, job.id);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const logs = Buffer.from(detail.logs.join("\n") + "\n");
    await fs.writeFile(path.join(path.dirname(file), "steps.log"), logs, {
      mode: 0o600,
    });
    const record = {
      version: 1,
      runId: job.id,
      operationId: job.operationId,
      state: detail.state,
      error: detail.error,
      plan,
      runtime: {
        node: process.version,
        platform: process.platform,
        architecture: process.arch,
        host: os.hostname(),
      },
      start: detail.created,
      end: detail.updated,
      steps: detail.result?.steps ?? [],
      attachments: [
        {
          name: "steps.log",
          path: "steps.log",
          sha256: sha(logs),
          bytes: logs.length,
        },
      ],
    };
    await atomicJson(file, record);
    print({ ...record, receipt: job.id, report: file });
    if (detail.state !== "completed") process.exitCode = interrupted ? 130 : 1;
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    await core.dispose();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
