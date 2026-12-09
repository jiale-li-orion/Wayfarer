---
name: testing-skill
description: 在 Wayfarer 中评审架构可测性、追查软件故障、盘点已安装的测试工具、审查薄弱或重复测试、设计独立 Oracle 与审查 Agent 或模型评测。适用于需要决定验证什么、依据是什么、下一轮查哪里的工程任务。
---

# Testing Skill

测试以架构契约定义边界，以独立 Oracle 判定结果，以真实反例更新下一轮搜索。测试行为及副作用能否被观察，是设计的一部分。

## 先选当前问题

- **设计与变更影响**：Architecture Thinking 沿真实入口追到状态所有者、消费者及恢复分支；已有路径优先复用。读 [契约和故障模型](references/01-test-engineering-principles.md)。
- **故障复现和下一轮搜索**：从能区分两个解释的最小实验开始。读 [Oracle 和搜索](references/03-oracles-and-generative-testing.md)，涉及并发、数据库或真实进程时加读 [实现与隔离](references/02-test-design-and-implementation.md)。
- **测试审查、删减与合并**：先读 [测试文件治理](references/test-file-governance.md)。要证明判据能检出故障时加读 [审查门槛](references/06-review-gates.md)。
- **模型、Agent 或评测链**：读 [分层评估](references/04-llm-agent-evaluation.md)。涉及性能基线、波动或发布判断时再读 [性能和 CI](references/09-ci-performance-production.md)。
- **测试工具盘点、端点执行、查作业或保存证据**：读 [Wayfarer 接入](references/wayfarer.md)。只有缺少可用方法时查 [工具适配](references/10-tooling-integration.md)。

专项工作按边界读取：[容量与负载](references/13-capacity-load.md)、[可靠性恢复](references/14-reliability-recovery.md)、[性能 Profile](references/15-performance-engineering.md)、[并发与故障](references/16-concurrency-fault-injection.md)、[Workload 与报告](references/17-workload-benchmark.md)。

沿一个主路线推进，到了具体疑问再打开相关资料。需要同类案例、原始思想或可编辑模板时，使用 [案例](references/05-casebook.md)、[来源](references/08-source-map.md) 或 [模板](references/07-templates.md)。

## 接手项目

用 Wayfarer 的项目登记确定端点与根目录。用 `map_testingInspect` 取验证摘要，按契约 ID 下钻。先看用户要求、项目约定、已有路径与测试。涉及跨模块、状态归属、恢复或兼容性时调用已有 Architecture Thinking，只将本轮必要的契约、证据与疑问带回来。

## 决定查什么

1. **架构与可测性。** 每条关键契约说明输入、状态、输出、副作用及可观察出口。缺出口时先记录设计缺口。
2. **确定性与判据。** 对协议、权限、不变量、状态迁移和次数精确断言。开放语义按维度评估，并用人工 Gold 分桶校准 Judge。Mock 的证据对应编排，真实模型证据对应能力。
3. **故障驱动。** 先找后果重、证据薄的失败族。优先复现已知故障，再用参数化与可重复搜索探索邻近条件。结果回来后调整预算。
4. **独立证据。** 预期值来自契约、独立参考或审查过的标注。实际结果从状态、回执或副作用读回。检查生成器、实现和判据是否共用同一错误假设。
5. **测量有效性。** 核对数据、Prompt、模型、工具、环境和判据版本。对照固定其余条件，保留分桶变化以及结论的适用条件。
6. **反例回流。** 区分产品、规格、Oracle 和环境故障。保留最小反例、判据和通过对照。验证系统变化时回放已知失败，分别核对漏判和误判。

## 测试文件纪律

新增前读现有测试和项目约定。优先加强已有断言，或将同一行为的变化收进参数表。同一回归通过多层测试时，各层应有独立的责任和证据。每项长留测试应对应一个契约与能抓住的故障。临时复现、随机种子探索、变异产物、截图和报告留在任务目录。提交前用 Wayfarer 的测试文件审查核对新增、修改、删除与生成物。

## 何时收尾

说清本轮支持或推翻了哪个判断、证据在哪里、适用于哪个版本。设计评审可以凭源码和独立证据结束。搜索按剩余风险、下一次实验的检出收益和成本结束。记录未验证范围和下一步，测试总数只用来核对实际运行情况。
