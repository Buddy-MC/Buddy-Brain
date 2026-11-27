# reason worker（每只 Buddy 一个 actor）

> 图：[`reason.mmd`](reason.mmd) · [`reason.svg`](reason.svg) · [`reason.png`](reason.png)  
> 时序：[`reason.sequence.mmd`](reason.sequence.mmd) · [`reason.sequence.svg`](reason.sequence.svg) · [`reason.sequence.png`](reason.sequence.png)  
> 信号矩阵：[`signals.md`](signals.md)

## 职责

一只 Buddy 的「脑子」：事件循环、一次性的 LLM round、transcript、tool dispatch、request tracker、input modes、abort、snapshot。

**它不拥有 body 任务，也不直接调 MSP。** `lua` 只是一次 pending request；body worker 在自己的 goroutine 里等 MSP task。

- worker id：`reason.<bodyId>.<short>`
- 一个 Buddy 一个；多只 Buddy = 多个 reason actor。
- 只有它跑 LLM；body/inbox/library 不跑推理。

## 状态

| 字段 | 作用 |
|---|---|
| `needReason` | “欠一轮推理”；事件置位，`tryReason` 消费 |
| `isReasoning` | 正在跑 `reason()`；同一时刻最多一轮 LLM |
| `cancelReason` | 当前 LLM stream 的 `AbortController` |
| `interruptReason` | 当前轮被谁打断（input/abort/…） |
| `immediateReasoningCause` | 下一轮为什么被触发（park cause） |
| `currentTraceID` | 当前 trace；本轮所有广播/调用带上 |
| `activeTimeout` / `activeTimeoutProvider` | 本轮唯一的 timeout 槽 |
| `toolCallSeq` | 全局单调的 tool_call id；持久化 |
| `requestTracker` | pending / parked；late result |
| `transcript` | 消息、tool_call 占位、tool_result、压缩 |
| `providerSelection` | 当前 provider/model；持久化 |

## 入站事件

| 事件 | 来源 | 投递 | 处理 |
|---|---|---|---|
| `worker.input` | iface / inbox / timer / peer reason | 定向 | 转 transcript 输入；`input_mode` 三档 |
| `request.completed` | body / library / timer / peer | 定向 | tracker 解析；全部 resolved → `needReason=true` |
| `request.failed` | 同上 | 定向 | 同上；错误作为 tool_result |
| `request.rejected` | 同上 | 定向 | 同上；拒绝作为 tool_result |
| `request.progressed` | body / iface | 定向 | **忽略**（默认不喂 LLM；UI 自己看） |
| `worker.abort` | iface（停止） | 定向 | 取消 LLM、park pending、发 `request.cancel`、写 system note、`needReason=false` |
| `timer.timeout` | timer | 定向 | 只认当前 `activeTimeout`；`appendInput`（timeout cause） |
| `worker.ready` / `worker.gone` | 所有 worker | 广播 | 更新能力/工具表；不触发推理 |
| `worker.discover` | 新 worker | 广播 | 直接回 `worker.ready` |
| `message` / `request` | self-extension | 定向 | peer 消息/逃生调用；走 tracker |
| `memory` / `skill` / `todo` | self-extension（M2） | 定向 | 工具；`request.completed` 回自己 |
| `context.compress` | self / mechanism | 定向 | 压缩 transcript；完成后 `TryReason` |

## 出站事件

| 事件 | 目标 | 触发 |
|---|---|---|
| `reason.start` / `reason.end` | 广播 | 每轮 LLM 开始/结束；payload 带 `session_id` / `companion_id` |
| `reason.response` | 广播 | 本轮文本（final 或 mixed）；payload 带 `session_id` / `companion_id` |
| `reason.text_delta` / `reason.thinking_delta` | 广播（transient） | 流式增量；payload 带 `session_id` / `companion_id` |
| `reason.interrupted` | 广播 | 被 abort/input 打断；含 preserved 文本 + `session_id` |
| `worker.ready` / `worker.gone` | 广播 | 能力/生命周期 |
| 工具事件（`lua`/`say`/`state`/`memory`/`skill`/`todo`） | body/library/timer/peer | dispatch；`tracker.add` 先于 send |
| `request.cancel` | 被取消的 target | abort/recall |
| `message` | peer reason | fire-and-forget append |
| `request` | 任意 capability | 逃生调用；tracker 配对 |

## 一轮 `reason()` 的三阶段

```
prepareReasoning()
  ├─ park 所有 pending 工具（cause = immediateReasoningCause / superseded）
  ├─ program ledger apply（M1 可空）
  ├─ build request: system + transcript + tools + effort + maxOutput
  └─ isReasoning = true

stream
  ├─ reason.start
  ├─ provider.stream
  ├─ text/thinking → 3s batch → reason.text_delta / reason.thinking_delta
  └─ 中断 → 保留 partial → reason.interrupted

finishReasoning()
  ├─ 追加 assistant message（含 tool calls）
  ├─ 插入 tool_call 占位
  ├─ 读 usage / budget
  ├─ 有 text → reason.response
  ├─ reason.end
  ├─ tracker.add + dispatch（不 await）
  └─ isReasoning = false → tryReason()
```

**一次 `reason()` 只做一次 LLM 调用。** 它不包含 `while (tool → LLM)`；下一轮由事件触发。

## input modes

| 模式 | 行为 | 取消 LLM？ | pending 工具 |
|---|---|---|---|
| `schedule` | 追加；空闲且 `Resolved()` 才 `needReason` | 否 | 不 park；等待 |
| `append`（默认） | 追加；`needReason=true` | 否 | 下一轮 `prepareReasoning` 时 park |
| `interrupt` | 追加；取消当前 LLM；`needReason=true` | 是 | 下一轮 `prepareReasoning` 时 park |

> `append` 不打断正在飞的 LLM；它只是一条补充。`interrupt` 只取消 LLM，不取消已 dispatch 的工具。

## park ≠ cancel

- **park**：reason 侧“不再等”；tracker 标 parked；body 的 MSP task **继续跑**。
- **late result**：parked 工具的真实结果晚到 → `ResolveLate` → 写一条 **user 消息**（不是第二个 tool_result）→ 唤醒下一轮（即使当前轮还在推理，也在本轮结束后唤醒）。
- **工具运行中插话**：新 `worker.input` 立即开新一轮；旧 call 占位改成
  `[still running; result will arrive later]`。system prompt 要求先文本回答，不要为了
  “看任务完成没”反复调工具。
- **abort/stop**：`worker.abort` 才 park + 发 `request.cancel`；body 映射到 `buddy_cancel`。
- `interrupt` 不取消工具；只取消 LLM stream。

## dispatch

- 每个 tool_call 先插占位，再 `tracker.add`，再 send；**add 必须在 send 之前**。
- 未知工具 → 立即写 tool_result error，不 dispatch。
- `request` self-tool：target + event + arguments；tracker 用原 call id。
- `run`/`lua`：body 负责长任务；reason 只登记。
- 全部 resolved → `cancelTimeout` + `needReason=true`。
- 没有 dispatch 任何工具 → `needReason=true`（让模型反应）。
- 工具表由 `ToolListBuilder` 按 session 收窄；reason 不订阅 `buddy.**`。

## Snapshot / Restore

- 同时捕获 transcript + tracker + `toolCallSeq` + provider selection + readme/programs。
- 落盘：`transcript.jsonl`（消息）+ `state.jsonl`（tracker/toolCallSeq/model），每次 persist 一起写。
- 启动时先读 transcript + state，再立即 `parkAll("restart")`：旧 pending 不再等，late result 仍可匹配。
- `toolCallSeq` 全局单调，防止 `call_0` 与旧 call 冲突。
- snapshot 原子：transcript 与 tracker 在同一临界区；不持久化 `needReason`/`isReasoning`。

## 错误 / 超时 / 限流

- LLM stream 错误：`reason.response("Error…")` + `reason.end("error")`；`needReason` 可重试。
- 429：退避，`reason.end("rate_limited")`；reminder `worker.input` 重试。
- 模型拒绝（refusal）：按 provider 的 stop_reason 处理；不要把 refusal 当文本工具结果。
- 工具超时：模型自带 `timeout` 或系统 watchdog；`timer.timeout` → append 一轮。
- abort：取消 LLM、park、request.cancel、system note。

## 隔离 / ACL

- reason 的 `PublishAllow` 收窄到本 session 的 body/library/timer/peer；`message` 走协作白名单。
- `SubscribeAllow`：`worker.input`、`worker.abort`、`request.*`、`timer.timeout`、`worker.ready/gone`；**不订阅 `buddy.**`**。
- 工具表只列本 session 的能力；跨 session 调用默认拒绝。
- 每只 Buddy 一个 reason；没有共享 transcript/tracker。

## 测试

- `tracker`：pending→completed；park→late；unknown ignored；resolved。
- 一次 LLM 调用：tool_call 占位、dispatch、不 await；全 resolved 才下一轮。
- `append`：pending 被 park；任务未被 cancel。
- `interrupt`：当前 LLM 被取消；park 保留；新轮启动。
- late result：parked 结果写 user 消息；`wakeIfIdle`。
- abort：cancel LLM、park、request.cancel、system note。
- snapshot/restore：pending 变 parked；toolCallSeq 保留。
- 隔离：A/B 同 call id 不串；A 的工具表不含 B。

## Invariants

1. 一次 `reason()` = 一次 LLM 调用；没有内层 while。
2. `tracker.add` 先于 send；工具结果必须带原 `requestId`。
3. park 不等于 cancel；只有 abort/stop 才 `request.cancel`。
4. late result 是 user 消息，不是第二个 tool_result。
5. reason 不直接调 MSP；不订阅原始 `buddy.**`。
6. snapshot 同时包含 transcript + tracker；restore 后 park pending。
7. `toolCallSeq` 全局单调并持久化。
