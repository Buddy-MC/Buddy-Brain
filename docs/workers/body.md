# body worker（MspLink + BodyFacade）

> 图：[`body.mmd`](body.mmd) · [`body.svg`](body.svg) · [`body.png`](body.png)  
> 时序：[`body.sequence.mmd`](body.sequence.mmd) · [`body.sequence.svg`](body.sequence.svg) · [`body.sequence.png`](body.sequence.png)  
> 信号矩阵：[`signals.md`](signals.md)

## 职责

把总线上的工具事件翻译成 MSP 调用，把 MSP 的 task 信号翻译回 `request.*`；**不推理、不建 transcript**。

- **`MspLink`**：每个 MSP endpoint 一个。连接/发现/claim/工具表/信号路由/重连。
- **`BodyFacade`**：每只 Buddy 一个。只处理自己的 companion；claim owner 校验；`task_id ↔ caller/RequestId`。

## 组成

```
MspLink (endpoint)
├─ MSPNode (TCP, node_id=buddy-brain)
├─ ClaimTable: companion -> ownerWorkerId
├─ ToolCatalog: lua / skill / todo / memory / MCP
├─ SignalRouter: buddy.* -> BodyFacade by companion
└─ Reconnect supervisor (backoff)

BodyFacade (per Buddy)
├─ companionId, ownerWorkerId
├─ TaskMap: task_id -> {callerWorkerId, requestId, traceId, startedAt, state}
├─ OrphanBuffer: task.result/progress before task_id is known (short TTL)
└─ tool handlers: lua / say / state
```

## 生命周期

1. `MspLink.start()`：`MSPNode` 连接/发现 `buddy`；`buddy_list`；`buddy_tools`。
2. `buddy.seat(online, companion)`：创建/恢复 `BodyFacade`；`buddy_claim(companion, token)`；claim 成功才对外宣告能力。
3. `buddy.seat(offline, companion)`：停止 facade；释放 claim；所有未决 task 标记 interrupted。
4. `MspLink` 断线：指数退避重连；重连后重新 `buddy_list` / `buddy_claim` / `buddy_tools`；旧 task 不恢复（MSP 无 resume）。
5. `stop()`：取消所有 task；释放 claim；关闭 MSPNode。

## 入站事件

| 事件 | 来源 | 投递 | 处理 |
|---|---|---|---|
| `lua` | reason | 定向 | 校验 `evt.source == ownerWorkerId`；`buddy_do(companion, "lua", {code})`；TaskMap 登记；回 `request.completed/failed` |
| `say` | reason | 定向 | 校验 owner；`buddy_call(companion, "say", {text})`；立即回 `request.completed` |
| `state` | reason | 定向 | 校验 owner；`buddy_call(companion, "state", {})`；立即回 `request.completed` |
| `request.cancel` | reason / iface | 定向 | TaskMap 查 `requestId` → `buddy_cancel(task_id)`；不删除映射，等 task.result |
| `worker.gone` | reason | 广播 | 释放该 facade 的 claim、停止 facade（reason 已下线） |
| `request.progressed` | 任何人 | 定向 | 忽略（body 不消费） |
| `buddy.*` | MSP | 广播 | 由 MspLink 的 SignalRouter 处理，不进 BodyFacade 的事件循环 |

> `worker.input` 不直接进 body；owner 的人类输入由 inbox/iface 送给 reason。

## 出站事件

| 事件 | 目标 | 投递 | 触发 |
|---|---|---|---|
| `request.completed` | 原 caller | 定向 | task `done`；fast tool 成功 |
| `request.failed` | 原 caller | 定向 | task `failed`/`cancelled`/断线；fast tool 失败；MSP 错误 |
| `request.rejected` | 原 caller | 定向 | 非 claim owner；未知工具；未连接 |
| `request.progressed` | 原 caller / iface | 定向 | `buddy.task.progress`；transient；默认不喂 LLM |
| `body.connected` / `body.disconnected` | 广播 | 广播 | MspLink 连接状态 |
| `body.error` | 广播 | 广播 | MSP/连接错误 |
| `body.seat` | 广播 | 广播 | `buddy.seat` |
| `body.node` | 广播 | 广播 | `buddy.node` 心跳 |
| `body.event` / `body.inbox` | inbox | 定向/广播 | `buddy.event` / `buddy.inbox` |
| `ui.task` | iface | 定向/广播 | task started/progress/result；payload 带 `session_id` / `companion_id` |
| `worker.ready` | 广播 | 广播 | claim 成功后宣告 `lua`/`say`/`state` |

## MSP 调用

| 场景 | 工具 | 说明 |
|---|---|---|
| 连接/重连 | `buddy_list` | 发现 companion；refresh roster |
| 领取 | `buddy_claim` | 带 `claim_token`（M0 空）；失败不驱动 |
| 释放 | `buddy_release` | 停止/seat offline；`cancel_on_release` 会取消任务 |
| 工具表 | `buddy_tools` | `lua`/`skill`/`todo`/`memory`/MCP |
| 快速工具 | `buddy_call` | `say`/`state`；最多 `sync_wait_ms`（4s） |
| 长任务 | `buddy_do` | `lua`；立即回 `{task_id,state:"queued"}` |
| 查询 | `buddy_task` / `buddy_tasks` | 仅用于对账/恢复；不用于正常结果 |
| 取消 | `buddy_cancel` | `request.cancel` / abort / stop |
| 状态 | `buddy_state` | `state` 工具 |

**不用 `buddy_call` 跑 `lua`**：4s 后会返回 running 快照，误以为完成。

## 状态

### MspLink

| 字段 | 说明 |
|---|---|
| `endpoint` | `{host, port, nodeId}` |
| `connection` | `disconnected / connecting / connected` |
| `claims` | `companion -> ownerWorkerId` |
| `toolCatalog` | `buddy_tools` 结果 |
| `lastSignalAt` | 看门狗；超过阈值重连 |
| `backoff` | 500ms → 15s |

### BodyFacade

| 字段 | 说明 |
|---|---|
| `companionId` | UUID；路由键 |
| `ownerWorkerId` | claim owner 的 reason worker id |
| `tasks` | `task_id -> {callerWorkerId, requestId, traceId, startedAt, state}` |
| `orphan` | 早到的 `task.result/progress`（5s TTL） |

## 错误 / 取消 / 超时 / 断线

- **非 owner 调用**：`request.rejected`；不产生 MSP 调用。
- **未知工具**：`request.rejected`。
- **未连接/claim 失败**：`request.failed`。
- **MSP 工具错误**：`request.failed`，带 `error`。
- **task failed**：`request.failed`，带 `result` + `error`。
- **task cancelled**：`request.failed`，`error:"cancelled"`、`state:"cancelled"`；reason 看到明确的取消。
- **task stalled**：只发 `request.progressed` + `ui.task`；**不当作失败**；后续仍可能 done/failed/cancelled。
- **断线**：所有未决 task → `request.failed("body disconnected/interrupted")`；清空 TaskMap；旧 task 不恢复；重连后重新 claim。
- **cancel_on_release**：`buddy_release`/断线会取消 queued + running；body 标记 cancelled 并回包。
- **orphan result**：`buddy_do` 返回 task_id 之前到达的 result/progress 先缓冲；登记 TaskMap 后 drain；超过 TTL 未匹配 → `ui.task` 警告。

## 隔离与 claim

- 一个 `MspLink` 服务同一 endpoint 的多个 `BodyFacade`；按 `companion` 路由。
- `BodyFacade` 只处理自己的 companion；未知 companion 只进 inbox/UI，不投给任何 reason。
- 每次工具调用校验 `evt.source == ownerWorkerId`，**不信任 payload 里的 companion**。
- `buddy_task/tasks/wait/cancel` 没有 ownership 校验；facade 只操作自己 TaskMap 里的 task_id。
- 两只 Buddy 同名也按 UUID 路由；名字只用于显示。

## 测试

- FakeBuddy：`lua` → `buddy_do` → `task.result` → `request.completed`；`requestId` 原样。
- progress：`buddy.task.progress` → `request.progressed`；不喂 reason。
- stalled → 只告警；随后 done 仍能出结果。
- cancel：`request.cancel` → `buddy_cancel`；回 `request.failed(cancelled)`。
- 断线：未决 task → failed；重连重新 claim；旧 task 不恢复。
- 隔离：A 调 B 的 companion → rejected；A/B 同 call id 不串。

## Invariants

1. `requestId` 永远是原 tool_call id；`task_id` 只在 body 内部使用。
2. `buddy_do` 返回后才登记 TaskMap；早到信号进 orphan buffer。
3. `stalled` 不是终态；只有 done/failed/cancelled 才终结。
4. `request.cancel` 只取消 MSP task，不删除 TaskMap；结果回来再删除。
5. 一个 endpoint 一个 MspLink；一个 Buddy 一个 BodyFacade。
6. 没有 reason 直接调 MSP 的路径。
