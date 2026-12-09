# 17 Workload & Benchmark Harness

## 原则与边界

Workload 描述系统收到怎样的工作。Harness 负责按计划发出并记录。Benchmark 给出可复核的测量结论。先确认输入和预期可判定，再比较版本，并说明代表性与剩余差距。容量、正确性与模型质量分别报告。

## 工程约束

- 负载 manifest 固定目标端点、场景 ID、输入或 seed、到达模型、并发、payload、warm-up、测量时长、资源预算及安全停止条件。冻结运行环境、工具和配置。
- 正确性样例带契约、Oracle、预期和负对照。服务负载有外部到达和完成账；模型评测保留不可解样例和分层分母。因资源不足提前结束时保留部分结果。
- 输出绑定 baseline/candidate 版本、命令、证据摘要和原始样本。分桶使用稳定 ID；改变 Prompt、模型、Judge、负载或采样口径都记录为比较条件变动。
- 自动化根据原始事件生成 `report.json`／`report.md`。界面和 CI 消费同一摘要，支持按回执下钻。报告需要能够从原始样本重算。

## 常见故障与判据

| 错误设计 | 检查 |
| --- | --- |
| 固定并发掩盖开放到达压力 | 将输入计划与实际发出、受理、完成逐项对账。记录发不出去的到达数及队列、拒绝和实际出入速率。 |
| 测量窗口混进预热或采集器自身开销 | 显式标记 warm-up；有/无采集器对照一次，标明真实测量窗口。 |
| 数据、模型和 Judge 同时变化，分数归因错误 | 同一对照冻结其他因子。独立抽查不可解样例、Gold、失败桶以及错误 Judge 的负对照。 |
| 两次测量缓存或 payload 变化，用秒数直接作对比 | 比较之前核对 manifest，必要时按实际 bytes/token/count 重建可比组，异质条件单列。 |

## 工具与使用方式

Wayfarer 复用 `scripts/benchmark.ts`、`scripts/profile-transport.ts` 和工作负载日志。用 `npm run bench` 跑现有本机隔离 smoke，确认时间/资源采集边界。它只验证当前内置场景，后续容量由 Jobs 或 HTTP adapter 使用同一到达表。HTTP 走已安装 k6，端点接续用现有 replay/profile 脚本，模型语义按项目用 Promptfoo/Inspect 保存分层结果。新适配器需能收实际退出状态、原始数值和附件摘要，逐轮核对填充字段。

## 真实案例

Wayfarer 已有本地文件与目录基准、独立 SSH 传输测量及共享宿主回归。计划中的 File Transfer/Persistence 将把预先生成的临时文件和确认丢失/断点恢复组合到同一运行证据。A7/S20 把 admission、actor 加载、请求及 IO 读数各自挂到同一 workload。原型 pressure 的 Mutation 数据用于测试 Oracle 检出能力。

## 验收

用至少一组固定 seed 反复生成同样的输入和调度，能够重算 throughput、直方图、成功/失败分母与 P99。受控超时、超预算停止和不兼容比较保留原因。真实案例分别提交 Baseline、Reproduction、Failure Model、Intervention、Validation、Regression 链条，报告附原始证据、前后条件及回放命令。最终发布之前验证真实三案例。
