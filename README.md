# @local/memory-files

统一管理记忆文件（AGENTS.md）名称-路径列表，同时提供：

- **对话记忆覆盖**：输入栏「记忆」下拉，选择某个条目后替代本会话默认自动注入的 AGENTS.md；「默认 AGENTS.md」走原生流程。
- **子代理记忆工具** `subagent_memory`：启动全新子代理时指定它的 AGENTS.md 记忆文件，并支持 provider/model 路由。
- **统一配置页**：插件详情页（`plugins.bundle.config`）和设置页面「记忆文件」（`settings.section`）共用同一表单。

## 配置字段

所有配置都在 profile 的 `cordis.patch.yml` 中 `memory-files` 项下：

| 字段 | 说明 | 默认 |
| --- | --- | --- |
| `entries` | `[{name, path}]` 名称-路径对列表；路径支持绝对路径、相对会话工作区路径、`~/` | `[]` |
| `default` | 对话默认使用的条目名；空串 = 不覆盖，走默认 AGENTS.md | `''` |
| `allowModelMemory` | 是否允许模型在 `subagent_memory` 中自选记忆（`memory` 必填） | `true` |
| `modelMemories` | `provider/model` → 条目名或路径；关闭自选时按子代理最终模型路由查表 | `{}` |
| `defaultMemory` | 映射未命中时的兜底记忆（条目名或路径），可留空 | `''` |
| `maxBytes` | 子代理记忆文件字节上限 | `65536` |

`modelMemories`、`defaultMemory` 以及工具参数的 `memory` 都**先按 `entries` 的名称为准**，匹配不到再按路径解析。对话输入栏的下拉只列出 `entries` 中的条目。

## 对话覆盖的工作方式

- 插件在最外层（`prepend: true`）监听 `agent/pre-step`，在官方 `agent-instructions` 注入完成之后，过滤掉它产生的消息，改为注入所选记忆文件（同样以 `source.kind = 'agent-instructions'` 标记并防重复）。
- 选择「默认 AGENTS.md」或未配置/文件不存在/读取失败时，原样保留官方注入，不破坏默认行为。
- 选择按会话记录在内存（`sessionId → 条目名`）；重载/重启后回到 `default`。

## 子代理记忆的工作方式

- `subagent_memory` 参数：`description`、`prompt`、`name?`、`memory?`（`allowModelMemory: true` 时必填）、`provider?`、`model?`、`reasoning_effort?`、`agent_preset?`。
- `allowModelMemory: false` 时模型不能传 `memory`；插件用子代理最终的 `provider/model` 依次查 `modelMemories`、`defaultMemory`，都没有则报错。
- 读取文件后作为子代理第一条消息的 `<memory file="...">` 前缀，任务正文附后；支持 `agent_preset: 'bare'` 绕过工作区 AGENTS.md 链（`preset-bare` 由本插件 bundle patch 提供，默认不加载任何 AGENTS.md）。
- 返回 `{ name }`，结果通过后续完成通知回传。

## HTTP 路由（仅本机同源）

- `GET /api/memory-files/config` → 当前配置与 `editable`；`POST` 同一路径保存（经 `configEditor` 写回 profile 并触发重载）。
- `GET /api/memory-files/state?sessionId=...` → 条目、存在性检查、当前会话生效项。
- `POST /api/memory-files/select` `{sessionId, name}` → 设置本会话选择，`name` 为空表示默认 AGENTS.md。

## 界面

- 对话输入栏「记忆」下拉。
- 插件管理里本插件详情页底部的配置区（`plugins.bundle.config`，key = `@local/memory-files`）。
- 设置页「记忆文件」分区。
- 配置保存后触发 `memory-files:config-changed` 事件，输入栏下拉立即重拉状态。
