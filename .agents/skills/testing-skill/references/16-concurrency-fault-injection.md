# 16 Concurrency & Fault Injection

## 原则与边界

先写交错，再让它发生。针对可观察的操作边界施加功能性扰动，明确副作用的所有权和确认点。用真实存储、文件、队列、序列化和任务状态；外部网络和模型可替换为可控 fixture。

## 工程约束

- Barrier/Event 表达阶段到达与继续；Deferred Promise 控制回执顺序；Controlled Async Iterator 控制数据、结束和错误；Fake Clock 推进重试与超时；Controlled Scheduler 选择确定的就绪事件；Fault Injection Hook 只替换最窄的外部边界。
- 竞争顺序由屏障与观察点证明。任意 sleep 只用于已独立存在的 workload 输入。测试超时兜挂死，保留最后观察到的事件与 PID。
- 每个 hook 都说明在哪个真实路径触发、一次/重复、成功/部分成功/失败的实际语义。恢复条件明确，临时服务、监听与子进程的清理由 fixture 持有。
- 固定顺序能复现后，才扩展事件排列、种子与数据族。保留最小反例、完整的关键轨迹与同条件通过对照。

## 常见故障与判据

| 故障 | 最小交错与 Oracle |
| --- | --- |
| 取消与写入完成竞争 | 卡在提交前，取消后放行 Worker，检查旧 generation 的成功事件不会将已取消作业变成完成。若取消时已提交，读取真实副作用与合同结果。 |
| 同 key 的丢失更新或死锁 | 两任务同时就绪，从两个观察点确认持锁顺序。按设计放行，检查完成顺序、最终版本与锁释放。超时快照提供诊断。 |
| 迟到 ACK 使恢复副作用重复 | 第一任务 Commit 后暂停响应，断连并接续，再交付旧 ACK。独立数持久写入次数与原回执。 |
| SSE 或 Async Iterator 的乱序、跨任务污染 | 固定内容，只改变 chunk 和 cancel 的到达顺序。检查各 stream 的 frame、结束/错误状态和没有遗留订阅者。 |
| 故障注入破坏被测路径 | 正常、故障、恢复、已知坏实现用同一判据。确认注入点与生产入口相同，检测弱判据漏报。 |

## 工具与使用方式

node:test 或 pytest 管理隔离 fixture。使用现有测试文件和项目锁定命令先跑确定性顺序，再使用 fast-check/Hypothesis 扩展可控调度、缩减参数并保留 seed/replay 信息。现有 Stryker 或 mutmut 可制造简单功能错误，需人工核对等价变异和 compile error 的分母。停止时从操作系统/RPC 独立读 PID、句柄和锁，而非仅检查 Mock 调用了 close。

## 真实案例

Wayfarer 的 `tests/resume.test.ts` 已覆盖确认丢失、共享 MCP 客户端、迟到游标及真实 helper 断连。与 `tests/test_shared_host.py` 的 relay 侧命令观察互补。FAKE 的 SSE 案例提示把数据正确性和交付顺序拆开。后续 Harness 验证选择真实的 checkpoint 提交与回执交错。

## 验收

六种控制原语可访问且 API 能明确设置顺序。用同 seed 和交错重放相同的可观察终态。支持边界触发、故障后的恢复、最终关闭与清理。每个长留测试对应新的故障辨识能力。报告判据实际能抓住已知错误，并保留假设已被证据排除的理由。
