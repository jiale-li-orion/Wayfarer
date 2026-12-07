# 测试工作模板

## A. Test Plan

```markdown
# Test Plan: <feature / module>

## Scope
- 被测模块：
- 上下游：
- 本轮不覆盖：

## Contract
| ID | 输入/前置条件 | 预期行为/后置状态 | 规格来源 | 假设 |

## Failure Model
| ID | 故障机制 | 影响 | 优先级 | 可观测证据 |

## Oracle
| Failure ID | Oracle 类型 | 判定规则 | 独立性风险 |

## Test Matrix
| Test ID | 场景 | 关键输入/调度 | 预期结果 | 对应 Bug |

## Environment
- 临时资源：
- Mock 边界：
- Fake Clock / Seed：
- 外部依赖：
- 清理策略：

## Execution
- 修改前基线：
- 目标测试命令：
- 集成测试命令：
- 全量测试命令：

## Adequacy
- 代表性 mutants：
- 历史 failures：
- 未覆盖风险：
```

## B. Failure Report

```markdown
# Failure: <short title>

- Failure ID:
- First observed at:
- Commit / version:
- Environment:
- Seed / trace:
- Expected contract:
- Actual behavior:
- Minimal reproducer:
- Reproduction rate:
- Failure classification:
- Root cause evidence:
- Fix:
- Regression test:
- Adjacent semantics checked:
- Remaining limitations:
```

## C. Test Review

```markdown
# Test Review

## Contract provenance
- 每项测试对应哪个契约？
- 契约来自哪里？

## Assertion audit
| Test | Assertion | 能抓到的 Bug | 是否足够强 |

## Mock boundary
- 哪些依赖被替换？
- 被测行为是否仍真实执行？
- 是否有真实 Integration Test？

## Isolation / determinism
- DB / file / env / clock / random / network：
- 是否依赖执行顺序？
- 是否使用任意 sleep？

## Adequacy
- 关键 failure modes：
- Mutants / fault injections：
- Surviving mutants：
- 历史故障 replay：

## Verdict
- Accept / Needs Revision / Reject
- 阻断问题：
- 必须补充的证据：
```

## D. Final Delivery

```markdown
## Test Delivery

**Scope**
...

**Contract and failure modes**
...

**Tests added / changed**
...

**Execution evidence**
| Command | Exit code | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|

**Adequacy**
...

**Known gaps**
...
```

## E. Failure-to-test conversion

线上或人工发现故障后：
1. 保存原始输入、trace、版本、环境和副作用；
2. 对敏感字段做脱敏，不破坏故障触发语义；
3. 归类 failure mechanism；
4. 在隔离环境重放；
5. 缩减输入和调用序列；
6. 选择独立 Oracle；
7. 固化成 deterministic regression；
8. 更新 failure taxonomy 和对应测试文档。
