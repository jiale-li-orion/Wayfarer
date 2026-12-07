# 真实案例库：把经验变成可复用测试策略

这些案例不是通用模板的装饰。每个案例都展示了某类测试判断如何从真实故障中形成。

## Case A — SuperSenseDoctor：如何定义正确

### 系统结构
多模态感知输出带置信度、缺失性、NLOS 和来源的结构化状态；确定性规则先筛选正常窗口；异常事件进入受限证据图上的 LLM 分诊；最后产生分级行动与可追溯记录。

### 测试设计
- 确定性状态层：60 个手工状态对象，覆盖正常、心率/呼吸异常、跌倒、模态冲突、NLOS、低置信度、复合风险和阈值边界。
- 融合仲裁：对预期主导模态或 none verdict 做明确断言。
- LLM 分诊：24 个隐藏答案场景，分开检查 L0–L4 tier、action channel、evidence anchors、JSON shape、care-support boundary 和 severe-risk status。
- 结构化输出：合法 JSON、嵌套对象、缺字段、非法 level、畸形 JSON、非 JSON、超步数 fallback。
- 持久化：TriageDecision / EpisodeLog roundtrip、外键、证据来源。
- 输出：证据链可追溯，报告与 HTML 共享同一 report context。

### 关键工程教训
1. 确定性规则与非确定性 LLM 不应使用同一种 Oracle。
2. tier 决策错误与 trace 缺失具有不同故障含义，应分别计分。
3. 安全边界必须由运行时代码强制，而不是只写在 Prompt 里。
4. 测试 fixture 删除共享 DB 会造成级联失败。历史测试曾出现 14 failed / 7 errors，其中关键原因是多个模块删除同一个仓库数据库文件；正确方式是每个测试使用独立 `tmp_path` 数据库并关闭连接。
5. 异步 EventBus 需要明确 subscriber failure semantics：一个 handler 抛异常时，后续 handler 是否继续执行，必须由契约决定并有测试。
6. Golden Set 的样本数量不等于泛化证明；24 个隐藏答案场景属于受控场景验证，不代表覆盖所有真实分布。

## Case B — OpenViking #4504：如何证明故障与保护恢复语义

### 故障机制
离线期间消息进入 durable pending queue。takeover barrier 要求当前 session 队列清空，但 replay 每次只处理有限窗口且逐条发 HTTP 请求。大量 backlog 使 barrier 长期关闭，后续 turn 重复触发失败，状态计数持续累积。

### 最小反例
构造两条消息：
- `m0`：每次都返回 HTTP 500；
- `m1`：可以成功；
- `replayLimit=1`；
- `maxRetries=3`。

旧逻辑一次 recovery invocation 只消耗一次 `m0` 的 retry 机会。循环修复若在同一次调用内连续尝试 `m0` 三次，会把跨恢复机会的 retry budget 压缩成瞬时重试，提前删除持久化消息，然后发送 `m1` 并错误打开 barrier。

### 必须测试的性质
- retry opportunity 的时间语义；
- session isolation；
- 每次调用的 item/time budget；
- `.json` 与 `.processing` 的在途状态；
- 原子 claim 与 rename race；
- 一个未完成的当前 session 消息必须阻止 takeover；
- 其他 session 的消息不应阻塞当前 session；
- 模糊网络失败与重复写入；
- batch 部分失败和 poison message 隔离；
- 前台路径不得成为无界同步 drain。

### 研究与工程方法
先建立稳定 RED test，再用最小反例区分修复方案；测试锁定行为契约而不是某个实现。上游最终采用 batch 方向后，原有有价值的 retry 和总工作预算约束仍然应保留在 review 中。

### 教训
“重试三次”不是完整规格。必须定义三次发生在一次调用里，还是跨三个恢复机会。批量大小也不等于总工作时间上限。成功打开 barrier 必须由真实队列状态证明，而不能只看计数器。

## Case C — FAKE：如何测试流式与异步状态竞争

### 观测链路
`model generation → transport frames → SSE parser → consumer → state accumulation → UI render`

不要把“网络错位”当作未经定位的根因。单条 TCP 连接保持字节顺序，但分片边界和到达时间可以变化；客户端状态更新和多流共享状态仍可能丢失增量或发生交叉。

### 控制变量实验
固定 chunk 内容和逻辑顺序，只改变到达节奏：
- 低频分片；
- 高频 burst；
- 逐字符；
- 空分片；
- 多流交错；
- 结束标记与取消交错。

分别观察原始 SSE 事件、parser 输出、consumer 序列、状态累积和最终渲染。正确实现应在允许的调度变化下保持同一逻辑流的顺序、完整性和隔离性。

### 重要边界
通过控制变量复现一种能够解释相同症状的机制，不等于证明另一个外部产品的真实根因。报告必须区分“复现了机制”和“确认了线上根因”。

### 教训
测试并发与流式系统时，必须有层级观测和可控调度；只检查最终文本“存在”不足以发现 lost update、跨流污染和局部乱序。

## Case D — Agent Memory Benchmark：如何测试评测本身

### Pipeline Confounders
最终分数可能同时受到以下因素影响：
- 原始记忆抽取质量；
- Query construction；
- Retrieval；
- Evidence / Context rendering；
- Answer Prompt；
- 模型和解码参数；
- Evaluator / Judge。

如果这些因素没有锁定或消融，不能把总分变化直接归因于某个方法。

### 必须审查的评测风险
- 官方 Prompt 是否给了 relevance framing、latest-wins 或显式推理步骤？
- Gold evidence 是否足以让 answerer 唯一确定答案？
- 是否有不可解、歧义或缺失必要变量的样本？
- Judge 是否接受旧状态与新状态同时出现？
- 是否容忍日期 off-by-one？
- 是否允许复制 evidence ID 等 shortcut？
- 多种任务合同是否被平均成一个总分？

### 推荐对照
- 同题 paired prompt conditions；
- 官方 prompt 与中性 prompt 分开报告；
- 原始 evidence 与结构化 view 对照；
- strict evaluator 与 official judge 双轨；
- 人工可解性审计；
- 记录 prompt hash、evidence renderer、模型版本、seed、raw output 和 paired transitions。

### 核心教训
Benchmark 不只是题目集合，它是数据、接口、Prompt、模型、执行器和评分器共同组成的测量系统。测试评测方法时，也要测试测量仪器。

## Casebook 使用规则

遇到新项目时，先找最相似的故障机制，而不是照抄案例里的代码：
- 状态/规则/LLM 混合：参考 Case A；
- durable queue / retry / recovery：参考 Case B；
- streaming / async / frontend state：参考 Case C；
- LLM / RAG / memory benchmark：参考 Case D。

案例只能提供候选风险和实验思路，不能替代当前项目的规格。
