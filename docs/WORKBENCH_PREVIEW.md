# 0.18.0 试用包：安装、开关、回退、证据

这个包把 0.18.0 的四个 PR 装进一个 VSIX。窗口模式仍是默认入口，试用只在一张显式选择的地图上进入 Host 模式。

## 装

```
code --install-extension artifacts/workspace-map.vsix
```

包内与试用相关的文件（同一次 `npm run build` 产出，一起打包）：

| 文件 | 作用 |
| --- | --- |
| `dist/extension.cjs` | 扩展入口，按 `workspaceMap.runtime.mode` 分流 window／host |
| `dist/host.cjs` | 独立 Host（地图所有者、Jobs、端点、MCP relay） |
| `dist/workbench.cjs` | 回环 Workbench（机器卡、作业分页、详情、控制） |
| `dist/helpers/*` | `endpoint.py`、`mcp.py`、`relay.py`、`tools.json` 等，Host 与 Agent 共用 |

## 开

1. `workspaceMap.runtime.mode` 设为 `host`；
2. `workspaceMap.runtime.hostIdleMs` 设为 `0`（试用期保持 Host 常驻，便于关界面后继续跑完；设为正数则在最后一个客户端离开且无任务后自行退出）；
3. 重载窗口。状态栏出现 `Host <pid>`，点击可看 `map / generation / jobs / connections`，并可「在 Host 上停下」；
4. 命令 `Workspace Map: 打开 Workbench` 打开回环页面（`127.0.0.1` + 会话令牌），页面自己也是一条独立连接。

Agent 侧不用改配置：`mcp.py --shared` 或 `--project` 直接发现 Host 发布的会话；用 `--map <mapId>` 显式绑定。

## 关 / 回退

| 想做的事 | 操作 | 结果 |
| --- | --- | --- |
| 只关界面 | 关 VS Code／关页面 | Host 与作业继续；重开后按 `mapId + operationId` 查回 |
| 让 Host 收尾退出 | 状态栏 → 「在 Host 上停下」，或删掉 `host.json` 所在目录外的 `hostIdleMs` 触发空闲退出 | Core 落盘、释放 owner、删 `host.json` / `host.token` |
| 整体回退到窗口模式 | `runtime.mode` 改回 `window` 并重载 | 原窗口实现接管同一存储目录，历史与回执不变（owner 交接已验证） |

回退只动我们写入的 `owners/`、`host.json`、`host.token` 与视图状态，不迁移、不删除用户文件。

## 证据

同一提交上实测：

- `npx tsc --noEmit` 干净；`npm test` 151/151；`npm run build` 产出三个入口；
- `python3 tests/test_mcp_host.py -v` 1/1：关客户端、重启 Host 后仍按 `operationId` 取回同一 Job；
- `node scripts/preview-smoke.mjs --root <解包目录> --bytes 4194304`：只使用包内 `dist/host.cjs`、`dist/workbench.cjs`、`dist/helpers/mcp.py`，由 Agent 提交 4 MiB 复制、页面用 `/api` 读到同一 Job、源文件保留、目标 SHA-256 与源一致、停机后 `host.json` 与 `host.token` 都不残留；
- `artifacts/release.json` 记录 build commit、构建时间、字节数与 VSIX SHA-256。

## 还未在 Windows 实机做的

- 真实装包到 Windows VS Code、`wsl.exe` 拉起 relay、`\\wsl$` 路径与 `HOME` 映射；
- 两个同名窗口的 `ambiguous` 提示与用户用 `map_bind` 指定；
- Windows 回收站语义（删除走回收站）与跨用户 named pipe 隔离；
- 与 0.17.0 的冷启动／可见／传输中／退出后资源对照（本包只记录了自己的数值）。
