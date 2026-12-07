import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { parseTestingPlan, parseVerification } from "../src/core/testing";
import { Core } from "../src/core/core";
import { Profiler } from "../src/core/log";

const config = (body: string) => `[commands.short]
cmd = [${JSON.stringify(process.execPath)}, "-e", ${JSON.stringify(body)}]
timeout_seconds = 10
[tiers.smoke]
steps = ["short"]`;

test("verification resolves independent evidence and rejects invalid references and command plans", async () => {
  const example = JSON.parse(
    await readFile(".wayfarer/verification.json", "utf8"),
  );
  assert.equal(
    parseVerification(JSON.stringify(example)).rounds[1].contract,
    "original-receipt",
  );
  example.contracts[0].measurement = {
    baseline: "model A, prompt X",
    candidate: "model B, prompt Y",
    changedConditions: ["Answer Prompt"],
    attribution: "模型与提示词共同变化，按可比条件重测",
    buckets: [
      {
        name: "更新",
        baselineRate: 0.8,
        candidateRate: 0.6,
        baselineCount: 20,
        candidateCount: 20,
      },
    ],
  };
  assert.equal(
    parseVerification(JSON.stringify(example)).contracts[0].measurement
      ?.buckets[0].candidateRate,
    0.6,
  );
  example.contracts[0].evidence[0].source.path = "../outside.md";
  assert.throws(
    () => parseVerification(JSON.stringify(example)),
    /项目内相对路径/,
  );
  assert.throws(() =>
    parseTestingPlan(
      config("0").replace('steps = ["short"]', 'steps = ["missing"]'),
      "smoke",
    ),
  );
  assert.deepEqual(parseTestingPlan(config("0"), "smoke")[0].argv, [
    process.execPath,
    "-e",
    "0",
  ]);
});

test("approved testing plan runs once and preserves the failed observation and file audit", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wayfarer-testing-"));
  const state = await mkdtemp(
    path.join(os.tmpdir(), "wayfarer-testing-state-"),
  );
  const core = new Core(
    state,
    path.resolve("helpers/endpoint.py"),
    new Profiler(() => {}),
  );
  const filename = path.join(root, ".testing-skill.toml");
  try {
    await core.init();
    const endpoint = core.endpoints
      .configs()
      .find(
        (e) => e.kind === (process.platform === "win32" ? "windows" : "local"),
      )!;
    const ref = { endpoint: endpoint.id, path: root };
    execFileSync("git", ["init", "-q", root], { stdio: "ignore" });
    await writeFile(path.join(root, "regression.test.js"), "// fixture");
    const audit = await core.dispatch("testingInspect", { ref, view: "audit" });
    assert.equal(
      audit.rows.find((r: any) => r.path === "regression.test.js").working,
      "??",
    );
    await writeFile(filename, config("console.log('first');"));
    const original = await core.dispatch("testingPlan", { ref, tier: "smoke" });
    const input = {
      ref,
      tier: "smoke",
      fingerprint: original.fingerprint,
      operationId: randomUUID(),
    };
    await assert.rejects(
      core.dispatch("testingRun", input, "agent"),
      /界面确认/,
    );
    await writeFile(
      filename,
      config("console.log('counterexample');process.exit(7)"),
    );
    await assert.rejects(core.dispatch("testingRun", input), /重新预览/);
    const plan = await core.dispatch("testingPlan", { ref, tier: "smoke" });
    const approved = {
      ...input,
      fingerprint: plan.fingerprint,
      operationId: randomUUID(),
    };
    const receipt = await core.dispatch("testingRun", approved);
    assert.equal((await core.dispatch("testingRun", approved)).id, receipt.id);
    const deadline = Date.now() + 12000;
    let status;
    do {
      status = await core.dispatch("job", {
        id: receipt.id,
        fields: ["summary", "result", "errors", "logs"],
      });
      if (status.state === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 75));
    } while (Date.now() < deadline);
    assert.equal(status.state, "failed");
    assert.equal(status.result.steps[0].exitCode, 7);
    assert.match(JSON.stringify(status.logs), /counterexample/);
  } finally {
    await core.dispose();
    await Promise.all([
      rm(root, { recursive: true, force: true }),
      rm(state, { recursive: true, force: true }),
    ]);
  }
});
