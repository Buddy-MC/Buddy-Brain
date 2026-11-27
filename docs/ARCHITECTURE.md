# Buddy Brain 架构图

> 版本：0.3 · 2026-11-27  
> 对应方案：[`../PLAN.md`](../PLAN.md)  
> 可编辑源：[`architecture.mmd`](architecture.mmd) · 矢量图：[`architecture.svg`](architecture.svg) · PNG 预览：[`architecture.png`](architecture.png)

![Buddy Brain 架构](architecture.svg)

## 一图看懂

- **Tauri 只是控制台**：同伴名册、对话、计划、工具回执、身体/背包、任务、事件、设置。它通过 `HTTP + SSE` 连接同机的 runtime，不直连 MSP。
- **Buddy Brain 是 worker/event runtime**：每只 Buddy 一个 **reason worker**（actor），不是一个大 `while (LLM→tool→LLM)` 循环。
- **body worker 拥有 MSP 任务**：`lua` → `buddy_do` → `task_id ↔ RequestId`；长任务在 body worker 的独立 goroutine 里等，reason worker 不 await。
- **默认 DeepSeek**：`api.deepseek.com`，OpenAI-compatible；Anthropic / 其他 OpenAI-compatible 作为可选 provider。
- **记忆/技能/待办由 runtime 自持**：模组端 Agent 移除后，`~/.buddy/agents/<id>/` 下的 memory / skills / transcript 是唯一真源；模组只提供身体与只读 API 索引。

## niq 的运行模型（这次必须说清楚）

niq 的 reason **不是** `while (LLM → tool → LLM)`。它是：

- 每个 worker 一个事件循环（`watch`）→ `process(evt)`；
- `tryReason()` 在事件循环末尾判断 `needReason && !isReasoning`，然后 `go reason()` 跑**一次** LLM 调用；事件循环继续收事件；
- 一次 LLM 的 tool calls 被分发、登记到 `RequestTracker`，`reason()` 就结束，**不等工具**；
- 工具结果/迟到结果/新输入/定时器/abort 都是事件；`input_mode` 决定 `schedule` / `append` / `interrupt`；
- `append`/`interrupt` 会把 pending 工具 **park**（不是取消）；body 的任务继续跑，完成时按 **late result** 唤醒下一轮。

代码位置：

| 行为 | 位置 |
|---|---|
| 事件循环 `watch` | `core/impl/reason/worker.go:302` |
| `tryReason` spawn `reason()` | `core/impl/reason/worker.go:321` |
| `reason()` 是一次 LLM 调用 | `core/impl/reason/reason.go:22` |
| `handleToolCalls` 分发、不阻塞 | `core/impl/reason/reason.go:607` |
| `input_mode` 三档 / park | `core/impl/reason/process.go:180` |
| `ParkAll` / `ResolveLate` | `core/impl/reason/requesttracker/requesttracker.go:143` |
| `handleRun` 在独立 goroutine 跑 | `core/impl/workers/program/execute.go:191` |

**所以：任务执行时，reason worker 仍可被新事件唤醒、继续推理、说话；任务不需要结束才能推理。** 我上一版把 `TaskBridge.wait()` 放在 reason 里，等于把 niq 退化成了同步 agent loop，是错误的。

## 组件

| worker | 作用 | 粒度 |
|---|---|---|
| `reason` | 事件循环 + 一次性 `reason()` + tracker + transcript | 每只 Buddy 一个 |
| `body` | MSP 工具目录；`lua`/`say`/`state`；task ↔ caller/RequestId；claim owner 校验 | 每只 Buddy 一个 facade；共享每个 endpoint 的 `MspLink` |
| `inbox` | `buddy.event/inbox/task.progress/consent` → 归一化、去重、append/interrupt | 每只 Buddy 或每个 endpoint |
| `iface` | Tauri/游戏聊天入口；`worker.input` / `worker.abort` / UI 事件流 | 整个 runtime 一个 |
| `library` | memory / skills / todo（runtime 自持） | 每只 Buddy 一个 |
| `timer` | round timeout、提醒、周期唤醒 | 整个 runtime 一个 |
| `policy` | ownerOnly、预算、危险动作、审计、kill switch | v1.5 |

## 一轮的完整链路（异步）

```
主人在游戏里说话
  → inbox → worker.input(append) → reason: needReason
  → tryReason → reason()（一次 LLM）
  → 模型返回：text + tool_call(say) + tool_call(lua)
  → finishReasoning: text 立即 reason.response；tool calls 插占位并分发
      ├─ say → body → buddy_say → request.completed
      └─ lua → body → buddy_do → task t-42，登记 pending r1
  → 本轮结束；reason 事件循环继续收事件，body 在 goroutine 里等 t-42
  → owner 又说一句 → worker.input(append) → 新 reason()；r1 被 park（不是取消）
  → t-42 完成 → request.completed(r1) → ResolveLate(r1) → 迟到结果入上下文
  → wakeIfIdle → 下一轮 reason() 看到“铁挖完了”，继续收尾/汇报
```

## 时序图：边做事、边说话、边推理

```mermaid
sequenceDiagram
  autonumber
  participant O as Owner
  participant I as Iface / Inbox
  participant R as Reason worker
  participant B as Body worker
  participant M as MSP / Buddy

  O->>I: "去挖铁"
  I->>R: worker.input(append)
  R->>R: tryReason → reason() #1
  R-->>I: text "好，这就去"（reason.response）
  R->>B: tool_call say
  B->>M: buddy_say
  M-->>B: ok
  B-->>R: request.completed(say)
  R->>B: tool_call lua
  B->>M: buddy_do(lua) → t-42
  B-->>R: request.progressed(r1)
  Note over R,B: reason 本轮结束，不等 r1；body 继续跑 t-42

  O->>I: "顺便熔了"
  I->>R: worker.input(append)
  R->>R: needReason → prepareReasoning<br/>park r1（不是取消）
  R->>R: reason() #2
  R-->>I: text "好，熔完再挖"
  Note over B,M: t-42 继续跑

  M-->>B: buddy.task.result(t-42)
  B-->>R: request.completed(r1)
  R->>R: ResolveLate(r1) → 写“迟到结果”<br/>wakeIfIdle
  R->>R: reason() #3
  R-->>I: final text
```

**关键：`park` ≠ `cancel`。** 只有停止按钮/abort 才会让 reason 发 `request.cancel`，body 再映射到 `buddy_cancel` 停掉 MSP task。普通新输入只 park，任务继续。

## 与模组内置 Agent 的区别

| | 模组内置 AgentLoop | 新的 reason worker |
|---|---|---|
| 形态 | 单循环，工具结果回来才继续 | 事件循环 + 一次 LLM；结果/输入/定时器都是事件 |
| 任务进行中 | 阻塞在工具等待 | 可以继续收事件、推理、说话 |
| 取消 | 循环整体停 | park（不等）vs cancel（停任务）分开 |
| 多同伴 | 一个循环一个同伴 | 每只 Buddy 一个 reason worker，事件协作 |

## 已确认的部署决策

| 决策 | 结果 |
|---|---|
| 身体形态 | **持续在线的 Minecraft 客户端**（NeoForge 1.21.1 + Buddy 模组） |
| Brain 位置 | **与客户端同机**（Tauri + runtime + MC 客户端一台机器） |
| 默认 Provider | **DeepSeek**（`deepseek-chat`；可选 `deepseek-reasoner`） |
| 其他 Provider | Anthropic / 任意 OpenAI-compatible（可选） |
| 记忆/技能/待办 | **runtime 自持**；模组端 Agent 移除后不再保留第二份真源 |
| 模组改动 | 允许；v1 只加只读 API 索引（`buddy_api_index`） |

## 边界

- 身体、寻路、方块、权限、征询 → Java 模组。
- 模型循环、转录、记忆、技能、计划、调度、UI → TypeScript runtime。
- MSP 是唯一跨进程边界；UI 不直连 MSP。
- MSP 无鉴权：只绑 `127.0.0.1`，建议开启 `claim_token`，绝不暴露公网。
- 征询只能在游戏内回答；UI 只通知，不代答。
