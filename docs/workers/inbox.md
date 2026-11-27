# inbox worker（每只 Buddy 一个）

> 图：[`inbox.mmd`](inbox.mmd) · [`inbox.svg`](inbox.svg) · [`inbox.png`](inbox.png)  
> 时序：[`inbox.sequence.mmd`](inbox.sequence.mmd) · [`inbox.sequence.svg`](inbox.sequence.svg) · [`inbox.sequence.png`](inbox.sequence.png)  
> 信号矩阵：[`signals.md`](signals.md)

## 职责

把 Buddy 模组的 MSP 信号翻译成 reason 能消费的输入，以及 UI 能显示的事件。

- worker id：`inbox.<bodyId>.<short>`
- 每只 Buddy 一个；只处理自己的 companion。
- **不推理、不调 MSP、不拥有任务。**

## 入站

| MSP 信号 | 处理 |
|---|---|
| `buddy.event` | owner `<query>` → `worker.input(append)`；urgent hurt/death → `worker.input(interrupt)`；owner 停止意图 → `worker.abort`；普通事件只进 UI |
| `buddy.inbox` | 渲染批次 → `worker.input(append)`；按文本 hash 去重，避免和 `buddy.event` 重复 |
| `buddy.task.progress` | 默认只进 UI；`state_text` 含 stalled/blocked → `worker.input(append)` |
| `buddy.consent` / `consent_cleared` | 只进 UI（`ui.consent`）；不代答 |
| `buddy.seat` | `body.seat` 给 UI/roster |
| `buddy.node` | `body.node` 给 UI（peers/claims/running_tasks/main_thread_ms） |
| `buddy.error` | `body.error` 给 UI |

## 出站

| 事件 | 目标 | 触发 |
|---|---|---|
| `worker.input` | `reason.<session>` | owner 消息/普通批次；`input_mode: append` |
| `worker.input` | `reason.<session>` | urgent；`input_mode: interrupt` |
| `worker.abort` | `reason.<session>` | owner 说停止/回来/别做 |
| `ui.event` | iface/UI | 每条已经归一化的事件（带 session/companion id） |
| `ui.consent` | iface/UI | 征询通知（不能代答） |
| `body.seat` / `body.node` / `body.error` | 广播 | roster/健康 |

## 分类规则

- owner query：文本含 `<query>`；`from` 可选；只有 owner/allowlist 能触发动作。
- urgent：`payload.urgent === true`（hurt/death/owner attack）。
- stop 意图：`停止|停|回来|别做|stop|cancel`（只在 owner query 上判断）。
- 普通世界事件、`task.progress` 心跳：只进 UI。
- `buddy.inbox` 与 `buddy.event` 可能表达同一件事：用 `id` / 文本 hash 去重。
- 不把其他玩家的聊天当成 owner 命令（ownerOnly）。

## 错误 / 边界

- 无 claim / 非本 companion：忽略（MspLink 已按 companion 路由）。
- reason 不在线：`worker.input` 会被 bus 生成 `request.failed`；inbox 记录并只进 UI。
- 重复事件：按 `id` / 文本 hash 去重，保留短 TTL。
- 征询：只通知；UI 不提供“同意”按钮。

## 测试

- owner `<query>` → reason  mailbox 收到 `worker.input(append)`。
- urgent event → `interrupt`。
- “停止” → `worker.abort`。
- 同一 event id 发两次 → 只投一次。
- `buddy.inbox` 与 `buddy.event` 文本相同 → 只投一次。
- `stalled/blocked` state_text → append；普通 heartbeat → 不 append。
- consent/seat/node 只进 UI。

## Invariants

1. inbox 不推理、不调 MSP。
2. 只把 owner/allowlist 的 query 当命令；其他玩家聊天只进 UI。
3. 普通消息 `append`；urgent `interrupt`；停止 `abort`。
4. 不重复投递同一事件。
5. 征询只通知，不代答。
