# 推理运行记录

生产端写 version 1 运行记录，Wayfarer 从地图和 MCP 共用同一读取路径。一次用户操作一个 runId。会话索引的 profile 文件可声明 `slot: "latest"`，新文件替换该会话同一位置的旧引用。归档文件按各自 runId 读取。

概要可选 `inference`，包含 requests、outputTokens、bodyMs、uiFirstTextMs、uiTotalMs、会话配置和资源峰值。未采到的值省略。detailCount 为已保存的请求行数，dropped 为丢弃计数。每 100 行写一个同目录 JSON 数组，文件名从 requests-00000.json 开始。先原子发布请求页，再发布 profile.json。

`map_runProfile({ref})` 返回概要。用 `map_runProfile({ref,view:"requests",offset:0,limit:100})` 获取请求；后续调用使用 next。客户端请求的 queueMs 是父片段排队耗时，offsetMs 相对该请求生产者启动。槽位来源、请求起止和采样时钟由生产端标注。各节点的墙钟时间和并行请求累计时间分别呈现。

侧边栏读取 UI 宿主 globalStorage 的 inference-services.json。每条登记包含 id、name、root（端点与绝对路径），以及可选的 baselines（label 与 ref）。生产者完成后原子更新 root/latest.json 的 runId，运行概要位于 root/runs/<runId>/profile.json。map_inferenceServices 省略 id 返回服务目录，指定 id 返回可直接交给 map_runProfile 的引用。

Agent 通过现有项目登记与离线索引发现记录。运行报告页按需读取选中的请求分页。
