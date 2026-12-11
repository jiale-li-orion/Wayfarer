# 运行时装配与两条入口

PR 1 把 Core 的装配从 `src/extension.ts` 的 `activate()` 移到 `src/runtime/bootstrap.ts`。该模块不引用 `vscode`，VS Code 与独立 Node 进程共用同一份装配顺序。

## 装配次序

1. 调用方决定地图目录所有权，传入 `storage`（已包含 `mapId`）、`mapId`、`helper`、`globalStorage`、端点配置、资源预算、日志 Sink 和回收站适配。
2. `bootstrapMap()` 导入 profile 级 SSH 机器记录。
3. 合并设置端点；同 ID 时机器记录覆盖设置。
4. `Core.init()`：发现端点、加载 journal、恢复视图与中断传输。
5. 监听 `machines/`，把新增与改名合并进当前端点集合。
6. 构造 Bridge；`startMcp !== false` 时启动 relay。

`dispose()` 先停止接单，等待 Core 收束并落盘，再关闭 Bridge；owner 记录由调用方在此之后释放。

## 两条入口共用的判据

| 判据 | 决定 |
| --- | --- |
| `mapId` | 存储目录、作业历史、MCP 会话身份 |
| `operationId` + 参数指纹 | 提交是重放原作业还是新作业；同 ID 不同输入报冲突 |
| 端点 `id` / `kind` | 文件身份与路径语义（Windows 盘符、WSL 发行版、SSH 主机） |
| `jobId` | 作业回执、进度订阅与跨客户端一致读取 |

## 证据

`tests/bootstrap.test.ts` 在临时目录装配同一入口，执行真实复制，按 `operationId` 重放收据，并断言退出后 `running`、`heldLocks`、`progressTimers`、目录客户端归零。
