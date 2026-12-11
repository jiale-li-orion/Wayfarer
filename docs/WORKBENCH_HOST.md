# 独立 Host：写入权、进程与客户端协议

PR 2 让一张地图脱离 VS Code 运行。窗口模式和 Host 用同一份 Core，差别只在谁持有地图目录的写入权、谁提供平台操作。

## 写入权

目录里的记录有两种，互相可见：

| 记录 | 写入者 | 作用 |
| --- | --- | --- |
| `owners/<token>.json` | 窗口模式与 Host | 旧布局，用于让对方退让 |
| `owner.lock.json` | Host | 先写完整记录到临时文件再 `link` 到位，读者看不到半条记录 |

取权顺序：

1. 扫描旧布局里存活的 pid；有则等待或失败（`--takeover` 才等待）。
2. 原子创建 `owner.lock.json`。
3. 写入旧布局记录，让窗口模式退让。
4. 再查一次旧布局：若窗口在同一瞬间取了权，Host 撤回自己的两条记录并报冲突。
5. 只有取权成功后，`bootstrapMap()` 才加载 journal 并恢复中断作业。

进程崩溃留下的记录按 pid 判死；接管靠 `rename` 抢占，多个进程同时抢只有一个成功。退出顺序相反：停止接单 → Core 收束并落盘 → 释放两条记录。

`host.json` 记录 `pid / generation / socket / mapId`，供客户端找到运行中的 Host；`host.token`（0600）只给编排方，用于停机。

## 进程

`dist/host.cjs` 是入口，参数：

```
--storage <dir> --map-id <id> [--helper <endpoint.py>] [--global-storage <dir>]
[--socket <path>] [--endpoints <json|@file>] [--limits <json>] [--idle-ms <n>]
[--takeover --wait-ms <n>] [--attach] [--start-mcp] [--watch-machines]
```

标准输出是逐行 JSON：`ready`、`conflict`（退出码 3）、`attached`、`stopped`、`error`。日志写 `host.log`。

`--attach`：已有 `host.json` 且 socket 可用时只回报对方身份并退出，调用方复用该 Host。`--idle-ms`：无连接且无运行中作业超过该时长后自行停机（0 关闭，策略由 PR 6 定）。

## 客户端协议

一条换行分隔的 JSON 流，Windows 用按用户隔离的 named pipe，其他平台用地图目录内的 unix socket（0600）。三种身份分开：

- `id`：单次请求，属于一条连接；
- connection generation：属于一个 socket，断线即失效，Core 用它释放游标；
- `operationId`：属于调用方，跨重连与重启，用它查回原回执。

握手：

```
{ "id": "1", "method": "handshake", "args": { "client": "workbench", "protocol": 1, "role": "user", "since": 12 } }
```

返回 `connection`、`resumed`、`snapshot`（未带 `since` 时）与 `lastEvent`。`since` 落在事件窗口内则补发，否则发 `{event:{type:"resync"}}`，客户端重读快照。

方法表（`src/host/protocol.ts` 的 `HOST_METHODS`，未列出的拒绝）：

| 方法 | 作用 | 变更 |
| --- | --- | --- |
| `list` `stat` `read` | 目录分页与有界读取 | 否 |
| `jobs` `jobsPage` `job` `operation` | 作业分页、详情、按 `operationId` 查收据 | 否 |
| `view` | 当前地图视图（根、历史、视口） | 否 |
| `navigate` `history` `setView` | 换根、前进后退、保存视口与筛选 | 否，仅 user |
| `transfer` `jobControl` | 提交传输、暂停/继续/取消 | 是，必须带 `operationId` |
| `systemResources` | 机器摘要 | 否 |
| `endpointControl` | 连接/断开端点 | 是，仅 user |
| `handshake` `ping` `snapshot` `subscribe` `unsubscribe` `shutdown` | Host 自己回答 | 仅 `shutdown` |

订阅主题：`job`、`branch`、`offline`、`endpoints`、`view`。事件带递增 `seq`；慢消费者超过缓冲后收到 `resync`，改读快照。连接关闭即释放其 Core 客户端与游标，迟到结果不再投递。

## VS Code 试用入口（PR 3）

`workspaceMap.runtime.mode` 是显式开关，默认 `window`（行为与 0.17.0 相同）。设为 `host` 后，窗口不再自己建 Core：

1. 地图 id 存在 `workspaceState.hostMapId`，存储目录是 `<globalStorage>/<mapId>`；
2. `HostChannel.open()` 先读 `host.json`：pid 存活就接上去，否则用 `ELECTRON_RUN_AS_NODE` 拉起 `dist/host.cjs` 并等 `ready`；抢输时读 `conflict.owner` 改接已有 Host；
3. 画布消息里 `view/setView/navigate/history/list/stat/read/transfer/jobs/jobsPage/job/jobControl/operation/parent/open` 走 Host，其余方法返回「试用模式未接线：<方法>（切回原窗口模式）」，不会偷偷用第二个写入者；
4. `transfer` 的 `operationId` 在发请求之前写入 `workspaceState.hostOperation`，换窗口后按 `mapId + operationId` 查回原回执并在启动时提示；
5. 文件系统 Provider 在试用模式下只读（`stat/readDirectory/readFile` 分页、有界 64 MiB），写、改名、删除抛 `NoPermissions`，等接到 Host 的同一作业锁后再开放；
6. 关闭窗口只 `close()` 客户端；Host 继续跑完已接单的作业，`runtime.hostIdleMs > 0` 时再自行退出。状态栏显示 `Host <pid>`，点开可看到 `mapId / generation / jobs / connections` 并主动停机。

窗口模式仍独占：设置读取、回收站语义、输出通道、编辑器打开、项目与工具链、架构验证、环境与存储页、MCP 接入（PR 5 已搬到 Host）。这些入口在试用模式下不会绕过 Host 写文件。

## 证据

`tests/host.test.ts`（训练机 2 实跑）：

1. 两个进程同时接管同一目录：一个 `ready`，一个 `conflict`（退出码 3）；SIGKILL 后第三个进程接管陈旧记录；正常停机后 `owner.lock.json`、`host.json` 均不存在。
2. 提交 1 MiB 复制的回复被丢弃，重连后按 `operationId` 查回同一 Job ID，目标 SHA-256 与源一致，源文件保留，同 ID 不同参数报 `different arguments`。
3. 订阅作业事件后断开，带 `since` 重连得到 `resumed`，快照含该作业；停机后 `map.closed` 的 `running/heldLocks/progressTimers/clients/uiCursors` 归零。
4. 启动器退出后 Host 仍在（`status.pid` 存活、`ping` 通），可被停机。

`tests/hostChannel.test.ts`（窗口侧通道，实跑）：拉起 Host 后导航、分页、`stat`、有界 `read`、提交 256 KiB 复制并核对 SHA-256、按 `operationId` 查回同一 Job ID、同 ID 不同参数报冲突；关闭客户端后另开一个通道仍能读回回执与历史。

`scripts/trial-smoke.ts`（`npx tsx scripts/trial-smoke.ts`，实跑）：用**打包产物** `dist/host.cjs`，提交 4 MiB 复制后立刻关闭窗口通道，Host 继续跑完（`state=completed`、`bytesCopied=4194304`、SHA-256 `85f0d32b…b868d` 与源一致），另一个客户端按 `operationId` 查到同一 Job ID；停机后 `host.json`、`host.token`、`owner.lock.json` 均不存在，残留只有 `host.log/jobs/owners/view.json`。

## 下一步

PR 4 已用同一客户端做出 Workbench 机器与作业视图（见 docs/WORKBENCH_WORKBENCH.md）；PR 5 已让 relay 连到这里（见 docs/WORKBENCH_AGENT.md）。两者只依赖本文件与 `src/host/protocol.ts` 的方法表。Windows 实机仍需核对：named pipe 连通与跨用户隔离、同目录两进程争抢、SIGKILL 后接管续跑、关界面后 `hostIdleMs` 自动退出、回收站语义。
