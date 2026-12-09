# 验证门禁

日常开发先运行 `npm run typecheck`、`npm test` 和 `npm run testing -- doctor`。GitHub PR 执行 Linux／Windows 构建、对应的测试和证据检查。夜间作业增加固定种子的 5,000 轮属性测试、Mutation、故障回归和容量扫测。标签提交先通过证据检查并验证已在主分支历史内，再运行平台与负载作业。发布复用同一次流水线的 Linux VSIX，上传前复核包内提交、版本、大小和 SHA-256。

## PR

按 [PR 模板](../../.github/PULL_REQUEST_TEMPLATE.md) 填七项，复现段提供命令或编号步骤。正文加一行 `Evidence index: docs/engineering/<change>-evidence.json`。该 JSON 引用 Git 记录的文件。报告写实际命令、执行环境、版本、结果和未覆盖的场景。大体积原始材料放在归属明确的附件，使用这些版本化报告给出可核对的索引。

| 字段 | 值 |
| --- | --- |
| `candidate` | 被验证的完整提交 SHA，后续可以单独补结果和说明 |
| `test`、`benchmark`、`architecture`、`criticalPath` | 各为 `{"path":"docs/engineering/…","sha256":"…"}` |
| `design` | 核心变更需要 `{"path":"docs/engineering/…","commit":"…"}`，设计先独立提交 |
| `baseline`、`beforeProfile`、`afterProfile`、`performanceReport` | 性能变更的基线提交和前后证据。Profile 采用实际采样文件 |
| `coreRefactor`、`performance` | 路径规则之外的核心重构或性能主张，主动填 `true` |

证据文件保持为正常 Git 文件，位于 `docs/engineering/` 或 `testing/reports/`。用 `sha256sum` 对提交字节计算摘要。核心设计批准使用独立的仓库维护者 GitHub Review，在批准正文单独写一行 `Design-commit: <完整设计 SHA>`。设计内容变更后重新提交审核。检查校验记录和提交关系，评审者核对行为与证据。

## Nightly 和 Release

在 Actions 中运行 **Engineering workload** 可手动执行与夜间相同的隔离负载。输出包括回归日志、Mutation 报告、队列报告、CPU Profile 及 1／2／4／8／16／32 并发样本。报告中的 160 个复制请求为本轮本地端点的短基准，线上容量须另测。

发布提交包含 `docs/engineering/release-evidence.json`。填 `version`、`candidate`、`capacityPerformance` 和 `liveAcceptance`。后两项沿用路径与摘要形式。 `cases` 包含 `a7-s20`、`scheduler`、`transfer-persistence` 三份报告，每项有路径、摘要及 `outcome: "pass"`。待验案例使用 `outcome: "pending"` 记录具体缺项。先刷新 `origin/main`，运行下列检查，再为通过验收的主分支提交创建标签。

```sh
python3 scripts/check-engineering.py release \
  --head "$(git rev-parse HEAD)" --main "$(git rev-parse origin/main)" --tag v0.17.0
```

仓库维护者在 GitHub 保护规则中将 **Engineering evidence** 和平台构建设为必需检查，并核对一次缺材料 PR 的实际拒绝结果。动作本身使用只读权限，发布上传单独使用写权限。

