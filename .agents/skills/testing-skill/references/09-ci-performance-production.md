# CI、静态分析、性能、Flaky 与线上验证

## 1. CI 分层

CI 的目标不是每次提交都跑最贵的测试，而是在合理反馈时间内尽早发现高风险回归。

建议按成本和证据强度分层：

1. **Pre-commit / Fast checks**：格式、lint、类型检查、静态规则、快速 unit tests。
2. **PR required checks**：受影响模块的 unit + integration + contract tests，关键安全不变量。
3. **Merge / main checks**：更完整的 integration、关键 E2E、迁移兼容性。
4. **Nightly / scheduled**：长时间 PBT、fuzzing、mutation sampling、压力测试、全量模型评测。
5. **Pre-release**：冻结候选版本，完整 regression replay、性能基线、灰度门禁。
6. **Production feedback**：线上 bad case、异常 trace、性能退化和分布变化回流。

不要把所有昂贵测试塞进每个 PR，也不要让低成本检查成为唯一门禁。

## 2. 静态分析

静态分析在不执行完整运行路径的情况下发现结构性风险：
- formatter / linter；
- static type checking；
- dead code / unreachable branch；
- unsafe API / tainted data flow；
- dependency vulnerability；
- schema / migration compatibility；
- architecture boundary / forbidden dependency；
- concurrency misuse patterns（工具支持时）。

静态分析的结果不是动态行为正确性的证明。它适合做便宜的早期过滤和约束检查，不能替代 integration、runtime 和 failure injection。

## 3. 性能与负载测试

性能测试先定义 workload，再定义指标。不要只测一个空载请求的平均时间。

### Workload model
至少说明：
- request / event arrival rate；
- concurrency；
- payload size / context length；
- read/write ratio；
- burst 与 steady-state；
- cache warm/cold；
- dependency latency；
- failure / retry rate；
- duration 和资源限制。

### Metrics
- latency：p50 / p95 / p99，必要时 max；
- throughput：requests/s、events/s、tokens/s；
- saturation：CPU、GPU、memory、queue depth、connection pool；
- reliability：success rate、timeout rate、retry rate、error budget；
- efficiency：cost/request、tokens/task、resource per completed task。

### 实验纪律
- 固定版本、配置、数据、环境和负载生成器；
- 区分 warm-up 与 measurement window；
- 重复运行并报告方差；
- 用相同 workload 做 paired comparison；
- 检查 tail latency，不只看 mean；
- 报告吞吐提高是否以错误率、排队和资源耗尽为代价；
- 性能回归阈值要结合历史波动和样本量校准。

性能测试不能把“压垮系统”当成唯一目标。要区分容量上限、SLO 违约点、恢复能力和退化曲线。

## 4. Flaky Test 治理

Flaky test 是测试系统的可靠性故障，不是可以无限容忍的噪声。

发现间歇失败时：
1. 保留首次失败 trace、seed、机器、版本和环境；
2. 固定可控依赖，重复运行估计失败率；
3. 区分 race、共享状态、时间依赖、外部服务、随机性和资源竞争；
4. 尽量缩减为确定性复现；
5. 修复根因，而不是增加重试次数；
6. 若必须 quarantine，记录 owner、原因、期限和替代门禁；
7. 修复后恢复到正常 CI 队列，并加入历史回归。

“重跑直到通过”会隐藏真实失败率。重试只能用于诊断或有明确统计语义的评测，不能伪装成测试通过。

## 5. 回归与线上反馈

每次生产故障应转化为：
- sanitized input / event；
- model / prompt / tool / config version；
- trace 与环境状态；
- 最小复现；
- 可执行 Oracle；
- regression test；
- failure taxonomy 标签。

离线回放优先保证可复现；shadow 用于观察真实分布但不产生副作用；canary 用于小范围真实验证；production monitoring 负责捕获未覆盖的长尾。

不要把线上观测当作测试的替代品。线上能发现真实分布问题，但成本、定位和副作用更高。正确做法是让线上 failure 回流为离线回归资产。
