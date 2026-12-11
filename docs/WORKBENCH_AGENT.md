# Agent: MCP 会话接到独立 Host

PR 5 让 Codex／dsh 这类 MCP 客户端看得见 Host 持有的地图，并且关掉所有界面之后还能按原 `operationId` 查回回执。协议本身没变：仍是 stdio 上的 MCP，工具名、参数、返回值与原窗口模式一致。

## 谁发布会话

窗口模式下 relay 由扩展进程拉起，扩展消失会话就没了。这一版把 relay 放进 **Host 进程**：

- Host 启动时带 `--start-mcp`，`bootstrapMap` 建 `Bridge`，Bridge 在 WSL（或本机）里起 `helpers/relay.py`；
- relay 把会话记录写到 `~/.local/share/workspace-map/sessions/<id>.json`（`mapId` 就是 Host 的地图 ID，`state: running`，私有 `socket`）；
- `helpers/mcp.py` 按原规则发现记录：`--map` 显式绑定、`--project` 按项目根匹配、`--shared` 取最近一个。

所以 VS Code 关掉、Workbench 关掉，记录和 Host 都还在，Agent 连的还是同一张地图。

## 项目根从哪来

Host 看不到编辑器的文件夹，所以由调用方交过去：

- 启动参数 `--roots '[{"endpoint":"…","path":"…"}]'`；
- 运行中变更用 Host 本机方法 `roots`（训练机实测：`connection.role` 必须是 `user`，Agent 连接改不了）；
- VS Code 试用模式在 `hostMode.ts` 里按 `workspaceFolder` 折算成 `Ref`，文件夹变化时重发，不重启 Host。

`roots` 只影响 `--project` 的匹配。`--map`／`--shared` 不需要它。

## 工具与身份

请求经 relay 进 Host，再由 Host 按通道决定身份（`user` 还是 `agent`），走同一套 `HOST_METHODS` 白名单与 `operationId` 语义：

- 读：`map_list / map_stat / map_read / map_view / map_jobs / map_jobsPage / map_job / map_operation / map_resources / map_systemResources`；
- 写：`map_transfer / map_mkdir / map_rename / map_delete / map_jobControl` 等，必须带 `operationId`；
- 不开放：`navigate / history / setView`（`agents: false`，视图属于用户客户端）、`endpointControl`（连接属于用户）。

Agent 提交的传输进的是同一个 Jobs 队列，因此 VS Code 与 Workbench 看到的是同一个 Job ID。

## 证据

`python3 tests/test_mcp_host.py -v`（训练机 2，真实 Host + 真实 relay + 真实 `mcp.py`，约 1 秒）：

1. 用 `--project` 在项目根启动 `mcp.py`，`map_connection` 报 `state: connected`、`mapId` 与 Host 一致；
2. 用 `operationId=op-mcp-1` 提交 2 MiB 复制，拿到 Job ID；
3. **关掉这个 Agent**，另起一个 `mcp.py`，`map_operation(op-mcp-1)` 返回同一个 Job ID；
4. **停掉 Host 再重启**（同一 storage），第三个 `mcp.py` 仍按 `op-mcp-1` 拿回同一 Job ID，`map_job` 走到 `completed`；
5. 目标文件 SHA-256 与源一致，源文件保留，Host 停机后 `host.json` 不残留。

`tests/test_shared_host.py` 仍通过：共享模式下多个 `mcp.py` 跟随唯一运行中的实例，实例停止后切到另一个，失去所有实例时报 `NO_VSCODE_WINDOW`，重试写入拿到 `RECEIPT_PENDING` 而不是重复提交。

## 已知限制

- `--project` 命中多个同名地图时仍是 `ambiguous`，由用户用 `map_bind` 指定；本 PR 只保证歧义可见，没做自动挑选。
- 提交后立即断线的 Agent 拿到的是 `RECEIPT_PENDING`（原设计），要查回结果需重连后 `map_operation`；训练机用例覆盖的正是这条路径。
- Host 重启后旧 relay 进程若被 SIGKILL 留下记录，`mcp.py` 按 `pid` 存活与 `socket` 存在两条过滤，不会连到死进程。
- Windows 实机仍需核对：`wsl.exe` 拉起 relay 的路径（`\\wsl$` 与 `HOME` 映射）、两个同名窗口的歧义提示、Windows 侧 `mcp.py` 经 `wsl.exe` 启动时 `--project` 的 cwd 折算。
