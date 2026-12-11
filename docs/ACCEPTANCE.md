# 0.2.0 实际机器验收

2026-11-17，Windows VS Code 1.146.0 + Ubuntu WSL；Linux SSH：训练机、推理机（Python 3.6.8）。独立 user-data-dir 与 extensions-dir；Copilot 关闭。

| 范围 | 实际结果 |
|---|---|
| Windows／WSL／训练机／推理机家目录 | 目录分页、路径属性、项目与缓存位置查询通过；真实家目录只读 |
| 工具版本任务 | 初轮四端分别发现 8／8／3／2 个命令；补齐 SDK 固定位置发现后，最终安装版在 WSL 查询到 10 个命令，包含 Flutter 与 sdkmanager。Windows python3 应用别名退出 9009，python 正常；单个版本查询保留实际退出码 |
| 文件与项目 | 临时 Windows 项目识别、登记、占用统计通过；16MiB 文件复制到训练机并按 SHA-256 核对 |
| UI 与离线隔离 | 离线 SSH 的详情错误局限于该端点；WSL 浏览正常。详情开关 30 次并 GC 后监听数 254→254，关闭降为 234 |
| 任务恢复与历史 | 1,003 条旧 journal 定向测试覆盖迁移、两页无重叠、详情读取、暂停任务重启；原传输暂停恢复、取消和源变化用例继续通过 |
| 包管理已有覆盖 | 0.1.1 的隔离 uv／pip／npm／pnpm／bun 查询、安装、卸载和取消记录继续保留；Java、Gradle／Maven 缓存 fixture 通过 |
| 升级与回退 | 独立窗口从 0.1.1→0.2.0→0.1.1→0.2.0；书签、展开、镜头与暂停任务恢复通过，4MiB 传输恢复后内容核对一致 |
| Agent | 实际 Codex／dsh 会话读取 endpoints、inspect、jobsPage 并 navigate；保持指定会话，跟随关闭，原有授权配置保留 |
| Android／Flutter／winget | 指定已安装管理器实际完成 SDK 清单、Flutter 3.44.8 信息、winget 软件清单查询；全局安装／升级使用原配置，仅做命令计划检查 |
| 自动检查 | 训练机 34 项测试及 TypeScript 检查通过；Linux／Windows CI 已通过；Windows 执行 portable 子集，真实四端链路按本表单列 |

流水线检查覆盖源码与隔离 fixture；真实端点、账号权限、网络及已安装工具以本表和 PERFORMANCE.md 的对应日期为准。后续版本更新实际覆盖结果与运行记录。

## 0.3.0

- Linux 48 项定向检查与类型检查通过；Windows portable 检查、构建打包由 PR CI 执行。覆盖 receipt 去重与确认丢失、checkpoint 接续、快速继续、真实 helper 断开、主动断开、暂停、取消及清理失败重试、旧任务、旧版分页、迟到游标、阻塞 worker 退出、包命令实际退出状态。
- 两个同名 Core／relay 地图完成 50 次切换；同一客户端完成 10 次实例替换。Windows 安装窗口完成 10 次真实重载及 50 次绑定，mapId 保持相同，runtime id 更新。
- Windows、Ubuntu WSL、训练机、推理机目录读取通过。64MiB 文件传输中重载自动接续，任务 ID、SHA-256 和源文件结果符合预期；完成后清理 fixture。
- 主动暂停、主动断开、取消、旧版无原因记录、权限与源变化沿各自分支处理。包命令取消后保留实际输出和退出状态，重开及相同 operationId 查询沿用原结果。
- 实际 Codex／当前 dsh headless profile 完成 connection、endpoints、jobsPage 与原任务 operation 收据查询；原全局授权保留，临时 overlay 已撤回。
- 50 次绑定的 RSS、GC 堆和资源计数稳定；完整 600 秒待机、60 秒旧版条件对照、16MiB 复制与回读对照已记录于 PERFORMANCE.md。独立验收窗口临时回退 0.2.0 完成当前对照，最后沿 0.3.0 Release 升级。

## 0.3.1 侧边栏与快捷键（2026-11-17）

Windows VS Code 1.146.0 独立验收窗口安装候选 VSIX，活动栏图标、侧边栏的机器／书签／常用操作均已呈现。

| 场景 | 结果 |
|---|---|
| 点击 Windows C、Ubuntu WSL、训练机 | Core 当前路径与所选机器根目录一致，地图显示对应目录 |
| 添加书签、点击书签、移除书签 | 侧边栏随共享 ViewState 刷新，定位 `/home/orion` |
| 全局地图／侧边栏快捷键 | Ctrl+Alt+M、Ctrl+Alt+Shift+M 生效 |
| 地图内搜索、任务、返回、前进、上一级 | 快捷键打开对应面板／定位对应历史路径 |
| 关闭地图后点击后台任务 | 新地图加载后任务面板打开 |
| 切到文本编辑器后点击搜索 | 恢复地图并打开搜索面板 |
| 连续 20 轮侧边栏／地图切换 | 目录与任务归属计数保持稳定 |
| 推理机点击连接 | 本轮出现 WSL 子进程退出码 4294967295；地图与其他机器继续响应。Linux 直连 SSH 可达，记录为本轮 Windows 桥接验收缺口 |

原始 UI 状态和截图保存在本机 `artifacts/acceptance-031/`。训练机类型检查、48 项检查和 VSIX 打包通过。本轮使用现有真实目录只读导航，后台操作与传输继续沿 0.3.0 的验收记录。

## 0.4.0 四端资源

58 项检查与跨平台子集 13 项通过。Windows／Linux CI 执行独立矩阵。

- 四端实际 GPU 数量核对为 Windows 2、WSL 1（与 Windows NVIDIA 相同 UUID）、训练机 8、推理机 1。Windows 实测 PDH 三组独立收集，网络接口 2 个、磁盘吞吐源 1 个；4 个卷容量可读。
- 四端总览记录约 643 秒、50 轮真实标签切换、隐藏待机约 639 秒。通道／请求／定时器归零，采集 PID 退出。
- Windows 原生保存对话框完成 JSON（4 机器快照）与 CSV 实际保存。关闭／重开窗口后，历史 JSONL 经原生文件选择与保存对话框导出为 259 条有效 JSON 记录。
- 单独断开训练机后返回该机离线状态，推理机保持在线；重连训练机恢复八卡指标。进程退出／身份变化局限在所选对象，当前 PID 与权限受限分支由实际采集及定向检查覆盖。
- Codex 与 dsh 实际模型回合各调用一次 map_systemResources，只读取得训练机八卡与推理机单卡结果。测试使用临时绑定覆盖，原模型与授权策略保留。
- Windows／WSL／两台 SSH 的文件访问、双目标 8MiB 复制、逐块 SHA-256 回读，以及监控关闭／明确后台记录两种场景的目录响应通过。两轮测试目录均已删除。

[资源链路与接口](SYSTEM_RESOURCES.md) · [性能与条件](../PERFORMANCE.md)

## 0.5.0 常用工作区与项目环境

独立 Windows 验收配置位于 D 盘，保留日常窗口和配置。Windows／WSL／训练机／推理机完成真实环境声明、工具发现及 Python 生态版本查询。推理机保持 Python 3.6.8，现有环境与业务服务沿原配置；其当前账号尚未发现 uv，界面据实返回可用工具。Windows、WSL、训练机均发现实际 uv 路径。

- 51 轮真实环境页打开／关闭后，面板计数逐轮归零，Inspector pending 为零，缓存保持有界。一次命令面板时序和测试窗口定位失败已定位到验收脚本；改用等待命令结果及侧边栏／标签关闭按钮后补齐验收。
- 原生目录加入当前工作区后显示两个根目录；切换 `.code-workspace` 后 mapId 独立，三个收藏跨工作区保留；再次点击当前工作区只聚焦，运行实例保持。
- 打包后的 JSONC 解析问题已修复，并增加 CommonJS 打包产物回归；从收藏的已有工作区文件读取当前两个根目录通过。
- Codex exec 与实际 dsh headless 各调用一次 `map_workspaces` 并返回收藏清单；临时覆盖配置只作用于验收进程。原有账号、模型、授权和持久 profile 保留。
- uv 0.9.22 在隔离虚拟环境中，通过本地 wheel 完成 add → locked sync → list → 指定依赖 lock 更新 → remove → locked sync；核对声明、锁文件、实际导入和删除结果，临时环境已释放。

原生 WSL／SSH 打开委托用户已有 Remote 扩展与连接配置；本轮实机验证原生 Windows 工作区切换、四端文件／环境访问和 Remote URI 解析。新窗口额外实例与原生远端 IDE 启动未在本轮低内存环境展开；其菜单调用沿公共 `vscode.openFolder` 接口。同窗口约 615／619 秒串行待机对照已完成，缓存与任务计数稳定；含共享宿主、renderer、GPU 进程的原值见 PERFORMANCE.md。

最终补齐 Java 缓存位置与路径归属展示，Windows 实机核对 Java 页和 cache 数组通过；切换生态后版本清单按各自查询来源展示。71 项 Linux 定向检查、26 项 portable 子集及 Python 3.6 语法检查通过；PR 最终 CI 运行记录与发布制品由 GitHub 保留。

## 0.6.0 存储分析

实际四端扫描、中文路径、硬链接、目录下钻与分页、快照查询、50 轮页面开关及十分钟待机已执行。定向检查覆盖稀疏文件、范围外链接、权限不足、扫描期间目录变化、取消与锁释放、快照保留和窗口重建；损坏的助手输出立即终止所属通道。Windows 普通删除继续由已有回收站入口承接；本轮 C 盘回收站保持原状。

Windows 清理使用实际管理器：pip purge、npm cache clean、uv cache prune；HeadlessEdge 临时目录在核对进程引用、占用和 24 小时内修改后处理。WSL 维护入口只执行过预览；正式停机和交换文件处理留在当前会话结束后的 Windows 维护时段。

页面 DOM、主题变量与三个层次的 HTML 已由实际 Webview 采集。当前图形会话中 Electron Surface 截图挂起、非 Surface 截图为空白，PNG 使用 Edge headless 复绘已采集的 DOM 和主题；相关来源记录保存在 D 盘。

本轮空间监测发现 Windows pagefile.sys 由 20.99 GiB 增至 29.49 GiB，修改时间对应独立窗口启动期间。Ubuntu ext4.vhdx 保持 286.09 GiB，交换文件数量保持 54。C 盘清理后曾余约 21 GiB，后因分页文件扩展回落约 11 GiB；验收窗口结束后退出，分页配置继续由系统管理。

## 0.7.0

训练机84项检查通过，Python助手通过3.6语法检查。Windows原生Core经WSL桥接训练机、推理机，以及Windows／WSL实际采集均成功，Windows提交量和固定卷容量有效；WSL压力数据及承载卷余量有效。D盘中文目录中的前后扫描识别新增／删除目录。50轮容量控制器开关和50轮资源订阅开关后，存储查询、采样通道、在途请求和计时器归零。

录制定向检查覆盖时间上限、字节上限、隐藏后回收及独立输出目录；快照检查覆盖分页对比、跨根拒绝、对比导出、数量淘汰与单份超预算原因。验收使用现有日常窗口，额外Core进程在操作结束后退出，临时目录由finally清理。

交换文件清单重新核对，维护入口继续处于预览状态。普通权限的49条挂载查询返回拒绝访问，离线管理员入口保留逐项核验规则；当前WSL会话、系统VHD、分页文件策略和用户业务保持运行。停机处理后的回收量与重启验证由离线维护记录承接。

两端更新前后各十分钟采样完成，共244份；平均单核采样CPU约0.14%–0.41%。Windows可用物理内存最低481MiB，WSL后段最低约3008MiB、内核OOM终止累计0。完整记录位于D:/Wayfarer-Acceptance/v070/profile，汇总随仓库提交。资源记录根目录已设置为D:/Wayfarer-Data，修改前后核对其他设置一致。

## 离线维护修复与当前窗口复核

维护测试由真实选择／状态机和Windows临时文件组成。Windows原生11项通过，覆盖文件身份、占用、替换、junction、共享文件、现役目标重跑、部分失败、WSL重启、空状态解码以及Python→PowerShell→cmd退出码传递。实际清单只执行预览，53份约75.24GiB文件可取得独占身份，另1份已消失；目标F盘文件和WSL配置保持原状。

两端四段十分钟采样共244份，采样器平均单核CPU低于1%。资源页实际10轮开关后计数归零；Markdown预览和Codex侧栏对照后恢复原窗口。原始截图在核对后清理，数值、阶段与覆盖范围记录于PERFORMANCE.md；PR概览对照尚未覆盖。正式离线回收、80GiB目标和重启验证由更新后的Windows入口承接，当前会话继续运行。

## 0.7.1

- Node完整87项、portable42项及Windows原生Python13项通过；恢复测试覆盖离线即时返回、50轮绑定、10轮恢复及提交确认丢失的收据查询。
- 真实OpenSSH与PTY对隔离本机SSH服务器完成指纹确认、密码认证、公钥追加与免密验证，密码输出检查为0；真实账号与现有authorized_keys保持原状。入口测试位于tests/ssh_terminal_acceptance.py。
- Windows受限vmmemWSL的工作集／私有提交量通过原生PDH读取，来源及采样时间保留，60秒CPU对照见PERFORMANCE.md。CIM合并覆盖原生值优先及身份变化保留未知。
- 共享收藏迁移验证重复导入与现有名称保留，目录字段投影及资源精简保留分页、状态和原缓存；侧边栏、SSH向导及新字段在VSIX重载后生效。
- 15个已确认旧容器移除，数据卷保留；两端各十分钟内存记录在D:/Wayfarer-Acceptance/post-cleanup-20261118。WSL10GiB与Windows分页策略沿用。

## 0.8.0 多机巡检与性能报告

- 隔离 Windows VS Code 运行新旧 VSIX，真实 WSL MCP 读取两台训练机和推理机。显卡数核对为 8、8、1。确认共享挂载后两台训练机共享一份容量。断开一端并重连，另两端继续在线。
- 两条推理机到训练机链路完成双向 64 MiB 测速。取消链路任务后可再次测速。训练机到推理机复制 8 MiB 临时文件，读、写、校验三个阶段均有记录，双方文件 SHA-256 一致。
- Haru 真机 NFS／本地盘结果在同一窗口对照，检查阶段时间线、日志入口与深浅主题。真实截图及结果报告位于本机 D:/Wayfarer-Acceptance/v080。多节点报告阶段与缺项使用独立测试记录验证。旧地图等待后显式绑定到验收窗口，恢复查询。关闭资源页后，对照订阅、采集通道与在途请求均归零。

## 0.9.0 巡检组和服务器直传

- 两台训练机用 8 MiB、1 GiB 和批量小文件对照。1 GiB 直传三轮均完成。推理机仅验收 8 MiB，未占用 GPU。传输 SHA-256 核对通过。
- 在两机的临时目录注入连接中断、取消和源文件发生变化。为了等到可观察的检查点，测试接收端加入短延迟，正式传输助手使用原速度。确认 16 MiB 后中断，恢复沿同一个任务继续并校验完整文件。取消时移除暂存。源文件变化时保留源且不提交。同名跳过保留原目标，私网配置失效转 SSH 中转。
- Windows 隔离 VS Code 通过 WSL MCP 恢复已保存巡检组、共享挂载与机器对。确认两台训练机的 8 MiB 真实复制走私网直传。旧地图返回离线原因，测试客户端显式绑定后查询恢复。临时 Codex 配置测试验证只修改 Wayfarer 启动参数。

## 0.11.0 机器与作业

独立 Windows VS Code 窗口连接 Windows、Ubuntu WSL、两台训练机及一台推理机。五行机器摘要均返回在线状态；两台训练机往返各传 4 MiB 完成链路测速。临时 SSH Python 进程验证了运行、断开、重连、取消关注后仍在运行，以及进程真正退出后的独立状态。Windows 采集器分别核对存活 PID 和已不存在 PID。

一次独立传输和一次显式关联传输均按内容核对，作业详情只查到关联的那一条。既有 CPU LoRA 回放从作业详情打开；重新加载验收窗口后，stdio MCP 客户端仍能查到同一个运行与 step。Linux 完整测试覆盖 101 项；并发登记、多 rank、恢复 segment、PID 复用、延迟返回和终态使用定向用例补齐。复现入口为 scripts/verify-workloads.mjs 和 scripts/verify-workload-bindings.mjs。

## 0.12.0 · 目录地图验收

五端节点、八卡排布、750 px 宽编辑区、临时项目、归档展开、单报告直达、双机操作和 50 轮开关／隐藏采样，见 scripts/verify-surface-lifecycle.mjs。千文件对照使用 scripts/verify-directory-surface.mjs。[0.12.0 的手动登记脚本](https://github.com/jiale-li-orion/Wayfarer/blob/v0.12.0/scripts/verify-surface-actions.mjs) 通过真实进程详情登记作业，核对工作目录预填、项目归属和磁盘详情；verify-workload-bindings.mjs 检查 SSH 断开、恢复、取消关注和临时进程退出。所有实验文件与进程使用独立验收目录。

## 0.13.0 · 离线交接

关闭独立 Windows 窗口后，在训练机 2 的已登记项目中由两个生产者分别写入同一运行的模型和 profile 引用。重开后在地图上找到运行。真实 MCP 客户端按运行读取 CPU LoRA step 2 的四个 microbatch 和 profile 计算阶段，完成录制、分页读取及跨端文件导出并核对 SHA-256。录制与导出使用独立测试目录。见 scripts/verify-agent-records.py、scripts/verify-records-ui.mjs。

## 0.18.0-preview.1 · Workbench 试用

Linux 训练机 2 上，打包产物 `artifacts/workspace-map.vsix` 解包后由 `scripts/preview-smoke.mjs --root <解包目录> --bytes 4194304` 驱动：包内 `dist/host.cjs` 起 Host（ready 32 ms），包内 `dist/helpers/mcp.py` 以 `--project` 提交 4 MiB 复制并等到 `completed`，包内 `dist/workbench.cjs` 用 `/api/jobsPage` 与 `/api/job` 读到同一个 Job，目标 SHA-256 为 `85f0d32b…b868d`、与源一致、源文件保留，停 Host 后 `host.json` 与 `host.token` 都不残留。同一提交上 `python3 tests/test_mcp_host.py` 覆盖关客户端与 Host 重启后的 `operationId` 回执。Windows 装包、WSL relay 与 0.17.0 资源对照见 `docs/WORKBENCH_PREVIEW.md` 的待办项。
