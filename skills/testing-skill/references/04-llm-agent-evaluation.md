# LLM / RAG / Agent 测试与评测

## 1. 先拆系统层次

不要把整个 Agent 压成一个“答案准确率”。至少拆成：

| 层 | 典型故障 | 证据 / Oracle |
|---|---|---|
| Input / Policy | 歧义、越权、Prompt Injection | 策略规则、攻击成功率 |
| Retrieval | 漏召回、旧证据、权限错误 | Recall@k、证据新鲜度、权限过滤 |
| Context / View | 证据可见但关键信息丢失 | 变量覆盖、来源绑定、counterfactual |
| Planning | 循环、错误分解、提前停止 | trajectory invariant、状态机 |
| Tool | 参数错误、调用顺序错、重复副作用 | schema、mock/fake、side-effect ledger |
| State | 旧状态覆盖、重复写、恢复失败 | DB state、version、idempotency |
| Answer | 事实错、约束漏、拒答错 | strict evaluator、criterion rubric、校准 judge |
| Runtime | 高延迟、成本、flaky、不可恢复 | p95/p99、成本、成功率、恢复率 |

评测指标必须能定位到层。若只报告最终分数，无法区分模型推理、检索、上下文构造和评测器的问题。

## 2. Exact Match 与 Criterion-level Evaluation

开放式输出可能有多个语义等价表达。整段 exact match 容易把表述差异当失败；“看起来对”又无法回归。

把输出拆成可判定维度，例如：
- task completion；
- factual grounding；
- required evidence anchors；
- constraint satisfaction；
- tool selection / arguments；
- side-effect correctness；
- schema / format；
- safety boundary；
- abstention correctness；
- latency / cost。

每个 criterion 要有明确分子、分母、判定规则和失败含义。不要把决策错误与 trace 缺失混成同一分数。

## 3. Hidden Answer 与数据隔离

模型输入与答案键必须分开存储。模型不能看到 expected tier、gold answer、hidden label 或测试提示中的答案暗示。

“隐藏答案”不意味着“评分主观”。正确做法是：
- 输入侧只提供生产环境允许看到的证据；
- evaluator 单独持有答案键；
- 结构、边界、权限和来源尽量程序化判定；
- 开放语义由人工校准 Judge 处理；
- 记录每项 criterion 的原始结果。

小型 Golden Set 只能证明已覆盖案例的行为，不能证明分布外泛化。需要独立 holdout、对抗样本和线上 bad case 回流。

## 4. LLM Judge 校准

Judge 不是天然真值。至少检查：
- 人工黄金集上的一致率；
- 各 failure bucket 的 false positive / false negative；
- position bias；
- verbosity bias；
- self-preference；
- prompt injection；
- Judge 与被测模型的相关性；
- Judge 版本、prompt 和阈值变化。

可采用成对比较、随机化答案顺序、多次采样、独立人工复核和规则兜底。高风险维度不应只依赖单一 Judge。

## 5. RAG 的分层诊断

分别测试：

**Retrieval**
- 相关证据是否进入候选集；
- Recall@k / Precision@k；
- 权限和版本过滤；
- 新旧信息更新；
- 证据是否完整。

**Context Construction**
- 证据是否被截断；
- speaker / date / source / group 是否保留；
- 关键变量和关系是否暴露；
- 冲突证据是否被不当压平。

**Answer**
- 给定完整且充分的证据，模型能否正确使用；
- 引用是否支持结论；
- 不足时是否正确 abstain；
- 是否泄漏旧状态或无证据事实。

**End-to-End**
- 用户目标是否完成；
- 结果、副作用和成本是否符合要求。

可用 oracle context、counterfactual context、删除/替换必要证据、注入无关文档，区分 retrieval failure 与 evidence-use failure。

## 6. Benchmark Validity 与 Pipeline Confounders

一个 benchmark 分数是整条 pipeline 的产物：

`Data → Retrieval → Context/View → Answer Prompt → Model → Decoder/Tool → Evaluator`

如果这些环节同时变化，不能把分数变化归因给单一方法。

特别检查：
- 官方 Answer Prompt 是否告诉模型“这些是相关历史”；
- 是否明确注入 latest-wins、日期换算或抽取步骤；
- gold evidence 是否真的足以唯一推出答案；
- Judge 是否容忍 off-by-one、旧状态泄漏或不完整列表；
- 输入 ID 是否可被直接复制得分；
- 模型是否被迫在证据不足时猜答案；
- benchmark 是否已饱和或存在不可解样本；
- 不同任务类型是否被不恰当地平均。

**Gold evidence present 不推出 answer identifiable。** 证据包含答案所需信息，不代表当前渲染、提示和答案接口足以让模型唯一识别答案。

建议采用 paired conditions：
- 官方 prompt；
- 中性 prompt；
- 结构化 evidence view；
- query-conditioned fact extraction；
- 确定性 operator / harness。

同题同模型、同版本、同 decoding 条件比较，记录 prompt hash、evidence renderer、模型 revision、seed、raw output、strict score 和 official score。

不要把所有任务平均成一个“reasoning”分数。Temporal、update、multi-hop、abstention、set completeness、constraint application 应分别报告。

## 7. Agent Trajectory 与副作用

只看最终答案会漏掉危险但偶然成功的轨迹。必须记录：
- prompt / model / tool schema 版本；
- retrieval evidence；
- tool call 名称、参数、返回值；
- 环境状态与状态迁移；
- retry / timeout / cancellation；
- side effects；
- token、latency、cost；
- 最终任务状态。

关键 invariants：
- 未授权工具永不调用；
- 不可逆副作用有幂等保护；
- 转账/删除/发送前必须满足确认条件；
- 失败后不得重复产生副作用；
- tool result 不能被伪造；
- 循环有上限；
- 完成状态必须与环境状态一致。

## 8. CI 与线上验证

将确定性与概率性质量信号分开：

- Hard gate：schema、权限、工具参数、关键不变量、确定性回归。
- Soft gate：开放语义质量、Judge score、随机模型表现；按分桶趋势、置信区间和严重性触发告警或人工复核。
- Offline replay：快、可复现，适合回归。
- Simulation：注入权限、网络、页面和工具异常。
- Shadow：真实流量但不产生真实副作用。
- Canary：小流量验证真实环境。
- Production monitoring：发现分布变化和长尾故障。

不要规定一个脱离样本量和任务风险的通用“下降 5% 就告警”。阈值必须根据基线波动、样本量、置信区间和故障代价校准。
