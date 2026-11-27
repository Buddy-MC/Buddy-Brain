# 全局信号矩阵

本文件是信号契约的 source of truth。图、代码常量、测试必须与这里一致。

约定：

- **定向**：`send(evt, target)`，只到 target；发布方需要 `PublishAllow`，接收方不需要订阅。
- **广播**：`broadcast(evt)`，按接收方 `SubscribeAllow` 匹配；发布方需要 `PublishAllow` 且 target 为 `*`。
- **请求-响应**：`requestId` 配对；工具结果的 `requestId` 必须等于发起方 tool_call id。
- **transient**：只投递、不落库；用于流式增量/进度。
- **durable**：落库；用于消息、工具结果、生命周期。

### 多 Bot 路由键

- `Event.source` = 发送方 worker id；对 `reason.*` 来说就是 **reason worker id**（每只 Buddy 唯一），这是权威身份。
- `reason.start/end/response/text_delta/thinking_delta/interrupted` 的 payload 额外带：
  - `session_id` = `bodyId:companionId`（UI 路由键）；
  - `companion_id` = companion UUID（和游戏名/roster 对账）。
- UI 用 `session_id` 把 delta/response/task 路由到 `Map<sessionId, ChatState>`；不要用全局单例缓冲。
- 一条 SSE 流可以带所有 session 的事件；切聊天页只改 active session，不重建连接。

## 1. Runtime 事件

| 事件 | 发布方 | 目标 | 投递 | 持久化 | 用途 |
|---|---|---|---|---|---|
| `worker.input` | iface / inbox / timer / peer reason | `reason.<session>` | 定向 | durable | 人/peer/timer 输入；payload 带 `input_mode: schedule\|append\|interrupt` |
| `worker.abort` | iface（停止按钮） | `reason.<session>` | 定向 | durable | 取消当前 LLM；park pending；发 `request.cancel` |
| `worker.ready` | 每个 worker | 广播 | 广播 | durable | 能力/工具/信号声明 |
| `worker.gone` | worker 生命周期 | 广播 | 广播 | durable | 下线/能力移除 |
| `worker.discover` | 新加入 worker | 广播 | 广播 | transient | 请求现有 worker 直接回 ready |
| `request.completed` | body / library / timer / peer reason | 原 caller | 定向 | durable | 工具成功结果；`requestId` 配对 |
| `request.failed` | body / library / timer / peer reason | 原 caller | 定向 | durable | 工具失败/取消/断线；`error` 字段 |
| `request.rejected` | body / library / policy | 原 caller | 定向 | durable | 未授权/未知工具/claim 不符 |
| `request.progressed` | body | caller / iface | 定向 | transient | 长任务进度；默认不喂 LLM |
| `request.cancel` | reason（abort/recall） | body / library / timer | 定向 | durable | 取消在飞请求；body → `buddy_cancel` |
| `reason.start` | reason | 广播 | 广播 | durable | 一轮 LLM 开始 |
| `reason.end` | reason | 广播 | 广播 | durable | 一轮 LLM 结束（stop_reason） |
| `reason.response` | reason | 广播 | 广播 | durable | 本轮文本；iface 显示/决定是否 say |
| `reason.text_delta` | reason | 广播 | 广播 | transient | 流式文本增量 |
| `reason.thinking_delta` | reason | 广播 | 广播 | transient | 流式 thinking 增量 |
| `reason.interrupted` | reason | 广播 | 广播 | durable | 被 abort/input 打断；含 preserved 文本 |
| `reason.usage` | reason | 广播 | 广播 | durable | 一轮 LLM 的 token 用量；payload 带 model/input_tokens/output_tokens/total_tokens |
| `message` | reason（self-extension） | peer reason | 定向 | durable | fire-and-forget `worker.input(append)` |
| `request` | reason（self-extension） | 任意 capability | 定向 | durable | 未列入工具表的逃生调用；走 tracker |
| `context.compress` | reason（self-extension） | 自己 | 定向 | durable | 压缩 transcript；完成后 `TryReason` |
| `memory` / `skill` / `todo` | reason（self-extension，M2） | 自己 | 定向 | durable | 记忆/技能/待办工具；`request.completed` 回自己 |
| `timer.timeout` | timer | 原 caller | 定向 | durable | round 超时；reason 用 `appendInput` 处理 |
| `body.connected` / `body.disconnected` | MspLink | 广播 | 广播 | durable | MSP 连接生命周期 |
| `body.error` | MspLink | 广播 | 广播 | durable | 连接/MSP 内部错误 |
| `body.seat` | MspLink | 广播 | 广播 | durable | companion online/offline |
| `body.node` | MspLink | 广播 | 广播 | transient | peers/claims/running_tasks/main_thread_ms |
| `body.event` | MspLink | inbox | 定向/广播 | durable | `buddy.event` 归一化后的原始事件 |
| `body.inbox` | MspLink | inbox | 定向/广播 | durable | `buddy.inbox` 批次 |
| `ui.task` | body / inbox | iface | 定向/广播 | transient | 任务开始/进度/终态给 UI；payload 带 `session_id` / `companion_id` |
| `ui.state` | body / inbox | iface | 定向/广播 | transient | body state 给 UI |
| `ui.plan` | library | iface | 定向/广播 | transient | `todo` 计划给 UI |
| `ui.memory` | library | iface | 定向/广播 | transient | 记忆索引变化给 UI |
| `ui.consent` | inbox / MspLink | iface | 定向/广播 | durable | 征询通知/撤销给 UI（不能代答） |
| `ui.event` | inbox | iface | 广播 | transient | 游戏事件/owner query 给 UI；带 `session_id` / `companion_id` |
| `system.error` | runtime | 广播 | 广播 | durable | runtime 自身错误 |

## 2. MSP 信号 → runtime

MSP 的 `buddy.*` 信号由 Buddy 模组广播到每个连接；MspLink 负责过滤/路由。

| MSP 信号 | MspLink 处理 | 转成 runtime | 目标 | 备注 |
|---|---|---|---|---|
| `buddy.event` | 按 companion 路由 | `body.event` / `worker.input` | inbox / reason | 主人说话、受伤、死亡；inbox 决定 `append`/`interrupt` |
| `buddy.inbox` | 批次去重 | `body.inbox` / `worker.input` | inbox / reason | 成批渲染文本；`batch_id` 去重 |
| `buddy.task` | 任务开始 | `ui.task` | iface | state=`started`（查询报 running） |
| `buddy.task.progress` | 心跳/状态 | `request.progressed` / `ui.task` | reason(caller)/iface | `heartbeat:true` 或 `state_text`；默认不喂 LLM |
| `buddy.task.result` | 按 `task_id` 找 caller | `request.completed`/`request.failed` / `ui.task` | reason(caller)/iface | done/failed/cancelled/stalled；`stalled` 非终态 |
| `buddy.consent` | 全局广播 | `ui.consent` | iface | 只能游戏内回答；UI 只通知 |
| `buddy.consent_cleared` | 全局广播 | `ui.consent` | iface | `why` 见模组 |
| `buddy.seat` | roster 变化 | `body.seat` | 广播 | companion online/offline |
| `buddy.node` | 5s 心跳 | `body.node` | 广播 | peers/claims/running_tasks/main_thread_ms |
| `buddy.error` | 节点错误 | `body.error` | 广播 | kind/message |

## 3. 关键配对

| 发起 | 请求事件 | 结果事件 | 配对键 |
|---|---|---|---|
| reason → body | `lua` / `say` / `state` | `request.completed/failed/rejected` | `requestId` = tool_call id |
| reason → body | `request.cancel` | 后续 `request.completed/failed`（late/parked） | `requestId` = tool_call id |
| reason → library | `memory` / `skill` / `todo` | `request.completed/failed` | `requestId` |
| reason → timer | `timeout` / `remind` / `interval` | 立即 `request.completed`；之后 `timer.timeout` / `worker.input` | `requestId` / caller |
| reason → peer reason | `message` | 无（fire-and-forget） | 无 |
| reason → peer capability | `request` | `request.completed/failed/rejected` | `requestId` |
| iface → reason | `worker.input` / `worker.abort` | 无（abort 后 reason 自行广播） | 无 |
| inbox → reason | `worker.input` | 无 | 无 |
| body ↔ MSP | `buddy_do` / `buddy_call` | task signals / `buddy.task.result` | `task_id`（内部）+ `requestId`（外部） |

## 4. 禁止

- 任何 reason worker 直接订阅 `buddy.**`；原始 MSP 信号只进 MspLink/inbox。
- 任何 `worker.input` 广播到所有 reason；必须带 target。
- 共享 body worker 不校验 `caller=claim owner` 就替任何 companion 调工具。
- 用第二个 `tool_result` 回答同一个 call id；late result 必须写成 user 消息。
- 工具结果不带原 `requestId`/`traceId`。
- 在 reason 持有 processing guard 时 `await`。
