# 来源材料与知识映射

本 Skill 是对既有测试材料和真实工程经验的提炼，不是把原文堆进上下文。以下索引说明各类经验被沉淀到哪里。

| 原始材料 / 经历 | 被保留的核心知识 | Skill 位置 |
|---|---|---|
| `字节抖音大模型测开-一面pre.md` | 架构与测试策略同构；SuperSenseDoctor 分层契约；确定性规则与 LLM 分诊的不同 Oracle；DB 隔离、Mock 双轨、criterion 计数、可追溯性 | `SKILL.md`、`01`、`02`、`04`、`05`、`06` |
| `字节抖音大模型测开-面经整理.md` | 黑盒测试设计、传统测开基础、压力测试、Bug 定位、LLM 测试集与项目深挖问题 | `02`、`07` |
| `LLM时代测开_面试速用手册.pdf` | PBT、Oracle、Metamorphic、Differential、Mutation、Agent/RAG 故障分层、Testing Agent 闭环 | `01`、`03`、`04`、`06` |
| 2026-09 的测试面试补充笔记 | 弱断言审查、Mock 边界、测试去重、CI 硬/软门禁、Testing Agent Planner / Generator / Runner / Verifier / Regression | `SKILL.md`、`03`、`06` |
| OpenViking `issue 4504.md` 与 #4616/#4647/#4692 复盘 | RED test、最小反例、retry temporal semantics、session isolation、bounded recovery、batch failure、idempotency、durable state | `02`、`05`、`06` |
| FAKE 流式运行时复盘 | SSE 分层观测、chunk arrival schedule、lost update、多流隔离、控制变量实验和根因证据边界 | `02`、`05` |
| SuperSenseDoctor 技术报告与评测材料 | 60 个确定性状态样例、24 个隐藏答案场景、criterion-level evaluation、证据链与状态边界 | `04`、`05` |
| Oracle Evidence Use / Memory Benchmark 审计材料 | Pipeline confounders、Answer Prompt bias、evidence solvability、paired conditions、strict evaluator、shortcut audit | `04`、`05` |
| 早期 software quality 知识整理 | Unit/Integration/E2E、Mock/Fake、Contract、Static Analysis、Flaky、CI、Regression、Performance 与 Production Testing | `02`、`04`、`06`、`09` |

## 资料使用边界

- 原始材料里的具体数字和结论只在对应案例成立，不得直接泛化为所有系统的阈值。
- 旧面试口径不是规格来源；实际仓库的业务契约优先。
- SuperSenseDoctor 的场景评测结果不等于完整线上可靠性证明。
- FAKE 的控制变量复现不证明第三方产品的真实根因。
- OpenViking 某个 PR 的方案不是唯一正确实现；保留的是可验证的行为约束。
- Benchmark 分数必须连同 Prompt、Evaluator、模型、数据和运行条件一起解释。

| 现代自动化工具链补充 | pytest / Hypothesis / mutmut / Schemathesis / Ruff / Vitest / fast-check / StrykerJS / Playwright / Promptfoo / Inspect AI / k6；检测、doctor、安装计划、分层执行器 | `tooling/`、`references/10-tooling-integration.md` |
