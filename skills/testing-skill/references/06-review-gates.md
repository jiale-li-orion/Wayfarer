# 测试质量门禁与审查评分

## Gate 0 — Baseline
- 仓库约定和现有测试已读取；
- 修改前测试结果已记录；
- 当前工作区改动已识别；
- 原有失败与本轮新增失败已区分。

不通过：不能把已有失败归因于本次改动。

## Gate 1 — Contract
- 每个测试目标有明确行为契约；
- 规格来源可追溯；
- 假设被显式标记；
- 关键状态、副作用和失败语义已定义。

不通过：停止批量生成用例，先补规格。

## Gate 2 — Failure Model
- 每条高风险契约至少对应一个合理 failure mode；
- 包含负例、边界、异常、状态和恢复；
- 并发、重试、幂等和持久化按需覆盖；
- 测试集合没有大量语义重复。

不通过：测试计划不完整。

## Gate 3 — Oracle
- 每条 assertion 都有可解释的故障映射；
- Oracle 尽量独立于被测实现；
- LLM Judge 有校准集和偏差检查；
- Exact / relational / statistical 判定没有混用。

不通过：测试结果不能作为正确性证据。

## Gate 4 — Implementation
- Mock 只替换合理边界；
- 真实关键逻辑和生产 wiring 被执行；
- Fixture 资源隔离；
- 异步测试不依赖任意 sleep；
- 测试可独立运行且不依赖顺序。

不通过：测试可能在假环境中通过。

## Gate 5 — Execution
- RED / GREEN（适用于 Bug Fix）已验证；
- 目标测试、集成测试和必要全量测试已执行；
- 命令、退出码、数量和日志可追溯；
- Flaky 已分类而非简单重跑掩盖。

不通过：不得宣称验证完成。

## Gate 6 — Adequacy
- 关键行为有足够强的断言；
- 有代表性 mutant / fault injection 或历史故障回放；
- surviving mutants 已审查；
- coverage 没有被误当成正确性证明。

不通过：报告必须标注测试充分性缺口。

## 评分卡

每项 0–2 分：
- 0：缺失或明显错误；
- 1：部分满足，有明确缺口；
- 2：有可审查证据证明满足。

| 维度 | 评分问题 |
|---|---|
| Specification | 测试是否来自明确契约？ |
| Fault relevance | 是否针对真实、合理的故障？ |
| Oracle strength | 是否能区分正确与错误行为？ |
| Oracle independence | 是否避免实现与 verifier 共错？ |
| Assertion quality | 每条断言能否映射到具体 Bug？ |
| SUT realism | 是否保留关键被测逻辑和真实 wiring？ |
| Isolation | DB、文件、环境、时间和并发是否隔离？ |
| Reproducibility | 失败是否可重放和定位？ |
| Adequacy | 是否检查过 mutation / fault sensitivity？ |
| Maintainability | 是否去重、命名清楚、维护成本合理？ |

总分不是替代判断的机械门槛。以下任一项为 0，都属于阻断问题：
- Specification；
- Oracle strength；
- Assertion quality；
- Oracle independence；
- Isolation；
- Reproducibility。

## 直接拒绝的测试

- 只断言 `not None`、HTTP 200 或列表非空，却宣称业务正确；
- Mock 掉被测逻辑或关键协作者；
- 测试使用共享真实数据库并在结束时删除它；
- 通过任意 sleep 猜测并发时序；
- 只测 Happy Path；
- 通过吞异常、跳过、放宽断言或更新 Golden 让测试变绿；
- Bug Fix 没有复现测试，也没有解释为什么无法复现；
- 只报告 Coverage，没有 fault sensitivity；
- 把 Mock LLM 的编排测试描述成真实模型能力评测；
- 只看 Agent 最终答案，不检查工具、副作用和状态轨迹。
