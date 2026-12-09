# Workspace Map
先读 ARCHITECTURE.md 和 STATE.md。开发在训练机独立 worktree，本机用于 VSIX 验收。
保持真实文件身份和端点权限；真实移动通过专用手柄或明确操作入口。
目录浏览与后台任务独立；无启动时递归扫描；所有持久状态在 globalStorage 或用户权限 IPC 目录。
测试文件操作使用临时 fixture；包修改使用独立环境。保留用户现有配置。

## 测试文件治理

先查现有测试承担的契约、故障和判据，优先收紧重用，等价输入使用参数化。
临时复现、生成报告、变异结果及截图归 .local 下的任务目录；tests 只保留具有独立检出能力的回归。
交付前从架构验证查看分支与工作区的测试变动，清理自己的可重建产物。需要退役已有测试时，先核对行为契约、替代覆盖和引用。

## v0.4 工程验证

测试盘点、基准和恢复走 .agents/skills/testing-skill。系统设计与交付证据使用 engineering/standards/contribution-standard.md。先 Profile 再做优化，行为回归和测量分开，运行产物留任务工作目录。
