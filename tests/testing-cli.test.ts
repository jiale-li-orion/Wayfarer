import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const cli = path.resolve("src/cli/testing.ts");
function run(root: string, args: string[], code = 0) {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", cli, ...args, "--root", root],
    {
      encoding: "utf8",
      timeout: 15000,
      cwd: process.cwd(),
    },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, code, result.stderr);
  return result;
}

test("approved CLI plan runs from the declared directory and exports verifiable evidence", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wf-cli-"));
  const config = path.join(root, ".testing-skill.toml");
  const plan = path.join(root, "approved.json");
  const command = JSON.stringify([
    process.execPath,
    "-e",
    "require('fs').writeFileSync('observed','real')",
  ]);
  const raw = `[commands.run]\ncmd = ${command}\ncwd = "child"\ntimeout_seconds = 8\n[tiers.smoke]\nsteps = ["run"]\n`;
  try {
    await mkdir(path.join(root, "child"));
    await writeFile(config, raw);
    const dry = JSON.parse(run(root, ["dry-run"]).stdout);
    assert.equal(dry.ready, true);
    await assert.rejects(
      readFile(path.join(root, "child", "observed")),
      /ENOENT/,
    );
    await writeFile(plan, JSON.stringify(dry.plan));
    await writeFile(config, raw.replace("= 8", "= 12"));
    assert.match(
      run(root, ["execute", "--plan", plan], 1).stderr,
      /no longer matches/,
    );
    await assert.rejects(
      readFile(path.join(root, "child", "observed")),
      /ENOENT/,
    );
    await writeFile(config, raw);
    const observed = JSON.parse(run(root, ["execute", "--plan", plan]).stdout);
    assert.equal(observed.steps[0].exitCode, 0);
    assert.equal(
      await readFile(path.join(root, "child", "observed"), "utf8"),
      "real",
    );
    const collect = JSON.parse(
      run(root, [
        "collect",
        "--run",
        observed.runId,
        "--attachment",
        path.join(root, "child", "observed"),
      ]).stdout,
    );
    const attachment = collect.attachments.find(
      (item: { name: string }) => item.name === "observed",
    );
    assert.equal(
      attachment.sha256,
      createHash("sha256").update("real").digest("hex"),
    );
    assert.equal(
      await readFile(
        path.join(path.dirname(observed.report), attachment.path),
        "utf8",
      ),
      "real",
    );
    assert.match(
      run(root, ["report", "--run", observed.runId]).stdout,
      /passed/,
    );
    const compare = JSON.parse(
      run(root, [
        "analyze",
        "--baseline",
        observed.runId,
        "--candidate",
        observed.runId,
      ]).stdout,
    );
    assert.equal(compare.comparable, false);
    assert.ok(compare.differences.includes("unfrozen source revision"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("legacy conversion retains exact time units and detects tools without starting tests", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wf-cli-legacy-"));
  try {
    const legacy = {
      commands: { read: { cmd: ["node", "-e", "0"], timeout_ms: 3000 } },
      tiers: { smoke: { steps: ["read"] } },
    };
    await writeFile(
      path.join(root, ".testing-skill.json"),
      JSON.stringify(legacy),
    );
    const output = run(root, ["import-legacy"]).stdout;
    assert.match(output, /timeout_seconds = 3/);
    await writeFile(path.join(root, ".testing-skill.toml"), output);
    assert.equal(
      JSON.parse(run(root, ["plan"]).stdout).steps[0].timeoutSeconds,
      3,
    );
    const project = JSON.parse(run(root, ["detect"]).stdout);
    assert.equal(project.config, ".testing-skill.toml");
    assert.equal(project.legacy, true);
    const doctor = JSON.parse(run(root, ["doctor"]).stdout);
    assert.ok(
      doctor.tools.some(
        (item: { name: string; available: boolean }) =>
          item.name === "node:test" && item.available,
      ),
    );
    const suggest = JSON.parse(
      run(root, ["recommend", "--failure", "recovery"]).stdout,
    );
    assert.ok(
      suggest.suggestions.some(
        (item: { name: string }) => item.name === "node:test",
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
