# 测试设计与实现手册

## 1. 黑盒用例设计

### 等价类划分
把对系统产生相同类别行为的输入归为一类。每类至少选择代表值，并明确类边界。
不要把“字段类型相同”误当成“行为等价”。

### 边界值分析
对阈值 `t`，优先测试 `t-ε`、`t`、`t+ε`；对整数阈值通常测试 `t-1`、`t`、`t+1`。
对长度、容量、时间窗口和分页，还要检查 `0`、`1`、`limit`、`limit+1`、空页、末页和超范围页。

### 决策表
适合多条件规则和优先级。例如：
- 两个模态都可靠且一致；
- 一个可靠、一个缺失；
- 两个都不可靠；
- NLOS 与冲突同时发生；
- 紧急事件与普通规则同时触发。

不仅测每条规则，还要测规则冲突时的仲裁顺序。

### 状态迁移
为状态机列出状态、事件、合法迁移、非法迁移和终态。重点检查：
- 重复事件；
- 乱序事件；
- 取消与完成同时发生；
- 超时后迟到的成功响应；
- 重启时恢复中间状态；
- terminal state 是否还能被错误覆盖。

### 组合测试
Pairwise 适合降低组合数量，但不应替代已知高风险的三阶或多阶组合。安全边界、权限和状态恢复必须按风险定向覆盖。

## 2. 正向、负向、边界、恢复

一个功能的最小测试集合不应只有 Happy Path。至少问：

- 正常输入能否得到预期行为？
- 输入缺失、非法或超范围时怎样处理？
- 多条件同时成立时优先级是什么？
- 外部依赖失败后状态是否一致？
- 重复执行是否幂等？
- 部分成功后能否安全恢复？
- 失败是否留下脏状态或资源泄漏？
- 取消、超时和重试是否改变用户可见语义？

“异常时抛异常”不等于处理正确。还要检查异常之后的状态和资源。

## 3. Pytest 常用模式

### 参数化测试
```python
import pytest

@pytest.mark.parametrize(
    ("level", "expected_channel"),
    [
        ("L0", "none"),
        ("L1", "none"),
        ("L2", "screen"),
        ("L3", "family_push"),
        ("L4", "emergency"),
    ],
)
def test_level_maps_to_channel(level, expected_channel):
    result = map_action(level)
    assert result.channel == expected_channel
```
参数化适合固定决策表；不要把所有场景塞进一个巨型测试函数。

### 临时数据库与文件隔离
```python
import pytest

@pytest.fixture
def db_path(tmp_path):
    path = tmp_path / "test.sqlite"
    yield path
    # 关闭连接应由使用该 fixture 的资源 fixture 负责
```
不要让测试 fixture 删除仓库里的默认数据库。测试库必须是每个测试独立的临时资源；SQLite 连接、线程和事务应在 teardown 前关闭。

### 替换外部依赖
```python
def test_timeout_is_reported(monkeypatch):
    def fake_request(*args, **kwargs):
        raise TimeoutError("simulated timeout")

    monkeypatch.setattr(client, "request", fake_request)
    result = service.call()
    assert result.status == "retryable_failure"
```
这条测试的重点是服务如何处理外部 timeout，而不是证明 fake 函数会抛 TimeoutError。应进一步断言重试、状态和副作用。

### 异步测试
```python
import asyncio
import pytest

@pytest.mark.asyncio
async def test_subscriber_failure_does_not_block_others():
    received = asyncio.Event()

    async def broken_handler(event):
        raise RuntimeError("boom")

    async def healthy_handler(event):
        received.set()

    bus.subscribe("health.*", broken_handler)
    bus.subscribe("health.*", healthy_handler)

    await bus.publish(make_event("health.hr"))
    assert received.is_set()
```
示例中的期望行为必须来自总线契约。如果系统明确规定失败传播，则测试应验证传播，而不是擅自规定隔离。异步语义先由契约决定。

### 异常断言
```python
with pytest.raises(ValueError, match="unsupported level"):
    map_action("L9")
```
同时验证异常路径没有产生不允许的副作用。

## 4. Mock / Stub / Fake / Spy

- Stub：提供预设响应。
- Fake：轻量但真实可运行的替代品，如临时 SQLite 或内存队列。
- Mock：检查某个外部协作是否按契约发生。
- Spy：记录调用，供后续断言。

边界原则：
- Unit test 可替换远程服务、模型 provider、时钟和随机源。
- Integration test 应保留要验证的真实数据库、序列化、事件总线或生产 wiring。
- E2E 可拦截外部厂商 API，但要确保拦截点在真实客户端出口，而不是把整条被测路径绕过。

不要把“所有依赖都 Mock 掉”称为隔离。那通常只是把真实系统替换成一场排练。

## 5. 异步、并发与流式测试

### 不要用 sleep 作为同步协议
任意等待时间只能改变竞态发生概率，不能建立正确的 happens-before 关系。使用 Event、Barrier、Queue、Latch、可控 Future 或 Fake Clock。

### 对流式系统分层观测
`source chunks → transport frames → parser events → consumer sequence → state accumulation → rendered output`

分别记录各层输入输出，找到错误首次出现的位置。

### 变换到达节奏
固定内容序列，只改变到达节奏：
- 低频；
- 高频 burst；
- 逐字符；
- 空 chunk；
- 多流交错；
- 结束标记与取消交错。

断言最终内容和流隔离保持不变。若要测试乱序协议，必须明确 sequence number / reorder buffer 的契约，不能把 TCP 字节流和应用层多流顺序混为一谈。

### 并发不变量
常见目标：
- 同一任务最多一个 owner；
- 已完成任务不会重新执行；
- 每条消息最多产生一次不可逆副作用（需要幂等键支持）；
- 未完成任务不能被错误报告为完成；
- 一个 worker 失败不应静默阻断无关 worker，除非契约明确要求整体失败。

## 6. 数据库与持久化

检查：
- schema 与约束；
- 外键和事务边界；
- 写入后读取的 Roundtrip；
- JSON/枚举/时间字段的序列化；
- 部分写入失败；
- 进程重启后的恢复；
- 并发读写和锁；
- 迁移前后兼容；
- 连接泄漏与临时文件清理。

Roundtrip 不只是“能读出来”，还要检查字段完整性、类型、顺序、默认值和版本兼容。数据库测试应使用独立临时实例或 schema，不能依赖测试执行顺序。

## 7. API 与协议测试

- 请求 schema：必填字段、类型、范围、未知字段、版本。
- 响应 schema：字段存在、错误格式、状态码与 body 一致。
- 超时和取消：调用方超时不等于服务端没有执行。
- 重试：区分 logical operation 与 physical attempt。
- 幂等：重复请求是否会产生重复副作用。
- 部分成功：批量请求中哪些项已成功、哪些待重试。
- 兼容：旧客户端、新服务端以及反向组合。
- SSE：event framing、chunk boundary、结束标记、错误帧、断连恢复和 parser 状态。

## 8. 测试命名与组织

推荐：
`test_<行为>_<条件>_<预期结果>`

测试应围绕行为组织，而不是按实现函数数量机械生成。每个测试应能独立运行、独立清理、独立解释失败。

不要：
- 一个测试函数塞入十几个无关断言；
- 复制粘贴几十个只换输入值的用例而不参数化；
- 为了追求测试数量制造重复 case；
- 依赖测试执行顺序；
- 捕获所有异常后只断言“没有崩溃”。
