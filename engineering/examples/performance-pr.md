# 反例审查：A7/S20 的性能 PR 怎样从待评审到可合入

示例使用已核对的源码和 30 项 CPU fixture，演示 **Profile First** 如何拒绝过早的性能结论。

| 阶段 | 此刻实际有的证据 | 继续所需证据 |
| --- | --- | --- |
| Stack Overview | Node Admission、A7/S20 Actor 和 LocalCatalog 分担内容或配置检查。 | 冻结具体 release、模型 manifest、文件系统、GPU 与主体调用入口。 |
| Motivation | A7 两处路径都请求完整内容校验。S20 已有部分校验复用。 | 确认重复读对冷启动和热请求各自的实际代价。 |
| Reproduction | 固定 inference-service `c4734f4` 可跑 `python3 -m unittest -v tests.runtime.test_a7_model_binding tests.runtime.test_s20_model_binding tests.runtime.test_s20_asset_reuse`，30 项通过。 | 收集相同启动场景的真实文件读取次数、SHA 调用次数、目录遍历数、实际字节、startup 与热请求。 |
| Changed Code & Invasiveness | 可疑重复位点已经定位。Actor 的编排与模型加载尚未修改。 | 只变更基线证明重复的验证边界。设计要说明如何绑定版本与真实可证实的不可变性。 |
| Function Removal Audit | 当前版本保留 Node 限制、内容校验与 Actor 策略。 | 删除调用前列清楚谁持有已验证凭据、原先用它的调用方，以及无不可变凭据时如何重新验证。 |
| Architecture Diagram & Critical Path | 审查链路为 Node Admission → model binding → Actor Construction → Runtime。LocalCatalog.get() 的代码目录指纹单列。 | before/after 图标清楚读/写验证凭据、版本生效点及失效分支。原有签名检验或角色策略的改变单列。 |
| Validation & Evidence | 真实临时文件能拒绝同长度同 mtime 的替换与发生在读取过程中的变更。fixture 内部模拟内核身份，运行范围为 CPU。 | 提交 before/after Profile、同条件样本、启动和热请求对比、真实平台的不可变性判据以及方式区分。 |

**当前评审结论：可用作故障回归基线，性能变更还需要 Profile。** 真实启用 fs-verity、模型/GPU 路径与性能收益仍缺实测。已核对的路径和判据见 [审计](../../docs/engineering/00-project-audit.md) 和 [性能评审规则](../standards/performance-review.md)。
