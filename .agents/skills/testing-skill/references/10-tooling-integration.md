# Modern Automated Testing Tool Integration

## Tool selection matrix

| Concern | Python | TypeScript / JavaScript | Cross-stack / AI |
|---|---|---|---|
| Test runner | pytest | Vitest (or preserve Jest) | Playwright for browser E2E |
| Property-based | Hypothesis | fast-check | Schemathesis from API schema |
| Mutation | mutmut | StrykerJS + Vitest runner | Fault injection for runtime/system behavior |
| Static checks | Ruff, mypy/Pyright | ESLint, TypeScript compiler | Dependency/security scanners already in repo |
| Coverage | pytest-cov | Vitest V8 coverage | Diagnostic only |
| Async/concurrency | pytest-asyncio, deterministic Events/Barriers | Vitest + controlled promises/fake timers | Avoid sleep-based race tests |
| API | Schemathesis | Schemathesis CLI / app-level tests | OpenAPI / GraphQL |
| Browser | Playwright Python if Python-owned harness | Playwright Test | Critical journeys only |
| LLM / RAG | Promptfoo CLI, Inspect AI | Promptfoo CLI | Strict custom evaluators + calibrated judges |
| Performance | Locust if Python workload needs it | k6 | Workload model + SLO |

## Recommended default stack

### Python
- pytest: primary runner.
- pytest-cov: coverage diagnostics.
- pytest-asyncio: async tests.
- Hypothesis: PBT and shrinking.
- mutmut: mutation testing.
- Schemathesis: API schema-driven testing.
- Ruff: lint/format.
- mypy or Pyright: choose one according to project conventions.
- pytest-xdist: optional parallel execution, only after isolation is verified.
- pytest-timeout: guard potentially hanging tests.
- pytest-randomly: expose order dependence.
- Atheris: optional coverage-guided fuzzing for parsers/native boundaries.

### TypeScript / JavaScript
- Preserve the existing runner. For Vite projects, Vitest is the natural default.
- fast-check for PBT.
- StrykerJS for mutation testing. Its Vitest runner is available since Stryker v7.
- Playwright Test for browser E2E.
- TypeScript compiler and ESLint for static checks.
- k6 for load/performance testing.

### LLM / Agent
- Promptfoo: prompt/model/RAG regression and red-team workflows, with CLI and CI integration.
- Inspect AI: task-based evaluations with datasets, solvers, scorers, tool use, agent trajectories and limits.
- Keep strict business oracles in ordinary code. Do not make every assertion an LLM judge.
- Use custom evaluators for state, tool schema, evidence provenance, permissions and side effects.

## Tiering

| Tier | Trigger | Typical tools | Gate |
|---|---|---|---|
| Smoke | Local edit | Ruff/ESLint, unit tests | Hard deterministic failures |
| PR | Pull request | Unit, focused integration, typecheck, small coverage run | Hard contracts and high-risk regressions |
| Nightly | Scheduled | PBT, fuzzing, mutation sampling, wider API tests | Trend and failure triage |
| Pre-release | Release candidate | Full regression, browser E2E, LLM eval, performance | Risk/SLO-specific approval |
| Production feedback | Live system | Trace capture, shadow, canary, monitoring | Convert incidents into regression assets |

## Important integration rules

1. Respect the repository's existing package manager and lockfile.
2. Prefer local, lockfile-pinned tool versions; do not use `@latest` in CI.
3. Do not migrate Jest to Vitest or Poetry to uv as part of a test-writing task.
4. Run mutation testing on a focused module first; full-suite mutation is expensive.
5. Do not enable xdist until tests are independent and safe under concurrent execution.
6. Keep browser E2E separate from unit tests; configure deterministic server startup and teardown.
7. Promptfoo and Inspect may call external models and incur cost. Keep PR smoke datasets small and secrets out of files.
8. k6 load tests must target a controlled environment and have an explicit workload model.
9. Coverage and mutation thresholds must be based on a measured baseline and risk, not copied as universal constants.
10. The Testing Skill orchestrator runs only commands explicitly reviewed in `.testing-skill.toml`.

## Official documentation

- pytest: https://docs.pytest.org/en/stable/
- Hypothesis: https://hypothesis.readthedocs.io/en/latest/
- mutmut: https://mutmut.readthedocs.io/en/latest/
- Schemathesis: https://schemathesis.readthedocs.io/en/stable/
- Ruff: https://docs.astral.sh/ruff/
- Vitest: https://vitest.dev/guide/
- fast-check: https://fast-check.dev/docs/
- StrykerJS: https://stryker-mutator.io/docs/
- Playwright: https://playwright.dev/docs/intro
- Promptfoo: https://www.promptfoo.dev/docs/
- Inspect AI: https://inspect.aisi.org.uk/
- k6: https://grafana.com/docs/k6/latest/
