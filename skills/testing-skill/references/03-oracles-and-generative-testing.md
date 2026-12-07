# Oracle 与生成式测试

## 1. Oracle 选择

| Oracle | 适用情况 | 主要风险 |
|---|---|---|
| Exact | 固定映射、协议、确定性逻辑 | Golden 错误或过时 |
| Schema / Type | 结构合法性 | 结构正确不代表语义正确 |
| Invariant | 状态和安全边界 | 性质过弱或遗漏例外 |
| Relational | 缺少唯一输出，但有执行关系 | 关系本身可能不成立 |
| Differential | 多版本/实现可比较 | 差异不等于错误，多数不等于真理 |
| Statistical | 随机系统或开放任务 | 样本量、分布、置信区间 |
| Human / LLM Judge | 开放语义 | 偏差、相关错误、不可复现 |

Oracle 应尽可能独立于被测实现。对确定性边界，优先使用程序化检查；对开放语义，Judge 也必须经过校准。

## 2. Property-Based Testing

PBT 不是“随机跑很多输入”。它由四个核心对象组成：

1. Property：系统必须满足的语义性质；
2. Generator：合法输入空间及其分布；
3. Oracle：判断 property 是否被违反；
4. Shrinker：将失败输入缩减为更小的反例。

示例性质：
- `decode(encode(x)) == normalize(x)`；
- 幂等操作重复执行不增加副作用；
- 无关字段变化不改变目标结果；
- 权限被撤销后，受保护操作永远不能成功；
- 已提交状态不会被旧事件覆盖。

注意：
- Property 过弱会导致大量 vacuous pass。
- Generator 独立采样字段可能制造大量无效组合。
- 前置条件过强会跳过真正的风险区域。
- Oracle 与实现共享逻辑会共错。
- Shrinking 后必须重新验证输入仍满足必要前置条件。

Hypothesis 示例：
```python
from hypothesis import given, strategies as st

@given(st.text())
def test_roundtrip_for_supported_text(value):
    encoded = encode(value)
    decoded = decode(encoded)
    assert decoded == value
```
只有当协议确实承诺对所有 Unicode 文本无损时，这个 property 才成立。若编码只支持有限字符集，generator 必须反映合法域，非法域另写测试。

## 3. Fuzzing

Fuzzing 通过变异输入和执行反馈搜索异常行为。可以针对：
- parser / serializer；
- binary / text protocol；
- API 参数；
- prompt 和 tool arguments；
- 文件格式和持久化记录；
- 状态迁移序列。

覆盖率引导 fuzzing 以新路径、crash、hang、sanitizer violation 等反馈保留种子。纯随机测试没有反馈策略，不能与 coverage-guided fuzzing 混称。

保留所有发现的 seed；将有效 failure 缩减并转成稳定 regression test。

## 4. Metamorphic Testing

当没有便宜的精确答案时，定义保义变换 `T` 和输出关系 `R`：

`f(T(x))` 与 `f(x)` 必须满足 `R`。

示例：
- 对输入做不改变语义的改写，关键事实不应改变；
- 加入无关文档，不应改变已有证据支持的结论；
- 对无序集合输入做置换，集合结果应不变；
- 同一请求重复执行，幂等副作用不应增加。

关键审查：
1. T 是否真的保义？
2. R 是否过强？
3. 变换是否改变了任务难度或信息量？
4. 失败是否能由确定性机制解释？

LLM 可以提出候选 relation，但 relation 必须经过规格或领域知识审查。

## 5. Differential Testing

同一输入比较：
- 新旧版本；
- 两种实现；
- 不同 provider；
- 不同模型或解码配置；
- reference implementation 与优化实现。

差异只提供定位线索。继续检查：
- 哪个实现有独立权威规格？
- 是否存在合法的非确定性差异？
- 是否改变了输入、上下文或解码参数？
- 差异是否影响外部契约？

多数投票也不能自动产生正确答案，多个模型可能共享数据和系统性偏差。

## 6. Mutation Testing

向实现注入小型语义错误，观察测试是否失败。

典型 mutation：
- `>=` 改成 `>`；
- 删除权限判断；
- 将 `and` 改为 `or`；
- 移除去重；
- 把 `await` 移除；
- 交换状态更新顺序；
- 将异常吞掉；
- 在持久化前提前 ack；
- 重试失败后仍删除消息。

解释：
- Killed mutant：至少有一条测试检测到了该变异。
- Surviving mutant：测试未能检测，或 mutant 等价。
- Equivalent mutant：变更不影响可观察行为，不能简单算作测试失败。

Mutation score 受 mutation operator 和等价 mutant 影响。应重点审查有业务意义的 surviving mutants，而不是只追求一个漂亮百分比。

## 7. Fault Injection

主动注入环境故障：
- timeout / 连接重置；
- 5xx / 永久 4xx；
- 部分成功；
- 数据库提交失败；
- 磁盘满 / 权限不足；
- 进程在关键步骤被杀；
- 重复消息 / 迟到响应；
- 并发 worker 抢占同一任务。

每个注入都要定义：
- 注入点；
- 预期可观察结果；
- 必须保持的不变量；
- 是否可恢复；
- 重试或补偿的边界；
- 失败证据如何保存。

## 8. 缺陷发现闭环

`Hypothesis → Input Search → Execution → Oracle Verdict → Reproduction → Shrinking → Regression`

测试不是一次性生成工件。每次发现的新 failure 都应更新 failure taxonomy、测试语料和后续搜索优先级。
