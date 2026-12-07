# 架构验证

侧栏或项目详情打开「架构验证」。先看旧路径、新路径和契约，再打开该契约的证据、执行轮次或反例。源码按钮跳当前工作区的文件和行，证据版本提示用于识别历史结论。未提交改动会显示在页面。

从「诊断与接入 → 接入 Testing Skill」将 VSIX 内的 skill 装入所选 Codex 环境。命令显示 Architecture Thinking 的发现状态。已有相同包可重复使用；版本冲突会报告对应环境。两份 skill 按任务交接，Architecture Thinking 沿用现有安装。

## 项目中的记录

- [验证记录](../.wayfarer/verification.json) 使用 version 1。before 和 after 是有序路径。contracts 中的 id 在项目内稳定，关联 behavior、failure、oracle、source 和 evidence。源码与复现使用项目相对路径，line 可省略。
- 证据 kind 分为 design、source、isolated、live，verdict 及 summary 记录结论与适用性，可引用 commit、source 或 jobId。
- 契约可附 measurement，写明基线与候选配置、changedConditions、attribution 和 buckets。每个分桶记录两边的比例与样本数。
- rounds 关联契约，记预算、发现、下一步或停止理由。counterexamples 保存最短复现引用。可并行推进多个契约，发现与运行事实按实际来源保留。
- `.testing-skill.toml` 定义命令、时限与层级。执行预览显示实际项目根、端点和 argv。界面确认后，由 Wayfarer 的作业执行各步骤。配置、验证记录或提交版本在确认与运行之间变化时重新预览。取消与断线保留当前结果和回执，后续执行新建计划。
- 测试文件审查列出相对 origin/main 分叉点的测试变动、当前工作区变动和生成目录候选。使用结果定位归属与重复行为。文件清理依据契约、历史和真实检出能力，并沿用项目的版本控制。

## MCP

`map_testingInspect({ref})` 读取项目概况。指定 `view:"contract", id` 查看契约详情，指定 `view:"audit"` 审查测试改动。沿 next 查询后续页。`map_testingPlan({ref, tier, contract?, round?})` 预览配置。执行结果通过 `map_job` 读取，操作回执通过 `map_operation` 核对。性能与模型证据直接使用已有运行记录工具。
