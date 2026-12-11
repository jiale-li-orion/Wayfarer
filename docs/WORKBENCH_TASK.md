# Wayfarer Workbench 重构任务

实施基线为 Wayfarer 0.17.0 的 `7600fccaafe75fb4121ede0ca76da0a793af651c`。本文给出目标、分 PR 计划、关键选择、验收和交接。功能归属、当前端点及接口清单见 [功能迁移与 Core 解耦设计](WORKBENCH_MIGRATION.md)。下文 PR 编号是实施顺序，GitHub 编号由实际创建时填入。 [基线提交](https://github.com/jiale-li-orion/Wayfarer/commit/7600fccaafe75fb4121ede0ca76da0a793af651c)

## 当前实施状态

0.18.0-preview.2 由 #33 集成进入 main。PR 1 对应 #29，PR 2／3 对应 #30，PR 4、5、6 分别对应 #31、#32、#33。功能链路的关闭、恢复、回退，以及真实 SSH 与 Agent 的实测记录见 [试用收尾](engineering/workbench-preview-closeout.md)。完整 GUI 资源对照和跨账号 named pipe 保留为待验证项。

## Goal

**让使用者可以从 VS Code、Workbench 和 Agent 操作同一个跨机器环境。** VS Code 承担与代码上下文直接相关的工作。Workbench 承担机器、作业和研究观测。Wayfarer Host 拥有任务执行、端点连接和持久状态，界面退出时只释放各自的界面资源。一次跨端传输在三个客户端里始终指向同一个作业。正常退出、断线、提交回复丢失和进程崩溃之后，都能根据同一份收据确定已经发生了什么。

**0.18.0 的完成定义。** 交付适用于 Windows＋WSL 的可安装试用包，支持已有 SSH 端点。在试用配置选择一张现有地图，在 VS Code 发起跨端传输，从本机 Workbench 看机器概览、进度、详情和历史。从 Workbench 暂停、继续或取消。关闭所有界面，任务仍能完成。重新打开 Workbench、VS Code 或实际 Codex／dsh 后，可按原 `mapId`、`operationId`、Job ID 查回结果。所有任务和观察结束后，Host、传输助手、采集和 relay 都能释放。用真实隔离文件验证内容、回执、失败分支和资源。原有窗口模式是默认入口，试用地图通过显式接管进入 Host 模式。

**后续产品目标。** 同一 Host 继续接机器详情、存储、项目环境、实验运行、推理性能、模型更新回放和架构验证。Workbench 成为这些完整操作的主要入口。VS Code 保留项目地图、编辑器原生工作流和可跳到完整任务的快捷入口。每迁一项就用对应用户行为判断是否可替换旧入口。

## 1. 先看系统的并行主题

一条任务从「界面意图 → Host 接单 → Core 调度 → 端点读写 → 持久发布 → 多端读取回执」贯通。围绕它的五个主题可以分别理解。耦合集中在接管、明确执行授权、事件交接和路径所有权这几个边界。

| 主题 | 先读的入口与内部链路 | 与其他主题的边界 |
| --- | --- | --- |
| 运行宿主和会话身份 | `activate/deactivate` → `mapStorageId`／`owners` → `Core.init/dispose` → Bridge。初始化会加载 journal 并恢复可接续作业。 | 先取得同一地图的唯一写入权，再初始化可能恢复执行的 Core。VS Code profile、地图、Host 实例和客户端连接是四种身份。 |
| 作业状态和传输 | `Core.dispatch('transfer')` → `Jobs.operation/submit` → 限额、互斥 → `Transfers` 或 `PeerTransfer` → 检查点、目标发布、可验证的源删除、收据。 | Host 接收意图，Jobs 拥有状态和回执，Transfers 拥有文件提交时序。前端消费摘要，用户控制作用到同一个作业。 |
| 机器与运行数据 | `Endpoints`、`MachineStore`、`SystemMonitor`；`Workloads/ProjectRuns` 读取生产方记录。 | 机器摘要是有时间戳的观测，外部运行有生产者自己的状态。读取快照和观察会话可随界面释放，作业执行有自己的生命周期。 |
| VS Code 与 Workbench | `FileProvider` 与画布桥承担编辑器路径和确认，报告及机器卡通过 `call/rpc` 取数据。 | 共享数据来自 Host，镜头、选区、编辑器缓冲区归各自客户端。原生文件打开、LSP、Git、Diff、工作区信任属于编辑器。 |
| Agent 与协议 | `mcp.py` 选地图 → `relay.py` 私有 socket → `Bridge` 转给 Core。连接负责游标、快照与后续事件。 | 工具协议、Host 客户端协议和 SSH／WSL 端点协议各有消费者。传输数据继续经端点通道，界面只读进度和结果。 |

在每个 PR 先沿入口走到状态写入和回执，再看被调用者。组件外观、图表形式、已有小工具和渲染样式只在触及实际交互时展开。下表是本轮要保真的核心分支。

| 核心选择 | 可从源码核对的当前选择 | 实施时的判据 |
| --- | --- | --- |
| 使用哪个地图和执行者 | `activate()` 从当前 workspaceState 取 `mapStorageId`，根据 owner 分配窗口存储。MCP 选择活跃会话时按显式配置或项目根匹配。 | 已由 Host 接管的地图使用原 ID 加入，第二个进程只连接已有所有者。根匹配歧义可见，由用户选定，当前地图的历史和作业归属清楚。 |
| 这是新提交还是回复丢失 | `Jobs.operation` 用 `operationId` 与指纹查询已有收据，接单写入完成后再回。 | 同 ID、同输入回原 Job ID。相同 ID 配不同输入返回冲突。客户端超时后先查原操作，主界面重开后仍可查。 |
| 下一步是写暂存、发布还是删源 | `Transfers` 从偏移、摘要、`publishIdentity` 和提交记录恢复。目标已发布时先检查真实目标身份及内容。 | 故障前后逐项核对独立 SHA-256、目标数量、源文件、暂存和回执。复制保留源，移动在目标校验并发布后删源。 |
| 断线、用户暂停、进程中断还是取消 | Core 和 Jobs 根据 `network`、`user`、`endpoint-disconnected`、`shutdown`、`process-interrupted` 选择恢复行为，网络探测有自己的期限与退避。 | 自动继续只走对应原因的既有路径。用户暂停和主动断开由用户继续，取消保持终态。请求超时与任务取消分别观察。 |
| 关的是界面还是运行宿主 | 现有视图隐藏释放观察，扩展退出会调用 `Core.dispose()`。 | 关闭面板、窗口或 MCP 连接释放其订阅和游标。Host 生命周期独立。已接单的任务可继续；显式停止 Host 时收束、落盘再交回操作权。 |
| 调用方能用哪些平台操作 | 编辑器桥分别承担 Windows 回收站、SSH 首次登录、可信工作区测试确认。Core 的操作者与端点账号各有作用。 | Host 按通道确定调用身份，对外提供明确操作。Windows 删除能力只有在回收站适配验收后开放。测试执行沿原来的信任、计划确认和指纹流程。 |

[创建与关闭](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/extension.ts) · [状态与动作入口](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/core/core.ts) · [作业日志与收据](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/core/jobs.ts) · [发布、校验与恢复](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/core/transfer.ts) · [MCP 选择与重连](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/helpers/mcp.py)

## 2. PR 顺序与责任

| PR | 建议标题 | 依赖 | 代码变化的范围 |
| --- | --- | --- | --- |
| 1 | `refactor: extract Wayfarer runtime bootstrap` | 0.17.0 | Core 装配、平台参数、扩展入口 |
| 2 | `feat: run a selected map in a standalone Host` | 1 | 进程生命周期、地图所有权、IPC、作业恢复 |
| 3 | `feat: connect VS Code transfer workflow to Host` | 2 | 试用地图、项目画布、文件读取、传输与编辑器桥 |
| 4 | `feat: add Workbench machine and transfer views` | 2，端到端用 3 | Workbench 本机入口、机器读模型、作业详情 |
| 5 | `feat: reconnect MCP agents to the independent Host` | 2，端到端用 3 | MCP 会话发现、WSL relay、工具映射与复连 |
| 6 | `chore: package and verify the Workbench 0.18 preview` | 3、4、5 | 试用包、安装及回退说明、实机证据 |

PR 2 定好 Host 客户端契约后，PR 3、4、5 的开发可以并行。PR 3 负责 `extension.ts` 的运行模式和编辑器路由。PR 4 负责页面及浏览器适配。PR 5 负责 relay、工具发现和 Agent 配置接入，若需要调整编辑器命令，合并 PR 3 后只改相应接入点。每个 PR 独立可验。设计稿和本任务可先作为文档提交进入实现分支，具体 PR 号随实际执行登记。

### PR 1 · 提取 Core 装配

- **现有模块。** 以 `src/extension.ts` 的 `activate()` 为入口，沿 `new Core()`、`core.init()`、`MachineStore`、`InferenceServices`、`WorkspaceStore` 和 `Profiler` 明确各自的配置来源。端点与任务继续复用 `src/core/core.ts`、`src/adapters/registry.ts` 和现有 Jobs 实现。
- **本次改动。** 提取一个可在 Node 环境直接调用的装配入口。由调用方传入确定的存储根、地图身份、有效端点配置、助手路径、资源预算、日志和平台操作。扩展继续适配 VS Code 设置、回收站、日志通道、SSH 终端与编辑器 API。业务模块的初始化/关闭次序沿实际依赖。
- **检查。** 用 Node 调用装配入口，在临时目录初始化，提交一次真实本地复制，读取原作业，退出后检查资源。再走一次 VS Code 原有窗口路径，涵盖项目定位、浏览、传输、MCP 接入和 Windows 回收站。执行现有类型检查和基础回归，记录两条入口共用的 Core 与文件身份判据。

### PR 2 · 写入权、独立 Host 和可复连 IPC

- **现有模块。** `src/core/{core,jobs,lifecycle,directories,monitor}.ts`，`src/extension.ts` 的 owner 处理，`src/mcp/bridge.ts` 的旧连接生命周期，`src/shared/types.ts` 及 `scripts/build.mjs`。
- **新增边界。** Host 启动入口、地图 owner 与客户端协议放入独立宿主模块。先做 Windows 用户态进程、按用户权限控制的 named pipe，适配旧 `owners/` 记录和同一 `mapId` 的运行状态。Host 自己管理进程代次、请求、订阅、在编排完成后的延迟退出。测试可用一个小客户端提交真实传输。
- **关键顺序。** 先识别原 owner、等待旧 Core 收束和释放，再获取确切目录的排他写入权，最后恢复 journal 并发布可用状态。已被接管的地图经连接复用。旧进程仍活跃时告知已有运行者，显式切换流程沿其正常退出路径。回退先释放新 owner，再让原模式接管同一目录。初次试用选择一张明确地图，保持现有按地图分配的路径锁作用域。
- **协议。** 同一个领域客户端提供握手、按地图查询、作业提交与控制、按 `operationId` 查收据、分页、快照与订阅。暴露已接线方法和能力。请求 ID、连接代次、持久操作 ID 分别赋值。重复提交、迟到事件、断线销毁游标和慢消费者回读快照用现有模式。
- **检查。** 两个进程同时尝试接管同一目录，只出现一个执行者。用隔离文件在持久接单后丢掉回复，再按原 ID 重放。用进程中断触发已有恢复，验证同一个收据、目标内容、源和临时文件。在 Windows 结束独立启动器的调用，确认 Host 进程独立存在。停止后核对 owner、IPC、子进程、缓冲和恢复等待器。由 PR 3 再验证关闭实际 VS Code 窗口的路径。

### PR 3 · VS Code 试用入口与传输

- **现有模块。** `src/extension.ts`、`src/sidebar.ts`、`src/filesystem/provider.ts`、`src/ui/{rpc.ts,main.tsx,TaskPanel.tsx}`；在 `package.json` 和配套入口加明确的试用切换。
- **本次改动。** 激活时先选定原有窗口模式或已接管地图，再构建相应客户端。试用路径接手地图导航、目录分页、文件预览、传输提交、进度和原作业查询。抽出画布需要的启动数据与视图状态。编辑器保留自身镜头及跟随开关。保存调用前的 `operationId`，换窗口后按同一地图读回。相应能力未接线时在试用入口给出明确状态，完整的项目编辑、工具链、测试和平台操作由原窗口模式承接。
- **文件边界。** 试用先接元数据和有界分块预览。Provider 的写、改名和删除如要开放，逐项接到 Host 的同一作业互斥和平台适配。已接管地图上的按钮、右键、快捷键与文件系统 Provider 使用一致能力，避免通过某个旧入口绕过 Host。未保存文档继续由 VS Code 管理。
- **检查。** 使用真实 VSIX，从画布原有拖拽手柄或复制／移动入口提交。核对相同 ID 的通知和详情，关闭重开时接回所选地图与作业。测试两窗同名、切换项目、关闭页签、主动暂停、退出原模式。对照一次旧版工作区、常用工作区和 SSH 新建入口。

### PR 4 · Workbench 最小机器和作业视图

- **现有模块。** `src/ui/{resources.tsx,SurfaceCards.tsx,TaskPanel.tsx,PerformanceViews.tsx,visibleQuery.ts}`、`src/resources.ts`、`src/core/monitor.ts`、`src/core/jobs.ts`。新增 Workbench 页面入口和受限的本机 UI 适配。
- **本次改动。** 首页显示已有机器卡字段、在线与更新时间。操作页使用同一地图的传输任务分页、详情、失败原因和暂停／继续／取消。界面适配从 Host 读取摘要和有界事件。客户端仅保存镜头、筛选项与面板选区。按现有打开规则把文件和源码 Ref 返回编辑器。
- **资源与权限。** 页面仅由回环入口提供，按本地会话及来源控制访问，使用明确的方法集合。机器采样和任务订阅按可见页面释放。机器总览按需读摘要，详细进程和 GPU 趋势排到后续迁移。
- **检查。** 同一作业在两端进度、终态、失败原因一致。关闭 Workbench 后任务继续，重开恢复真实历史。覆盖断线、长日志、分页、字段缺失，反复切换机器／作业并记录采样与请求归零。确认任务控制经同一个 Host 进入 Jobs。

### PR 5 · Agent 发现和原回执

- **现有模块。** `helpers/{mcp.py,relay.py,tools.json}`、`src/mcp/{bridge.ts,integrations.ts}`，扩展的 Codex／dsh 接入入口以及 `tests/test_shared_host.py`。
- **本次改动。** 保留 stdio、工具名和输入输出。WSL 用户私有 relay 把可接线的请求转给已选择的 Host，沿用按项目路径或显式绑定的选择规则。首版覆盖会话、目录与同一传输作业的查询／继续路径。工具仍按当前产品的权限语义执行。更新接入配置时只处理 Wayfarer 相关项。空闲工具列表与轮询会话状态仅查询，实际请求才按需发现或启动已关联的本机 Host。
- **检查。** Codex、dsh 各开一次真实会话，用项目根选择地图并查同一 `operationId`。在 VS Code 启动、关闭、重开与 Host 自身重新启动后重复。覆盖两个同名编辑器、短时离线、迟到/重复通知和客户端主动退出。确认兼容的旧地图仍能按之前的接入工作。

### PR 6 · 试用交付、实际验收和回退

- **现有模块。** `package.json`、`scripts/build.mjs`、现有打包和发布流程、`docs/ACCEPTANCE.md`、`PERFORMANCE.md`。新增试用的启动、状态查看和退出说明。
- **本次改动。** 将 VSIX、所需 Host 启动文件和 Workbench 界面从同一提交构建。验收用独立 Windows 配置。升级时读取已有地图、收藏和 Endpoint ID，回退用已验证的 owner 交接。验收只使用临时文件和任务自己的子进程。
- **交付。** 可安装候选包、实际安装方式、提交与校验摘要、双端开关与回退路径、行为与性能证据。记录现有发布流程的实际结果，0.18.0 试用包与正式 Release 分别报状态。

工程证据沿用仓库已有流程。每个代码 PR 记录受影响入口、范围、复现步骤、实测与回退点。核心路径按当前工程检查保留设计版本，性能结论给出实测基线与候选数据。见 [仓库证据说明](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/docs/engineering/gates.md)。

## 3. 最终验收与停止条件

| 场景 | 观察位置与结果 |
| --- | --- |
| 同一任务、三端读取 | VS Code 发起，Workbench 和 Codex／dsh 通过快照或回执查询指向同一 `mapId + operationId + Job ID`。Windows ↔ WSL 与一个既有 SSH 端点各完成真实临时文件传输。 |
| 关闭所有界面 | 核对关闭前后的 Host PID、Job ID 与真实端点进度。任务完成后用另一次启动查询历史，验证任务结束后该实例的采集和助手已退出。 |
| 回复丢失与两个调用方重试 | 持久接单后断开连接。两客户端使用原 ID 查回同一记录，目标只发布一次。相同 ID、不同输入触发明确冲突。 |
| 崩溃、断连和回退 | 用进程屏障与可恢复的端点失联复现。检查点重放后核对目标 SHA、源、暂存和回执。通过 Host 停机把读写权交还窗口模式，使用同一份历史。 |
| 操作和身份隔离 | 覆盖两个同名窗、项目根歧义、手动暂停／取消和慢客户端。旧连接迟到事件只在原连接内有效；另一个视图及健康端点继续。打开原有 Windows 回收站路径核验文件语义。 |
| 性能和资源 | 冷启动、可见、隐藏、传输中、操作退出后按同机器和工作负载对照 0.17.0。记录 Windows 私有提交量、CPU、WSL PSS、助手数、采样数、目录 P95、吞吐和退出时间。页面隐藏后该页的采样兴趣归零，作业结束且无连接活动时 Host 退出。 |
| 交付 | 两个平台构建与项目已有检查通过。真实 Windows 装包、WSL 和 SSH 结果附运行命令、制品 SHA、版本、时间和适用范围。回退操作实跑。 |

建议复用 `tests/core.test.ts`、`tests/resume.test.ts`、`tests/transport.test.ts`、`tests/test_shared_host.py` 和 `scripts/verify-surface-lifecycle.mjs`。本轮新增回归聚焦会改变判定的边界，如两个进程争夺 owner、切换后保留同一回执、窗口关闭后真实传输续行。定时测量用于观测，竞态靠事件、屏障或已有可控时钟复现。实验在任务专用目录运行，记录和清理进程、helper、套接字及可重建文件。

主链尚缺的事实写进每个 PR 的当前验收状态。出现环境阻塞时注明具体机器、版本、预期和观测，先推进独立 PR。当同一任务三端一致、关闭续行、崩溃恢复、资源回收和回退全部有实证时，结束 0.18.0 实施任务。机器详情等后续能力按下表独立接续。

## 4. 0.18.0 之后的迁移 PR

| 后续 PR | 系统主题与主要模块 | 可以退役旧界面的时机 |
| --- | --- | --- |
| 7 · 机器详情与存储 | `SystemMonitor`、`Links`、`OperationsStore`、`StorageAnalysis`、`MachineInspector` 与存储页。在 Workbench 接机器详情、巡检/网络和容量下钻，保留同一卷快照与采样租约。 | 原资源页支持的必要操作、离线对照、快照保留和目录定位在 Workbench 通过验收后，VS Code 入口改为跳转或展示摘要。 |
| 8 · 项目与环境 | `Inspector`、`WorkspaceStore`、`packages/`、环境页与原生 VS Code 工作区桥。先迁只读盘点，再承接按解释器、端点和配方的变更。 | 能从机器／项目找到实际环境、预览目标命令、确认执行并定位日志。原生 Remote、LSP 和打开项目仍由编辑器桥处理。 |
| 9 · 实验与推理观测 | `Workloads`、`ProjectRuns`、`RunProfiles`、`InferenceServices` 和对应视图。把外部运行、推理请求与相关传输放到同一个项目入口；外部生产者继续拥有状态。 | 单次运行能从任务追到真实 Profile、请求、产物及源码。关闭页面后释放观察。 |
| 10 · 模型分析与架构验证 | `ModelAnalysis`、`ModelBehavior`、`TestingView`、`Testing` 和资源页相应分支。按只读模型回放、测试证据、已确认的测试执行分提交接入。 | 用同一次真实更新的 Run／Step／Sample／Checkpoint 回放确认一致。测试执行持有原项目信任和当前计划指纹，用户能查原作业回执。 |
| 11 · 编辑器收敛 | `sidebar.ts`、VS Code 命令、报告入口和旧 UI。根据 7–10 已实测的替代范围逐项删除重复组件及读入口。 | 实际用户使用路径具备等价能力，剩余的 Git、Diff、打开及编辑、Agent、项目地图和任务快捷入口通过回归。 |

## 5. 给接手 Agent

从当前 GitHub `main` 核对基线，在训练机 2 建议按上表使用独立 worktree。先读 `AGENTS.md`、`ARCHITECTURE.md`、`STATE.md`、迁移设计和本任务。新提交如已进入 main，用变更路径定点复核上表。先接 PR 1；每个 PR 写清「行为入口、状态所有者、关键选择、证据和下一位接手点」。当前完成的是源码审计与实施规划。Host、Workbench 和试用行为由后续实现及实机验证完成。
