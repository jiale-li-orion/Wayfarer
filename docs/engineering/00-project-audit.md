# Testing Skill v0.4 项目审计

2026-12-09。主线取 GitHub `main` 的 `79bdfea1f75998b70b19beb3e21f376be315ce30`。只读追踪 inference-service 采用本机 `c4734f4f8aabd1ed892dcaaa1cb8f9a3d03ad214` 的源码。下列检查用于建立基线与划定变更，供 [v0.4 设计评审](01-v0.4-design.md) 使用。

## 分支和未提交变更

| 来源 | 实际状态 |
|---|---|
| Wayfarer 主线 | PR #27 已合并，仓库版本 0.17.0。Linux 和 Windows PR 检查通过。GitHub Latest Release 在审计时为 v0.16.0，本机已有 0.17.0 VSIX。 |
| 远端 `feat/testing-skill-integration` | `46af95b70949e75187a639b3af1efcdd466677ad`，已被 #27 纳入主线。 |
| 原训练机工作树 | `/data/users/lijiale/worktrees/wayfarer-testing-skill` 仍在 `ff9f087`，相对同步后的 `origin/main` 落后 9 个提交。本轮只更新了共享远端引用。 |
| 6 个已修改文件 | `.github/workflows/check.yml`、`.gitignore`、`.vscodeignore`、`AGENTS.md`、`package.json`、`package-lock.json`。无已暂存改动。 |
| 23 个未跟踪文件 | `.agents/skills/testing-skill/` 20 个文件（主入口、manifest、12 篇参考、2 个 eval、4 个 tooling 文件），以及 `.testing-skill.json`、`stryker.pressure.config.mjs`、`tests/pressure.property.test.ts`。 |
| 已忽略的生成物与依赖 | `.testing-skill/`、`artifacts/`、`dist/`、`node_modules/`、`reports/` 和 Python 字节码。Stryker HTML/JSON 属于任务产生的证据。 |

在独立快照上重放原工作树的 tracked 补丁及 23 个文件，测试后逐文件比对 SHA-256 与原目录一致。对主线做 `git apply --check`，确认 workflow、ignore、AGENTS 和 package 文件存在实际冲突。后续基于 `79bdfea` 逐项引入原型中的工具测试、评测路由和有实际检出能力的断言；依赖锁只用项目 npm 重新生成。原工作树作为原型来源继续保留。评审提交从同一主线开独立干净分支，无需重写旧分支。

## 两份 v0.3 的能力与证据

| 边界 | 合并主线 | 原工作树快照 |
|---|---|---|
| Skill 与配置 | `skills/testing-skill`，含按需路由；Wayfarer 与参考 Python runner 使用 `.testing-skill.toml`。 | `.agents/skills/testing-skill`，含来源追溯、Benchmark 有效性、流式与并发；Node ESM runner 使用 `.testing-skill.json`。 |
| 执行与结果 | UI 确认，调用 Core/Jobs 执行端点命令，保留计划指纹、步骤、回执和日志。MCP 暴露 `map_testingInspect`、`map_testingPlan`。 | `detect → doctor → plan → run --dry-run → run` 以及 `install-plan`。Node 运行器有隔离 fixture 与失败退出测试；报告落在 `.testing-skill/reports/`。 |
| 本轮已复现 | Node v22.23.2；类型检查、**114/114**、Python skill 校验与 VSIX 构建通过。按主线 TOML 盘点并预览。 | Node v22.23.2；Detect、Doctor、PR 计划、dry-run、类型检查、**17/17** tooling、**15/15** pressure、**123/123** 全量回归通过。Tool Doctor 在该快照环境发现 7/16 种工具。 |
| PBT 与 Mutation | 沿用已有确定性回归，主线 package 目前无 pressure 的新增 PBT/Stryker 依赖。 | fast-check 4.11、Stryker 10.1.1 已上锁。针对 `src/shared/pressure.ts` 实跑 59 killed、1 survived、1 compile error；有效变异检出率 98.33%。幸存变异是局部数组初始化替换，现有证据尚未证明在所有输入域等价。结果适用于该文件，不能外推到调度、传输或 A7/S20。 |
| 构建边界 | 清洁主线 VSIX 元数据指向 `79bdfea`；82 个 ZIP 条目，其中 33 个 skill 文件（含 eval 资料）。实查无 node_modules、mutation 报告或 Stryker 配置。 | 原型的 ignore 规则排除 `.agents/`、原型 JSON 配置、报告和 mutation 配置。独立复建的原型 VSIX 有 46 个 ZIP 条目，未打入 skill 或开发报告。这份开发中的 skill 与主线的安装策略需要在设计中合并。 |

现役 CI 真正执行的是推送到 main 和 PR 时的 Linux/Windows 检查。Linux 运行 typecheck、Python skill 校验、全量测试和打包；Windows 运行 typecheck、portable 和打包。Release 由标签触发，使用 Linux 重新构建并发布。当前主线未受分支保护，未查询到适用于 main 的规则集，仓库内没有贡献证据硬门禁。原型新增的 `test:tooling` 仍属于未提交 workflow 改动。

## 29 条 Skill Eval

原型 `evals/prompts.csv` 的 T01–T29 齐全，24 个应触发、5 个应直接处理的例子。29 个 ID 和 prompt 唯一，标签符合格式。主线是 20 条上游 prompt 加 6 份带预期行动的路由案例，这两组目前没有同一身份体系。

本轮用 `codex-cli 0.166.0` 请求 `gpt-6.2-sol`，给一批 29 条 prompt 与原型 frontmatter，隐藏标签并要求逐 ID 输出布尔判定。实际只收到最终分类输出，匹配 **28/29**。唯一漏判 **T16**「检查当前仓库已经安装的工具，不要重复安装或迁移 Jest/Vitest」。阳性命中 23/24，阴性命中 5/5。这个基线量的是**给定描述的入口选择**。它未测技能从真实 Codex 会话加载后选了哪些 reference、调用了哪些 MCP，也未测过 rubric 中的行为质量。原型 manifest 的行为评测状态在审计前是未运行。后续以单条无前序提示的真实会话复测，T16 保留为高价值路由反例。

### 三个真实会话的路由复核

另在本机已安装的 v0.3 技能上，用固定 Codex CLI 0.166.0、三个独立只读项目复核：T16 盘点声明与安装状态，但未读取技能；T17 的概念说明正确直接处理；T03 实际读取 SKILL.md 与文件治理、审查门禁两份资料，并发现弱断言会放过重复完成。证据在交付目录的 `evidence/native-skill-routing.json`。该三条复核能说明当前缺口，但覆盖范围与 29 条描述分类不同。v0.4 的首个改进目标是将「盘点测试工具」写进入口和工具路由，再重放 T16 与两类对照。

## 来源与 Casebook 对照

原始资料只在本机阅读。复核以标题、物理行和文件哈希定位；原型 `references/11-source-provenance.md` 的 903 行是另一种渲染口径，应补上锚点来源。

| 主题 | 对照到的原始资料 | 对 v0.4 的约束 |
|---|---|---|
| FAKE / SSE | 《字节抖音大模型测开-一面pre.md》1、115、164–194 行。固定内容与故障时序，观测流消费与状态。 | 以事件屏障控制生命周期；浏览器效果和解析层规则分别断言。 |
| SuperSenseDoctor / 分层契约 | 同一文件 313–330、507、597–680、756 行。确定性与语义层使用不同 Oracle；206/213 属于原报告口径。 | 记录独立判据与逐项分母，不从用例数反推 criterion 分解。Mock 结果只覆盖编排。 |
| OpenViking #4504 | 同一文件 885–946 行；《实习候选与梦中情岗.md》831、841 行附近。重试机会和前台阻塞成本有独立口径。 | 明确四种预算，检查 durable state 以及服务端是否真实收到。旧比较是面试材料所述，未作为本轮性能复测。 |
| Agent Memory 归因 | 《字节抖音大模型测开-一面pre.md》1017–1025 行。 | 冻结答案 prompt 等关键条件，标明不可解样例与分桶分母。 |
| 去重与反例留存 | 《大模型测试方法论.md》82、96、153、215 行，以及用户本轮提供的 9 月复盘。 | 以独有故障检出能力筛选测试，按版本关联实际副作用。 |

原始《一面pre》物理 1078 行，SHA-256 `72709cc6470194e94905c19547291f662e108b69cb80dba17e43456495dfef80`。《大模型测试方法论》SHA-256 `08ccdc5f1ea55370fcc93129000a3cad1cad2adf7fa8157437df653c905ad04e`。未在所查求职目录找到单独的 `20260922-104355` 原始逐字稿。本次以用户贴出的复盘确认思想边界；面试案例口径以能直接核对的原笔记为准。

## 三类实证的代码归属

- **A7/S20** 位于公司 inference-service。A7 在 Node binding 的 `algorithms/a7-fusion/src/a7_fusion/deployment.py` 和 Actor 的 `runtime.py` 两处请求 `configuration(..., verify_contents=True)`。这是重复内容验证的源码线索。S20 在 Node 的 `runtime/node/s20_binding.py:67` 有逐文件校验。Actor 已有 `algorithms/s20/src/s20/resident_assets.py:135` 的 `fs-verity` 复用与内容重读两条分支，`verify_release()` 也合并了同一次扫验中重叠的读取。生产文件系统的实配、Node 到 Actor 的重复读取，以及 native/vLLM/dflash 各分支的读取次数仍待实测。另有 `runtime/releases/local.py` 的 `LocalCatalog.get()` 在实际调用时重新执行 `signature()` 和 `code_version()`，后者遍历代码与算法目录。它与模型权重校验是两个开销来源。
- **调度** 的 Wayfarer 入口是 `src/core/jobs.ts`。目前有 per-kind 活跃并发上限与路径互斥、持久收据、重启流程。静态追踪仍然看到 `pump` 遍历活跃记录、跳过冲突任务的方式，无法凭此判断容量曲线、公平性或单端点关停行为。Inference Actor Runtime 属于 inference-service，保留各自运行时所有权。
- **传输与持久化** 位于 `src/core/transfer.ts`、Jobs journal 和 Native/SSH 适配器。现有 resume/transport 回归覆盖确认丢失、同操作重入、重连、源变化、临时文件清理及提交确认边界。P99、内存与 IO 在故障混合负载下还需要基准。

### 补充复验：A7/S20 现有判据

使用 inference-service 固定提交 `c4734f4` 的干净临时副本运行 `python3 -m unittest -v tests.runtime.test_a7_model_binding tests.runtime.test_s20_model_binding tests.runtime.test_s20_asset_reuse`，**30/30 通过**。首次受沙箱回环 socket 限制，允许测试夹具绑定本机随机端口后通过。使用真实临时文件和假 Actor，覆盖清单成员匹配、权重内容变化、同大小同 mtime 替换、读取途中修改、release 变化与旧证明、证明缺失时重新读取。已有 `assetBytesHashedAtLoad`、`hashed_files`、`hashed_bytes`、`verity_reused_files`，后续可作跨层计数依据。

内核摘要在该测试中由 fixture 替代。该证据只验证可复用的程序契约，真实 GPU 加载、生产盘的 fs-verity 实配与启动或热请求性能都尚待核验。复验结果与原始日志见本轮验收的 `evidence/artifact-binding-baseline.log`。

审计通过条件是基线可重建、用户改动可保留、所有未验证假设显式可查。v0.4 设计批准与后续实证见 [01-v0.4-design.md](01-v0.4-design.md)。


## 详细稿引用的本轮回归

在同一 Wayfarer 基线重跑 `python3 tests/test_shared_host.py`（1 项通过）与 `node --import tsx --test tests/resume.test.ts tests/transport.test.ts`（15 项通过）。测试覆盖示例里引用的共享宿主切换、回执/恢复、传输通道隔离、提交与资源清理行为。交付目录的 `evidence/detailed-review/` 保留日志。两套规范和五个模块共 18 份评审文档已检查本地交叉链接、入口、七个 PR 章节、九个 CLI 阶段及十项验收行。

## 审计命令

- 主线：`npm ci --prefer-offline --no-audit --no-fund`、`python3 scripts/validate-testing-skill.py`、`npm run typecheck`、`npm test`、`npm run package`。
- 原型：相同 lockfile 安装，使用 `node .agents/skills/testing-skill/tooling/scripts/testing.mjs` 执行 `detect --json`、`doctor --json`、`plan --tier pr`、`run --tier pr --dry-run`，随后执行 `npm run typecheck`、`npm run test:tooling`、`npm run test:pressure`、`npm run test:mutation`、`npm test` 与 `npm run package`。各步骤在隔离快照完成。
- 评测：以 29 条 prompt 及 frontmatter 为冻结输入，运行 `codex exec --ignore-user-config --skip-git-repo-check --ephemeral --sandbox read-only -m gpt-6.2-sol --json`，将 ID 对齐后与人工标签逐项比较。摘要只保留结果与可重算数据。
