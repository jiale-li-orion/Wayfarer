# Workbench 试用运行边界

基于 0.18.0-preview.1 的 Windows 实机验收。候选在普通 VS Code 关窗后丢失 Host 和在途作业。切换窗口模式出现新的地图 ID。Host 的 MCP relay 在缺少回收站适配时仍接受了 Windows 删除。

先验证三个入口。独立进程从磁盘状态文件与 IPC 报告就绪，关窗仅断开该客户端。Host 与窗口使用一份地图身份，回退时先停止旧执行者、落盘和释放 owner，再接管原 journal。Host relay 与控制通道共享试用能力判定。Windows 的回收站请求必须交给平台适配，缺少适配时保留源文件。

Workbench 冷启动复用包内 Host，现有 Windows 工作区通过实际端点和 WSL 路径解析登记。Windows Host 控制连接校验同一 profile 的会话令牌。实际验证用隔离配置、专用临时文件和已有 WSL，不涉及用户的日常 VS Code 窗口及 SSH 设置。
