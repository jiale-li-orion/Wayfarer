# 示例 PR：共享宿主退出后接续读取

以 Wayfarer #26 已合并的变更说明如何填写贡献材料。用例与源码路径以公开主线和 [审计](../../docs/engineering/00-project-audit.md) 为依据。本例的历史评审发生在 v0.4 门禁建立前。

## Stack Overview

Codex/dsh 标准 IO MCP → Wayfarer 本地客户端 → VS Code 窗口 relay → Core。他人接续读取依赖可运行窗口，写任务 receipt 归原持久作业。

## Motivation

固定旧地图 ID 时，关掉该窗口可导致目录和端点列表无法读取，即使另一窗口在线。多 Agent 应能使用同一个可用宿主。

## Reproduction

固定旧配置，在临时 relay 中关闭最早在线宿主，检查两个独立客户端的端点查询。从对应提交执行 `python3 tests/test_shared_host.py`。操作回执与磁盘命令走 `node --import tsx --test tests/resume.test.ts`。

## Changed Code & Invasiveness

默认模式自动共享并切换可用宿主。读请求可以接续，先前受理的有副作用操作用原回执核对。涉及客户端会话归属与进程生命周期。

## Function Removal Audit

界面移除强制绑定窗口的步骤。原显式会话参数仍由 helper 解析；检查 `helpers/mcp.py` 和旧接入说明。MCP 工具行为依赖连接模式，相关兼容从原配置入口验证。

## Architecture Diagram & Critical Path

旧路径：客户端 → 固定窗口 → 原窗口关闭后等待。新路径：客户端 → 在线共享窗口 → 宿主退出后重新发现 → 恢复只读查询。接单成功后响应丢失：独立读原 job/operation 回执，再用真实临时目录核对结果。

## Validation & Evidence

- 已有 relay 用例覆盖两个会话共享、关闭后接续、坏状态后恢复；写操作后等待回执与重入的判据来自实际目录和 journal 用例。
- #26 的 Linux、Windows 检查通过，正式 v0.16.0 发布包已核验摘要。评审依据见 [PR #26](https://github.com/jiale-li-orion/Wayfarer/pull/26) 和 [审计记录](../../docs/engineering/00-project-audit.md)。
- 这个测试范围支持切换与回执语义。长期调度公平、容量 P99 按后续 workload 评估。
