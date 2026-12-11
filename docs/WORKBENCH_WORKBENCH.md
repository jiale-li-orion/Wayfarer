# Workbench：最小机器与作业视图

PR 4 让同一次传输在两个界面里是同一个作业。页面自己没有任何队列，它只读 Host。

## 入口与权限

三种启动方式，都只绑 `127.0.0.1`：

```
node dist/workbench.cjs --storage <dir> --map-id <id> [--endpoints <json>] [--port <n>]
```

- VS Code 试用模式：命令 `Workspace Map: 打开 Workbench`，用**独立连接**（`client: "workbench"`）接同一张地图；
- 独立进程：`dist/workbench.cjs`，stdout 打一行 `{ready:{url,token,mapId,pid,host}}`；
- 页面访问需要会话令牌（`?t=` 或 `HttpOnly` cookie），`Origin` 必须是本机；令牌不匹配一律 401。

请求只能走 `/api` 的白名单：`host / machines / snapshot / jobs / jobsPage / job / jobControl / operation / list / stat / read`。白名单外返回 403，绕过页面直接打 Host 的入口不存在。

## 页面

- 左栏机器卡：`id / name / kind / online / updated / cpu / memory`，取 Host 的 `systemResources(trends:false)`；
- 中栏作业表：`jobsPage` 分页（`limit` 默认 50），每行 `kind / state / 进度`，并订阅 `job` 事件增量刷新；
- 右栏详情：`job(fields:[summary,errors,logs])`，展示失败原因与最近 20 行日志，暂停／继续／取消直接 `jobControl`（自带 `operationId`，与窗口提交走同一个 Jobs 队列）；
- 页面只把镜头以外的选择记在 `localStorage`（筛选、选中作业），其余每次都从 Host 读；刷新后能回到上次看的作业，但拿不到本地缓存的作业快照。

## 采样与释放

`machines` 只在**至少一个页面连着**时才真正采样：没有 `EventSource` 连接时直接返回空数组，`stats().samples` 不增长。页面关闭时 `close` 事件解除订阅并断开该连接，对应 Host 侧只有一条客户端连接消失，作业继续跑。

## 证据

`tests/workbench.test.ts`（训练机 2 实跑）：

1. 无令牌访问 `/` 返回 401，带令牌返回含「Workbench / 作业」面板的 HTML；
2. `machines` 返回机器卡字段（`id`、`name`），采样计数随页面连接增长；
3. 用窗口侧通道提交 2 MiB 复制，`jobsPage` 立刻能看到同一 Job ID；页面 `jobControl` 暂停→继续后作业仍以 `completed` 结束，`operation` 用 `operationId` 读到同一回执；
4. 白名单外方法（`endpointControl`）返回 403；
5. 断开页面后 `machines` 返回空数组且 `samples` 不再增长，`rejected` 记到非零。

## 下一步

PR 5 把 relay 与 Agent 配置接到同一 Host；机器详情（进程、GPU 趋势、容量下钻）与项目环境留给后续 PR 7/8。Windows 实机仍需核对：`openExternal` 打开默认浏览器、多个页面同时打开时的采样次数、页面关闭后 Host 的 `hostIdleMs` 退出。
