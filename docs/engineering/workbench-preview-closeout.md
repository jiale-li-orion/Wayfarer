# Wayfarer 0.18 Workbench 试用收尾

## 交付状态

0.18.0-preview.2 的代码已通过 [PR #33](https://github.com/jiale-li-orion/Wayfarer/pull/33) 进入 main，运行提交为 `be9a83d2e45d5b961b0e96a19afcd17f9c069e9d`。试用包从该提交重打包，SHA-256 `19d9458846c6b89467358686c333b491ed8588e8610120743669a5278b49de5b`。Windows／Ubuntu 和工程证据检查通过。Windows 普通编辑器窗口的关窗续传、Workbench 同回执、删除拒绝与模式回退见 [实机验收](workbench-preview-review-verification.md)，合入版本的运行文件保持相同。

实施 PR 1 对应 #29。独立 Host 与 VS Code 接入对应 #30。Workbench、Agent、打包分别对应 #31、#32、#33。全部实现提交已进入 main。#30–#32 的独立堆叠入口已关闭。后续迁移范围见 [任务计划](../WORKBENCH_TASK.md)。

## 主分支补验

| 场景 | 实测 |
| --- | --- |
| Windows Host → 训练机 2 SSH | 从 main 包中运行 Windows Host 与 Workbench。64 MiB 复制仍在运行时关闭 Workbench 和 MCP，作业在两端退出后完成。直接从训练机磁盘核对字节与 SHA-256 `32c31a3f590eb4025a50912027daa5f7a1248857ee4375da1c7e72d180d6561f`，与源一致。 |
| 退出与重新进入 | 原 Host 空闲退出，释放状态、令牌及 owner。重开 Workbench 启动新 PID，同一 mapId 与 operationId 返回原 Job ID。最后一个测试客户端退出后，新 Host 也空闲退出。 |
| 实际 Agent | 登录态 Codex CLI 运行只读 `map_operation`。隔离 dsh headless 使用本地确定性模型桩调用其生产 MCP 插件。两端实际工具响应均为同一个 `completed` Job ID。 |
| Host 强制中断 | 第二份 64 MiB SSH 复制在持久检查点到 4 MiB 时终止测试 Host。新进程接管原地图，从旧作业继续。训练机仅有一个 64 MiB 目标，SHA-256 `02eff3d2a8ddd31db61f346a4c78a90c2cb98a5007b4f2973c5b80a741e199c1` 与源一致。 |
| 权限与采样 | 无令牌的 Windows named pipe 会话被拒绝。单次无 GUI Host 启动耗时 160 ms，私有提交量空闲 57.1 MiB、传输时 58.0 MiB。这两个值是同一个 Host 的采样。 |

可复现路径是在隔离位置解包 VSIX，用 Windows VS Code 自带 Node 启动包内 Host 和 Workbench，将现成 SSH 端点作为临时任务目标。提交时记原 operationId，独立读取训练机目标文件的 sha256sum 和字节数。MCP 查询和退出分别核对窗口状态、同一回执及持有者的释放。原始证据、脚本与最终包在 D 盘 Workbench 交付目录。

## 剩余测量

完整的 0.17.0 与 0.18 GUI 资源对照仍需在可启动两个隔离版本的 Windows 环境顺序执行。当前安装器仍持有更新锁，多次只读观察时物理可用内存约 1 GiB，因此本轮用低负载的 Windows 包内进程完成 SSH 和恢复测试。独立 Windows 账户的跨账号管道实测仍缺第二个获准账户。已验证的无令牌拦截和私有资源采样保留上述实际覆盖范围。
