# Executable Testing Toolchain

This directory turns the Testing Skill into a runnable, inspectable toolchain.

## Commands

Run from the target repository root:

```bash
python .testing-skill/tooling/scripts/testing.py detect
python .testing-skill/tooling/scripts/testing.py doctor
python .testing-skill/tooling/scripts/testing.py install-plan --profile python
python .testing-skill/tooling/scripts/testing.py plan --tier pr
python .testing-skill/tooling/scripts/testing.py run --tier smoke --dry-run
python .testing-skill/tooling/scripts/testing.py run --tier smoke
```

- `detect`: detects languages, package managers, API schemas, browser configs and LLM evaluation assets.
- `doctor`: reports which catalog tools are already installed.
- `install-plan`: prints package-manager-specific install commands. It never installs anything.
- `plan`: prints the reviewed command manifest without executing it.
- `run`: executes only commands explicitly configured in `.testing-skill.toml`, using argv arrays and no shell.

## Install into a project

From the downloaded skill package:

```bash
python tooling/install.py --root /path/to/repo
```

This copies the portable tooling to `/path/to/repo/.testing-skill/tooling`. It does not alter dependencies or execute tests.

Then copy `tooling/templates/testing-skill.toml.example` to the repository root as `.testing-skill.toml`, edit every command for the actual repo, and run `plan`.

## Safety defaults

- No automatic dependency installation.
- No guessed `npm test`, `pytest`, or shell commands.
- No arbitrary shell interpolation.
- No automatic mutation, red-team, load, or paid LLM evaluation in PR tier.
- No default coverage or mutation thresholds.
- No automatic test retries to conceal flaky behavior.
- Test reports are written under `.testing-skill/reports/`; add this directory to `.gitignore` if appropriate.

## Recommended adoption order

1. Detect existing stack and preserve current test runner.
2. Add fast static checks and unit tests.
3. Add Hypothesis / fast-check where a real property exists.
4. Add API contract generation with Schemathesis where OpenAPI/GraphQL exists.
5. Add mutation testing to a focused module.
6. Add Playwright for critical user journeys.
7. Add Promptfoo / Inspect for LLM and agent behavior.
8. Add k6 only with a workload model and SLO.

Do not install every tool simply because it appears in the catalog.
