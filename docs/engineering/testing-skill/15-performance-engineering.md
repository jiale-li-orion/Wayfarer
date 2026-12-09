# 15 Performance Engineering

## 原则与边界

先固定代表性工作量与用户路径，然后执行 **Profile First**。流程是基线 Profile、瓶颈识别、设计审查、干预、同条件 After Profile、回归及验收。函数变快、端到端更快和系统容量提升是不同结论。

## 工程约束

- 固定基线及候选提交、端点、平台、版本、输入、并发、冷暖状态、采样开销和测量边界。冷启动的模型、目录及进程缓存条件单列。保存每轮原始样本与采样器身份。
- 每个结论能追到原始 Profile 的函数、阶段或系统事件。注明 CPU self time 与 inclusive time，后者包含子调用。并行线程/进程的累计 CPU 与用户墙钟同时列出。
- 低成本计数先回答执行了多少次。区分重量数据读取、元数据查询、目录遍历和哈希函数调用。跨进程归因用边界计数或时钟锚点，各 Profile 保留原始时钟。
- 干预只能改变审查过的环节。正确性和资源预算先于性能放行。确认失败样本、拒绝、超时与成功分母，缺测保留原因。

## 常见故障与判据

| 错误设计 | 检查 |
| --- | --- |
| 比较冷盘和热盘，把缓存收益归给代码 | 交替顺序，多轮，分别报告 cold/warm。按读取次数、字节与实测用户延迟判断。 |
| 把 inclusive time 和子函数相加 | 保留采样原件，用热点树区分 self/inclusive。并发任务墙钟取实际起止。 |
| 平均值下降却有部分任务饿死 | 按负载类别列完成量、P99、超时率和占用；执行能力验收使用同样的输入与调度条件。 |
| 去掉校验使读取数减少 | 用相同大小、相同 mtime 的脏输入和已换代资产验证。独立 Oracle 从实际内容和回执核对。 |

## 工具与使用方式

- Node 项目调试进程可用 `node --cpu-prof --cpu-prof-dir=<运行目录> --import tsx <已审核的场景脚本>` 采集 CPU。单轮 heap 用 `--heap-prof`。连续 peak RSS 由独立采集器读取 PID 并注明采样间隔。
- Python 在可启动的隔离入口使用 `python -m cProfile -o <运行目录>/cpu.pstats <场景入口>` 统计调用次数和耗时。已有 py-spy 时在短程受控进程上导出 flamegraph。采样无法覆盖的 Python/C++/GPU 边界用阶段埋点、IO/调用计数说明。
- Linux/Windows 根据实际能力采集块 IO、调度等待、锁与网络。已可用 Wayfarer `map_systemResources`、`map_runProfile` 展示资源快照与阶段记录。OS 采集权限不足时将指标标为缺测，保留来源。队列等待从排队/执行边界计算；调度报告给 P50/P95/P99 和成功吞吐。

## 真实案例

inference-service 的 A7 在 Node binding 和 Actor Runtime 两处调用完整内容验证。S20 的 ResidentAssets 已区分同轮检查、可信文件身份复用和重新读内容，已有计数字段。还有 `LocalCatalog.get()` 重算 `signature()`、`code_version()`，这是独立的代码/配置开销。当前 A7/S20 30 项 fixture 已通过，只支持判据和行为口径。真实启动、文件读取与热请求的变化要走同组 Profile。

## 验收

提交基线/候选 Profile、原始样本、复现 argv、端点、数据量、变更与回滚、正确性回归。表格报告 CPU self/inclusive、调用次数、IO wait、分配/peak RSS、锁等待、queue wait、P50/P95/P99、吞吐及采集开销。提交之前逐项核对同条件、来源及归因。在 [性能评审](../../../engineering/standards/performance-review.md) 记录通过或待补的证据。
