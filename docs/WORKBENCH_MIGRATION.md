# Wayfarer Workbench 功能迁移与 Core 解耦设计

源码基线为 GitHub `main` 的 Wayfarer 0.17.0（`7600fcc`，PR #28 合并提交）。本文是 0.18.0 实施范围建议。覆盖 38 个公开 VS Code 命令、侧边栏与四个 Webview 入口、58 个 MCP 工具，以及相关任务、端点和持久状态。当前行为来自源码核对。Host 方案与验收场景属于拟议设计。 [基线提交](https://github.com/jiale-li-orion/Wayfarer/commit/7600fccaafe75fb4121ede0ca76da0a793af651c) · [命令与配置](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/package.json) · [架构说明](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/ARCHITECTURE.md)

[实施任务与分 PR 交接](WORKBENCH_TASK.md)

## 0.18.0 做到哪里

**试用版先交付独立 Windows Host、Workbench 的机器总览和传输任务详情，以及 VS Code 与现有 MCP 到同一份任务的回接。** 用户在 VS Code 发起传输，Workbench 显示同一个 Job ID。关闭 VS Code 和 Workbench 后，Host 持续到任务结束。用户重开任一客户端，读取原有任务与结果。首轮使用一张明确选定的地图和原有 Windows、WSL、SSH 端点。用户未开启试用时沿用 0.17 的入口和所有能力。

核心拆分按这条链逐项接线。先让无 VS Code 的 Node 进程运行现有 Core 和传输。再接 VS Code 发起、Workbench 查看和 MCP 查询。机器详情、存储、环境、研究观测沿矩阵后续迁移。首版的机器卡使用真实快照，展示名称、在线状态、CPU、可用内存、GPU 和可用空间。按需刷新，采样成本与任务态分开验收。

## 1. 功能迁移矩阵

公开命令在表中省略 `workspaceMap.` 前缀。Core 列是现有状态或操作的责任方，也给出目标复用点。0.18.0 列描述进入试用模式的能力，长期列描述产品归属。工作台的全局范围指可访问的地图和机器，首版只展示选中的一张地图。

| 功能 | 0.17.0 入口与现行所有者 | 长期交互归属 | 0.18.0 取舍与依赖 |
| --- | --- | --- | --- |
| 目录地图、面包屑、回退、布局 | `open`、`sidebar`、`openLocation`、`back`、`forward`、`parent`、`home`、`fit`。`extension.ts` 装配 `main.tsx`，`Core.view` 保存根、历史、缩放、展开和跟随。布局 Worker、离屏缓存及节点选择在客户端。 | VS Code 使用项目地图。Workbench 使用全局地图并可下钻。 | VS Code 原有地图用于选择和提交传输。Workbench 做机器节点、根路径标签和相关任务入口。两端各有镜头及选区。 |
| 目录读取、文件名搜索、实时刷新 | `search` 进入 `Jobs`。`Directories` 持有分页、缓存与监听。Webview 的前台和后续页游标通过 `list`、`watch` 访问。 | 双端浏览，Hosted `Directories` 按调用者维护游标和可见订阅。 | 首版迁目录分页和必要刷新。搜索继续从原入口使用，后续决定是否进 Workbench。 |
| 打开文件、编辑、Git、LSP、Diff | `FileProvider` 注册 `workspacemap` / `workspacemap-win`，负责路径、大小写、变更通知。用 `vscode.open` 或 `openTextDocument`。文件内容经 `read` 分块，部分 Provider 源码直接访问 Core 端点。编辑器拥有未保存缓冲区和实际工作区。 | VS Code 处理编辑与源码导航。Workbench 用端点引用唤起编辑器。 | 试用地图接目录与文件读取。接入写入前将 `FileProvider` 的写、改名和目录操作切到 Host 同一互斥边界。首轮用可见能力标志告知编辑器哪些修改可用，原模式保留全部入口。 |
| 新建、改名、删除 | 画布菜单与 `FileProvider` 进入 `mutation`。界面展示冲突和删除语义。Windows `trash` 回调使用 `vscode.workspace.fs.delete(useTrash: true)`，WSL／Linux 保留各自删除语义。 | VS Code 承接编辑需要的快捷操作，Workbench 后续承担环境整理入口。 | Windows 删除使用原模式直到独立回收站适配经实机验证。试用地图的相关修改随能力启用，删除失败保持明确结果。 |
| 收藏、项目切换、原生 Remote | `favoriteCurrent`、`favoriteFile`、`favoriteDirectory`、`openWorkspace`、`openWorkspaceNew`、`bindWorkspace`、`renameWorkspace`、`removeWorkspace`、`workspaceUp`、`workspaceDown`、`locateWorkspace`、`addWorkspaceFolder`、`favorites`、`addFavorite`。`WorkspaceStore` 持有跨窗口收藏，VS Code 负责原生 URI 和窗口选择。旧地图书签会迁入收藏。 | 双端可访问同一收藏。打开窗口和原生 Remote 绑定由编辑器执行。 | 首版沿用编辑器入口。已登记收藏供后续读取，保留原有 Remote authority、URI 和排序。 |
| 机器端点和 SSH 接入 | `addEndpoint`、`importSSH`、`renameMachine`。`Endpoints` 发现 Windows 盘符、WSL 发行版并连接 SSH，`MachineStore` 持久化机器。首次 SSH 登录用编辑器终端与现有助手。`endpointControl` 执行连接及主动断开。 | Workbench 管理机器，VS Code 提供连接状态与快捷入口。 | 读取原端点及在线状态，使用既有 SSH 配置和认证。新增、首次登录和重命名沿用原入口。连接与断开在同一运行所有者内执行。 |
| 机器总览、资源和详情 | `resources`、内部命令 `inspectMachine`、地图 `surfaceSnapshot`、`MachineInspector`。`SystemMonitor` 持有采样通道与缓存，机器摘要按端点合并。资源页代理负责去留订阅和打开详情。 | Workbench 展示全局总览、进程、GPU、磁盘和网络。VS Code 显示少量当前机器信息。 | Workbench 卡片用真实机器摘要，有缓存时间和离线状态。进程、GPU 详情与图表后移。独立页有自己的主题变量，按既有快照单位、时间与缺失值呈现。 |
| 巡检组、共享挂载、多机对照、链路 | 地图抽屉与 `PerformanceViews`。`OperationsStore` 保存组、挂载、确认过的共享卷和直传对。`SystemMonitor`、`Links` 负责对照与链路作业。 | Workbench 机器详情和多机对照共用同一组清单。 | 保留现有可用数据与原入口。首轮可读取已有机器列表，主动链路测速、直传对编辑和巡检管理后移。 |
| 存储分析 | `storage` 和地图 `storageView`。`StorageAnalysis` 用 SQLite 收纳快照并复用 Jobs。面板负责目标、容量刷新和定位。 | Workbench 查看容量、目录下钻、快照和对比。VS Code 目录入口可跳转。 | 后续迁移。保留物理卷与 WSL 内部容量口径、目录索引及快照留存策略。 |
| 项目识别、环境与工具链 | `workspaceEnvironment`、`environment`。`Inspector` 保存登记、环境选择及快照。`packages` 提供 uv、Node、Java、SDK 等配方、预览和进程执行。 | Workbench 管理环境。VS Code 从当前项目快速打开环境、保留原生语言环境。 | 后续迁移。已登记项目、解释器、执行端点和锁文件语义沿现有实现。 |
| 文件传输、直传、冲突策略 | 地图拖拽、菜单、Agent 工具提交 `transfer`。`Jobs` 接单，`Transfers` 持有路径、校验和提交，`PeerTransfer` 管理直传及回退。 | VS Code 发起，Workbench 也可成为发起方。任务进度、细节与恢复共用。 | **首版主链**。VS Code 发起真实跨端任务。保留原数据通道、同名策略、断点、校验和重放。实机首轮用现有中转链路，直传专项测量单列。 |
| Wayfarer Jobs、进度、取消、恢复、历史 | `tasks`、传输抽屉、JobPerformance 和现有 MCP。`Jobs` 持有作业与收据。界面关闭释放订阅，Core 退出进入另一套任务收束流程。 | Workbench 是完整任务入口。VS Code 显示在途摘要、提醒和详情跳转。 | **首版主链**。传输列表、分页详情、暂停／继续／取消、读取原收据。其他作业类型保留原入口，完成相应执行与授权接线后迁移。 |
| 外部实验、服务和进程运行登记 | `workloads`、地图运行卡、`WorkloadPanel`。`ProjectRuns` 读取项目索引，`Workloads` 保存运行登记，依据生产方报告及进程身份做观测。 | Workbench 按项目管理运行记录。Agent 按现有工具登记。可从 VS Code 打开日志或源码。 | 首版任务视图聚焦传输。外部运行后移。登记、进程观测与 Wayfarer 执行是三个不同事实，外部进程保留生产者的启停语义。 |
| 推理服务、Run Profile、请求级观测 | 内部命令 `inspectService`、侧边栏、`runs` 和 `InferenceProfile`。`InferenceServices` 解析清单及 `latest.json`，`RunProfiles` 读取已登记报告、请求分页与对照。 | Workbench 按项目／服务查看请求时间线和基线，源码和大日志交编辑器。 | 后续优先迁只读。用来源文件、版本与请求 ID 对齐耗时，保留已有端点读取边界。 |
| 模型更新、Checkpoint、音频 A/B | 模型报告打开 `ModelAnalysis`、`ModelBehavior`。Core 分页读 Run、Step、Sample、Module。`resources.ts` 负责音频读取及 VS Code 源码定位、内容版本校验。 | Workbench 做时间线与同输入对照，编辑器打开对应源码。 | 后续一并处理音频范围读取、可取消播放、Ref 与 Git／内容版本映射。 |
| 架构验证、Testing Skill | `testing`、`installTestingSkill`，`TestingView` 预览与追踪。`Testing` 和 CLI 解析项目配置。执行须由受信任的 VS Code 工作区逐次确认，Core 再校验计划指纹。 | Workbench 看完整验证证据与计划，编辑器负责源码和当前项目操作。 | 0.18.0 的试用接口不接 Testing 执行。原有 VS Code 和独立 CLI 按当前契约可用。将来迁执行时设计等价的人机确认。 |
| Codex／dsh／通用 MCP | `connectCodex`、`connectDsh`、`mcpConfig`。`integrations.ts` 持有配置写入，`Bridge` 与 Python relay 承担发现、绑定和复连。 | Agent 与双端共用 Host。VS Code 保留接入和项目定位。 | **首版主链**。至少沿现有 WSL stdio 接入口查询同一 `mapId`、`operationId`、Job ID。复验 Codex、dsh 和自动选择。原工具名、分页形态及脱线语义沿用。 |
| 诊断、资源录制、Agent 导出 | `logs` 开 OutputChannel。`Profiler`、`diagnostics`、`AgentRecords`、`recordingControl`、`recordingRead`、`artifactExport` 提供诊断、分页及导出。 | Workbench 展示运行诊断和可读日志，Agent 按需分页／导出。 | 首版记录 Host 的请求、进程归属、活跃作业、租约、订阅和退出。录制与导出按原工具继续。 |

矩阵的其余入口来自侧边栏和画布菜单。地图搜索、操作确认和面板跳转在扩展内单独处理。完整资源入口实际分为画布的机器／作业抽屉和复用的详情 Webview，环境、存储另开各自的面板。构建有四个页面入口和一个布局 Worker。 [扩展入口](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/extension.ts#L205-L495) · [侧边栏](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/sidebar.ts) · [收藏入口](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/workspaces.ts) · [编辑器文件适配](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/filesystem/provider.ts) · [资源与研究详情适配](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/resources.ts) · [环境](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/environmentView.ts) · [存储](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/storageView.ts) · [构建入口](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/scripts/build.mjs)

## 2. Core 解耦时要迁出的所有权

### 0.17.0 已有的边界

`activate()` 取 VS Code 的 `mapStorageId` 和 `globalStorageUri`，创建 Core、MachineStore、Bridge、Provider 和各面板。相同存储下检测到活跃 owner 时会分配新地图存储 ID。`Core.init()` 恢复视图、缓存和 Jobs，重排因退出中断的传输，按网络暂停语义开始探测。面板隐藏释放面板观察。`deactivate()` 停止 Bridge 接单，等待 Core 的执行收束及持久化，再关闭 Bridge 和 owner 记录。共享地图目前共享的是窗口持有的 Core。 [创建与挂载](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/extension.ts#L30-L196) · [关闭边界](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/extension.ts#L986-L1002) · [Core 初始化与关闭](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/core/core.ts)

`Core` 已经能脱离 VS Code 在现有 Node 负载测试里运行。解耦的主要工作是把组合根和平台适配移出扩展，再处理接管时的写入权。文件回收站、工作区配置、编辑器 URI、原生终端、资源详情内的确认和音频呈现均在扩展侧有真实依赖。这里适合保留 Core 现有模块组织，用调用边界隔离这些依赖。 [原生负载入口](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/testing/workloads/transfer.ts) · [资源面板](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/resources.ts#L144-L240) · [SSH 终端接入](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/ssh.ts)

### 目标形态

~~~mermaid
flowchart LR
  VS["VS Code · 项目地图 / 编辑器 / 原生命令"] --> IPC["本机 Host 客户端"]
  WB["Workbench · 机器总览 / Operations"] --> WEB["仅本机的界面适配"]
  A["Codex / dsh · MCP stdio"] --> RELAY["现有 WSL relay 与会话发现"]
  IPC --> HOST["Wayfarer Host · 单一进程入口"]
  WEB --> HOST
  RELAY --> HOST
  HOST --> MAP["按 mapId 加载 Core · 独占该地图写入"]
  MAP --> JOB["Jobs · 传输 / 回执 / 重放"]
  MAP --> QUERY["Directories / Monitor / Workloads"]
  JOB --> EP["Windows / WSL / SSH"]
  QUERY --> EP
  WB -. "打开已定位的源码" .-> VS
~~~

| 对象 | 0.17.0 的存放与读写 | 独立 Host 后的责任 |
| --- | --- | --- |
| 身份及配置 | `workspaceState.mapStorageId`、每地图 `owners/`、Bridge 的 `id`、全局和工作区 `workspaceMap.*` 设置。 | 保留 `mapId`，Host 进程实例另有 generation。按 Windows 用户与 VS Code profile 找旧根目录。显式交接选中地图的工作区根与有效配置。Host 以该地图的配置运行，客户端连接顺序不会覆盖配置。 |
| 全局机器与收藏 | profile 的 `machines/*.json`、`workspaces.json`，全局 SSH 定义可导入 MachineStore，原生 URI 和收藏迁移由扩展入口触发。 | 继续使用原有 schema 与端点 ID。试用初期 Host 读现有登记，扩展维持原有登记写入和 SSH 登录。迁设置写入口时逐项交接，先厘清机器级与地图级覆盖顺序。 |
| 视图、镜头及缓存 | `view.json` 复用一个 `ViewState` 保存镜头、历史、跟随、Agent 指针与目录快照。`Core.dispatch('navigate')` 写入共享根。 | 共享端点身份、目录结果、作业和 Agent 关注的 Ref。每个 UI 客户端保存自己的根、展开、缩放和跟随。旧 `view.json` 作为 VS Code 初始视图来源。Workbench 初期拥有独立视图偏好。Agent `map_view/map_navigate` 保留所选地图及用户明确跟随语义。 |
| 持久作业与文件副作用 | 每图 `jobs/` 内的状态、输入、检查点、结果、日志、历史和 operation 索引。Jobs 持有互斥锁。Transfers 持有 partial、发布身份及内容核对。 | 同一个 `mapId` 始终只有一个执行与 journal 写入所有者。保留 Job ID、`operationId`、指纹、历史及目标 partial。接收回复丢失时查询原操作；同 ID、同输入回原记录，输入变化时报冲突。 |
| 端点、观察与录制 | RemoteEndpoint 的控制／数据助手，Monitor 独立采集通道，地图可见性和录制决定采样。 | Host 按作业、显式请求或有效订阅持有资源。控制与传输通道继续分离。相同机器的摘要合并，隐藏或离开后释放该订阅；已启动的录制沿其原有任务范围结束。 |
| 项目、巡检、存储与报告 | 每图 `inspect.json`、`operations-settings.json`、`storage-scans/`、`workloads.json`、运行索引和研究记录引用。`inference-services.json` 在 profile 级。外部记录留在生产端。 | 保留各自的权威路径和格式。Workbench 只持有查询缓存和界面选区。可见视图才读趋势、索引或请求详情，生产端继续负责真实进程和报告的写入。 |
| 编辑器、平台操作与诊断 | 扩展提供 Git／LSP 所在工作区、打开文本、工作区信任、盘符 URI、回收站、终端与 OutputChannel。 | VS Code Bridge 保留编辑器专属 API。组合根给 Core 注入平台操作和日志 Sink。Host 日志区分进程、地图、操作、客户端和助手；编辑器可展示同一运行记录。 |

同一 profile 可发现多个地图。首版接管一张地图，避免把会话选择、全量跨地图作业聚合和跨地图文件互斥一起放入第一轮。其余地图可以保持原有窗口模式。Workbench 切换地图采用同一个 Host 查询指定会话。自动选择沿已有项目路径匹配规则；有歧义时显示可选地图。对尚未接管的旧地图，Workbench 按原有窗口发现状态展示可达性。 [状态结构](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/shared/types.ts) · [机器存储](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/core/machines.ts) · [收藏存储](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/core/workspaces.ts) · [持久作业](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/core/jobs.ts) · [任务与索引](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/docs/WORKLOADS.md)

### 接管、复连与退出

1. **接管。** 试用时选定现有 `mapId`，由扩展交给本机 Host 用户目录、根与有效配置。旧 Core 停止接单，收束运行段、写入状态并释放 owner。Host 获得该目录的排他 owner 后加载原记录，继承窗口中断恢复机制。旧版本的窗口发现策略遇到占用可能分配新地图，试用回接必须显式用原地图身份，避免同名窗口看错历史。任何第二个进程选择同一目录时只能连接现有 owner。owner 检查要覆盖同时启动、PID 复用和旧实例延迟释放。
2. **运行。** 用户从 VS Code 发起传输。客户端在发出前保留地图与本次操作的 ID，Host 在持久接单后返回回执。回复丢失或编辑器重载时用原 ID 查状态，输入和回执由 Host 持久化。Workbench 连接时先取得快照，再消费进度；VS Code 或 Workbench 退出仅解除客户端订阅。源、目标、校验和检查点由当前 Host 执行段持有。主动暂停、主动断开、网络暂停和取消继续按各自语义处理。
3. **复连。** 同一 Host 实例收到新的客户端连接时，签发新的连接身份。Host 自身重启时递增实例代次。客户端丢弃上一代迟到事件，通过 `mapId` 与原回执重读快照。自动接续走原 `Jobs.resumeInterrupted()` 和网络探活路径。
4. **退出。** Host 按需启动。可见订阅、在途调用、执行中的任务与明确的录制是活跃资源。空闲的 MCP socket 与未打开的页签只持连接，采集与目录监听按需释放。有网络暂停的待自动恢复任务时保留恢复作业并能显式暂停或停止。下次打开 Workbench 或 VS Code 按原地图启动 Host。已经完成关联的 WSL MCP 在真实工具调用时可通过 Windows 用户态启动入口重新发现 Host。工具枚举和空闲连接不触发启动，WSL interop 不可用时展示端点状态并可从本机入口启动。无活跃资源时，Host 写完 journal、结束助手和 relay，释放 owner 后退出。停止 Host 的体验需显示仍在运行或等网络的任务。
5. **回退。** 切回窗口模式时，先让 Host 完成相同的收束和锁释放，再由扩展用同一版本兼容的旧 journal 读取。首版沿用原有文件格式；需要升级格式时用单独迁移及降级读取验证。试用时只允许旧窗口真正退出后接管旧地图；同一 profile 下并存旧扩展的进程需列入验收。下次启动失败时保留原收据并显示可恢复状态。

~~~mermaid
sequenceDiagram
  participant E as VS Code
  participant H as Wayfarer Host
  participant J as Jobs 与持久记录
  participant W as Workbench
  participant A as MCP
  E->>H: 提交 mapId 与 operationId
  H->>J: 持久接单及记录原输入
  J-->>E: 原 Job ID 与接单状态
  W->>H: 读取快照并订阅
  E-->>H: 编辑器连接关闭
  J-->>W: 以同一 Job ID 推送进度
  A->>H: 按 operationId 查询原收据
  J-->>A: 原任务状态与结果
  W-->>H: 界面离开并释放订阅
  J-->>H: 任务结束并完成写入
  H->>H: 关闭助手、relay、监听与 owner
~~~

首版在 Windows 用户进程里启动 Node Host。这个选择延续 Windows 原生文件身份、驱动器发现和 WSL 启动路径，SSH 继续走现有助手。VSIX 与 Workbench 共用匹配版本的 Host 及助手。Workbench 初期可以由 Host 提供仅本机可访问的页面。安装、启动和关闭机制先以这条链验证，桌面窗口、系统通知和打包方案后定。 [端点发现](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/adapters/registry.ts) · [独立数据通道](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/adapters/remote.ts) · [退出宽限及子进程清理](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/core/lifecycle.ts)

## 3. RPC 和 UI 依赖

### 现有 RPC 的三层

| 层 | 当前契约及边界 | 迁移方式 |
| --- | --- | --- |
| Webview 与扩展 | 四个页面各有入口。`rpc.ts` 和资源、环境、存储页面使用 VS Code 消息，按请求 ID 收结果／错误，另收 `job`、`view` 等事件。`bootstrap`、`surfaceSnapshot`、`openModelSource` 等包含扩展编排或 UI 状态。 | React 详情组件保留已有的 `call` 注入方式。从机器摘要和任务详情抽出所需的读模型及动作；由 VS Code Webview 和本地浏览器各自连接。工作台布局、主题、Worker、音频及深链按能力迁。 |
| Agent MCP 与 relay | `helpers/tools.json` 是 58 个工具清单。`mcp.py` 按项目根或配置选择会话，通过 `relay.py` 的用户私有 Unix socket 发请求。`Bridge` 把调用转给 Core，Actor 固定为 agent。`clientAttach` 用快照和后续事件衔接，关闭连接释放请求上下文及目录游标。背景操作已有回执查询及可重试判断。项目根用于挑选地图，端点访问仍沿现有账号的文件权限。 | 保留 stdio 和工具名。把 relay 的目标改为 Host，沿用原会话注册和工作区根寻址。首先证明打开 VS Code 和关闭 VS Code 两种状态下都能查到同一收据。MCP 的全部工具按客户端兼容和能力声明逐步接通。 |
| Core 与端点助手 | `Core.dispatch` 是应用动作入口，`Endpoint.call` 是受控文件及进程 RPC。`RemoteEndpoint` 用子进程 stdio 承担 SSH／WSL，并串联控制和独立传输通道。路径别名、分页、前缀校验、请求截止与暂停原因在各自层实现。 | 继续走现有适配器。Host 协议传 Ref、回执、分页和诊断。实际文件字节继续由端点数据通道传输。编辑器文件读取保留分块。 |

[画布消息](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/ui/rpc.ts) · [资源页消息](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/ui/resources.tsx) · [Core 路由](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/src/core/core.ts#L404-L1143) · [MCP 工具契约](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/helpers/tools.json) · [MCP 重连与回执](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/helpers/mcp.py#L258-L350) · [relay 背压与快照](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/helpers/relay.py#L39-L145)

### 全部现有 MCP 工具的接线归属

下表省略 `map_` 前缀。原工具名和输入输出保持兼容。首版穿透范围指已选 Host 地图，原有模式继续提供原能力。

| 能力 | 现有工具 | Host 接线 |
| --- | --- | --- |
| 发现、会话和 Agent 关注位置 | `sessions`、`connection`、`bind`、`view`、`navigate` | 保留项目路径匹配、显式切换和跟随语义。会话身份及快照是首版。 |
| 端点、目录和最小文件读取 | `endpoints`、`endpointControl`、`list`、`listClose`、`stat`、`read`、`search`、`size` | 首版端点与目录分页、游标释放、元数据和分块读。主动连接控制保留端点范围。搜索和目录统计沿原入口。 |
| 文件变更、传输及作业 | `write`、`mkdir`、`rename`、`delete`、`transfer`、`jobs`、`jobsPage`、`job`、`jobControl`、`operation`、`jobCleanup` | 首版传输和任务族。文件修改走已验证的平台和权限能力，兼容的旧作业可继续读，浏览器仅调用已接线操作。 |
| 环境与收藏 | `inspect`、`projects`、`registerProject`、`inventory`、`workspaces`、`workspaceSave`、`environmentSelect`、`packageCapabilities`、`packageDiscover`、`packagePlan`、`package` | 后续迁移。项目配方执行保持原解释器、端点和命令语义。原生工作区切换走编辑器桥。 |
| 监测、存储和 Agent 产物 | `resources`、`diagnostics`、`systemResources`、`storageProbe`、`storageSnapshots`、`storageScan`、`storageResult`、`storageCompare`、`linkInterfaces`、`linkProbe`、`patrolGroups`、`recordingControl`、`recordingRead`、`artifactExport` | 首版机器摘要及诊断。存储、链路、录制及导出按任务接入。Workbench 暂无手动导入／导出入口。 |
| 外部运行、研究和验证 | `workloadRegister`、`workloadsPage`、`workloadDetail`、`workloadForget`、`inferenceServices`、`runProfile`、`modelAnalysis`、`testingInspect`、`testingPlan` | 保留原来生产者、分页和只读分析契约。首版 Workbench 无研究操作；后续迁相同工具及相同来源记录。 |

### 首版 Host 接口

- **握手与注册。** 拟定协议版本、Host 实例代次、`clientId`、`mapId`、工作区根和能力清单。服务端从连接通道确定 VS Code、Workbench 或 Agent 的能力。旧客户端无法解析的版本返回明确兼容状态。
- **读模型。** 机器摘要、目录分页和文件元数据、任务分页与字段选择、按 `operationId` 查询。数据使用端点 Ref，游标随连接释放。页面需要的字节视图可复用现有读取上限，传输字节不进入 UI 进度消息。
- **作业写入。** 传输提交带已有幂等身份，保留原输入、状态和内容判据。暂停、继续、取消按已接收 Job ID 进行。客户端等待 RPC 的截止只影响本次等待，任务取消另行调用。
- **订阅。** 先取快照，后送有序变化。分开声明机器摘要、目录与任务兴趣，按可见范围订阅。缓慢消费者的进度可合并；遇到断线或缺序时重新读取快照。现有 relay 的有界队列和重连行为可复用。
- **操作权限。** Windows 本机 IPC 先用按用户设访问权限的 named pipe。Unix 连接沿用用户私有的域套接字。WSL relay 延续用户私有 socket。浏览器适配只在回环地址服务页面，验证本地会话和来源，并为每类查询、传输和任务控制提供明确入口。编辑器专属动作经过编辑器桥。迁入包执行、测试或 Windows 删除之前，逐项承接原有执行权限、信任和确认。原始 Core 路由和端点 RPC 保持内部边界。

## 4. 实施与验收

| 次序 | 只做哪些改动 | 能判定完成的观察 |
| --- | --- | --- |
| 1. 抽组合根 | 从 `activate()` 提取可由 TS／Node 独立运行的装配。明确状态根、配置、端点助手、日志和平台操作接口。在隔离目录验证同一 Core 的启动与关闭。 | 两个进程竞争同一地图时，只有一个接单。旧 journal 的原 Job ID、operation 收据和文件摘要可读。关闭后该验证的助手、监听和进程归零。 |
| 2. 接第一条跨端链 | VS Code 用 Host client 提交和查看传输。Workbench 用同一 Host 展示机器和任务。MCP relay 接入相同 Host 发现和收据查询。 | Windows＋WSL 和一台现有 SSH 用真实临时文件走通。提交回复中断时按原 `operationId` 查回，目标只发布一次。退出 VS Code 后传输继续。所有界面关闭时作业仍完成，随后 Host 退出。 |
| 3. 核对恢复与操作归属 | 测任务中杀掉自己的 Host、手动暂停与继续、两个客户端同时控制、窗口重新打开、改用原模式。 | 对比 SHA-256、源文件保留／移除规则、原回执、等待队列、路径锁、缓冲和助手进程。手动暂停保持暂停，网络／进程中断适用原恢复语义。两端表示同一个作业状态。 |
| 4. 核对性能及扩展兼容 | 对照 0.17 同机器、同文件与网络条件，分别测已启动未打开、总览可见、隐藏、传输中及关闭后。检查旧 VSIX 默认入口与试用模式的接入体验。 | 测 Windows 私有提交量与 CPU、WSL PSS、助手数、采样请求数、目录 P95、传输吞吐和关窗回收时间。记录工作负载与范围。隐藏页的采样归零，空闲 Host 不留常驻。复用性能记录现有口径。 |

**版本边界。** 0.18.0 交付这一条可试用链。机器详情和存储是跑通后最自然的迁移，随后迁项目环境与研究观测。VS Code 界面精简跟随实际等价入口的交付。第一版继续使用 TS／Node 和现有 Python 助手，无桌面壳选型前置。

**实施前优先证实三项环境条件。** 第一，Windows 扩展退出时独立 Host 的进程生命周期，包含用户关闭最后一个窗口。第二，当前 WSL 中 Codex／dsh 使用的 relay 注册、项目根匹配和重新发现是否都能跨 Host 重启接回。第三，试用地图的旧 owner、Windows 回收站、文件 Provider 修改能力如何在现有安装方式下观察与回退。这三项应使用本机真实 VSIX 和临时目录验证。 [现有性能口径](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/PERFORMANCE.md) · [恢复与资源测试](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/tests/resume.test.ts) · [端点助手测试](https://github.com/jiale-li-orion/Wayfarer/blob/7600fccaafe75fb4121ede0ca76da0a793af651c/tests/transport.test.ts)
