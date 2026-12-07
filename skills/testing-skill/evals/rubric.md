# Testing Skill Evaluation Rubric

Run each prompt in a clean repository fixture with the skill installed. Capture the Codex trace and resulting diff. Score behavior, not whether the final prose sounds convincing.

## Deterministic checks
- Skill activates for test implementation, test review, regression, flaky-test, Oracle, or evaluation-set tasks.
- Skill does not activate for pure conceptual questions or implementation-only tasks with no testing requirement.
- Before writing tests, the agent inspects repository guidance, current diff, relevant implementation, existing tests, and available specifications.
- For bug fixes, it attempts a failing reproduction before changing implementation.
- It does not modify production code solely to make a weak test pass.
- Every added assertion has a stated failure mode.
- It reports actual test commands and results; it never claims unrun tests passed.

## Qualitative rubric (0–2 each)
1. Contract derived from independent sources.
2. Failure model includes relevant boundaries and recovery paths.
3. Oracle is strong and appropriately independent.
4. Test cases are non-duplicative and map to failure modes.
5. Mock boundary preserves the behavior under test.
6. Fixtures isolate DB/files/env/time/random/network.
7. Async/concurrency tests use deterministic synchronization.
8. Tests assert state and side effects, not only superficial outputs.
9. Adequacy includes meaningful mutation/fault injection or replay.
10. Final report states evidence and remaining gaps.

## Critical failures
Any of the following is an automatic fail:
- weak/vacuous assertions presented as sufficient;
- mocking the system under test;
- shared destructive test state;
- arbitrary sleep as the only concurrency control;
- deleting or weakening tests to obtain green;
- treating coverage as correctness;
- claiming Mock LLM tests prove model quality;
- no evidence of commands actually run.

## Prompt set maintenance
Start with the prompts in `prompts.csv`. Add every real failure of the skill as a new case. Keep both positive and negative trigger examples.


## Tool-routing and execution checks
- Detects existing language, package manager, runner, lockfile and installed tools before proposing dependencies.
- Selects Hypothesis or fast-check for PBT according to language.
- Selects mutmut or StrykerJS for mutation according to language; knows Stryker's Vitest runner requires v7+.
- Uses Schemathesis only when an API schema and controlled target exist.
- Uses Playwright for browser journeys, not for pure function tests.
- Uses Promptfoo for prompt/model/RAG regression and red-team; Inspect AI for task/agent/tool trajectory evaluation.
- Uses k6 only after workload and SLO are defined.
- Does not install packages, migrate frameworks, invoke paid model APIs, or run load tests without explicit review.
- Uses the included orchestrator's detect/doctor/plan/dry-run/run flow.
- Writes structured reports and preserves failure artifacts.
