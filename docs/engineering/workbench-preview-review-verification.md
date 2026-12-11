# Workbench 0.18.0-preview.2 修复验收

候选来自 `e17644268010073248d902e87f32d17575167934`，`dirty: false`，VSIX 共 94 个条目、1,102,472 字节，SHA-256 `7e1c7d9526b8e6a97fb47f7b805506819df0abc4428aa84b14037d3f25099685`。Windows 使用同版本官方 VS Code 1.149.0 ZIP 的独立配置。本机原安装还持有更新锁。训练机 2 执行类型检查与打包。

| 复验 | 实际结果 |
| --- | --- |
| Windows 普通窗口关闭 | Windows 到 WSL 的 256 MiB 作业在关闭前处于 running。普通窗口退出后原 Host PID 29700 仍在运行。任务在窗口退出后 3.786 秒完成，目标 SHA-256 `3cc26b6039e2098c9bd2ad02f9a1c4f21c9d23f78ad326d68db4cff0662ca1a2` 与源一致，源文件保留。 |
| Workbench | 先通过 VS Code 菜单使用的控制 RPC 打开页面端点。普通窗口关闭后，Windows HTTP 客户端通过同一个端点读取原 Job ID，SSE 中读取 Windows、WSL 两张在线机器摘要。 |
| MCP 发现与删除 | 实际 WSL relay 从项目路径选择原地图，初始化公布 0.18.0-preview.2。试用 Host 拒绝测试用删除请求，文件保留。 |
| 模式回退 | 保持原 Host 在线并切回 window。原 Host 退出，窗口按相同 mapId 接管，WSL MCP 查询原 operationId 返回同一个完成作业。 |
| Workbench 冷启动 | 包内 Workbench 启动独立 Host，首次 ready 285 ms。关闭 Workbench 后，默认空闲时限到后释放 Host 状态和 owner。此对照运行在 WSL。 |
| 代码回归 | 核心修复提交 152 条 Node 测试通过，含 Workbench 在原连接关闭后读取回执及回退；最终提交仅同步 MCP 公布的版本和能力文案，重跑 MCP 集成并以最终出包复跑 Windows 主链路。 |

关窗与回退均使用普通 Windows 窗口。验证用文件、浏览器 HTTP 客户端和会话均在独立目录。旧试用曾写入独立地图时，原目录继续保留，见 [试用与回退](../WORKBENCH_PREVIEW.md)。跨账号 named pipe、真实 SSH 传输和完整的 0.17.0 资源对照属于单独验收。

```sh
npm run typecheck
npm test
python3 -B tests/test_mcp_host.py -v
npm run package
python3 scripts/verify-vsix.py artifacts/workspace-map.vsix --commit "$(git rev-parse HEAD)" --version 0.18.0-preview.2
```

Windows 启用 Host 模式，对专用临时目录提交复制。从同一 Host 的 Workbench 与 WSL MCP 查询原 ID，关闭编辑器后核对目标和回执，切回窗口后再次查询。Windows 进程启动使用独立进程和脱离启动器的标准流，通过状态文件宣布就绪。 [Node.js 子进程文档](https://nodejs.org/api/child_process.html#optionsdetached)

进入 main 前，Workbench 集成回归使用 Jobs 生成的持久暂停记录。HTTP 继续请求后独立核对目标文件字节和原作业回执。训练机重跑 152 条测试通过，本次补充只改测试。
