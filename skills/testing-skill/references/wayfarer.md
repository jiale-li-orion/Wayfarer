# Wayfarer 接入

1. 用 `map_projects`、`map_inspect` 选择实际端点和项目目录。打开「架构验证」可看相同记录。
2. `map_testingInspect({ref})` 返回概要；`view:"contract",id:"…"` 返回一项独立判据、证据、轮次和反例；`view:"audit"` 返回分支与工作区中的测试文件改动。用返回的 `next` 分页。
3. 用 `map_testingPlan({ref,tier:"smoke",contract:"…",round:"…"})` 预览项目配置。契约和轮次可省略。设计评审直接使用契约与源码。要执行时，从视图用同一层级、契约和轮次预览并确认。
4. 通过 `map_job` 读取结果、状态和分页日志。遇到断连，通过 `map_operation` 核对原回执。性能或模型证据分别沿用 `map_runProfile`、`map_modelAnalysis`。

项目的 `.wayfarer/verification.json` 由项目与 Agent 共同维护，可链接现有 ARCHITECTURE 和 STATE。架构人员写行为契约与观测边界，测试人员补失败族、独立判据和每轮发现。执行原始结果保存在 Wayfarer 作业记录，验证记录只引用相应工作区的 job ID。对照格式见 Wayfarer 仓库的测试集成说明。

包内原 runner 与工具目录可用于查可用方式和复用项目配置。Wayfarer 执行时使用端点作业系统，按同一 TOML 中的 argv、顺序和超时运行。计划和执行记录分开保存。
