# iface worker（人机接口）

> 图：[`iface.mmd`](iface.mmd) · [`iface.svg`](iface.svg) · [`iface.png`](iface.png)  
> 时序：[`iface.sequence.mmd`](iface.sequence.mmd) · [`iface.sequence.svg`](iface.sequence.svg) · [`iface.sequence.png`](iface.sequence.png)  
> 信号矩阵：[`signals.md`](signals.md)

## 职责

把「人」接到总线上：UI/CLI 的消息、停止、显示、通知。

- **M1**：CLI 就是 iface backend；不额外建 worker。
- **M3**：Tauri 2 是 iface backend；iface worker 通过 HTTP/SSE 与它通信。
- **iface 不推理、不调 MSP。** 它只把 `worker.input`/`worker.abort` 发给 reason，把 `reason.*`/`ui.*` 送到 UI。

## 入站

| 来源 | 事件/动作 | 处理 |
|---|---|---|
| UI/CLI | `message` | 解析 `agentId`；转 `worker.input`，默认 `append` |
| UI/CLI | `stop` | 发 `worker.abort` 给对应 reason |
| UI/CLI | `state` | 发 `worker.input`（“读状态”指令）或直接请求 `buddy_state`（M1） |
| reason | `reason.text_delta` | 流式送到 UI（transient） |
| reason | `reason.response` | 最终文本给 UI；可选 auto-say |
| reason | `reason.end` | 轮次结束；UI 清“thinking”状态 |
| reason | `reason.interrupted` | UI 折叠/标记中断 |
| body/inbox | `ui.task` / `ui.state` | 任务/身体面板 |
| library | `ui.plan` / `ui.memory` | 计划/记忆面板（M2） |
| body/inbox | `ui.consent` | 征询通知；**不提供代答按钮** |

## 出站

| 事件 | 目标 | 触发 |
|---|---|---|
| `worker.input` | `reason.<session>` | 用户消息；`input_mode` 由 UI 选择 |
| `worker.abort` | `reason.<session>` | 停止按钮 |
| HTTP/SSE | Tauri | `reason.*` / `ui.*` 的展示 |
| 通知 | Tauri | 征询、任务完成/失败 |
| `say`（可选） | body/voice | auto-say 策略（final round，且本轮没有显式 `say`） |

## input_mode 策略

| 用户动作 | 模式 | 理由 |
|---|---|---|
| 普通聊天 | `append` | 不打断正在飞的 LLM；任务继续 |
| 明确“停/回来/别做了” | `abort`（不是 interrupt） | 停 LLM + park + `request.cancel` |
| UI 的“插一句” | `append` | 补充，不取消任务 |
| UI 的高优先级提醒 | `interrupt` | 取消当前 LLM，任务仍继续 |
| 系统提醒/timer | `append` | 温和唤醒 |

> 不要把普通聊天设成 `interrupt`：会无谓地取消 LLM；也不要把“停止”只设成 `interrupt`：任务不会停。

## auto-say 策略

- 默认：**不自动说**；模型显式调 `say` 才在游戏里说话。M1 CLI 只打印。
- 如果 Tauri voice backend 开启 auto-say：
  - 只对 `reason.response` 的 **final round**（本轮无 tool calls）；
  - 本轮没有显式 `say`；
  - 同一条文本不重复说。
- 中间轮次（text + tool calls）只显示，不自动说。

## 会话路由

- UI 的每条消息必须带 `agentId`（session/reason id）。
- `agentId` 映射到 `reason.<session>`；无 id → 拒绝，**不广播**。
- iface 只读展示所有 session 的事件；写操作必须指定 target。
- consent 是全局广播；iface 只通知，不代答。

## M1 CLI

```bash
node apps/cli/src/main.ts chat --companion Alex
```

- stdin → `worker.input(append)`；
- stdout 打印 `reason.text_delta` / `reason.response` / task 状态；
- `/stop` → `worker.abort`；
- `/state` → `buddy_state`（M1 直接调 body facade 的 state 能力）；
- `/quit` → stop agent + release claim。

## 测试

- 用户消息只到指定 reason；无 agentId → 拒绝。
- 普通消息 `append` 不取消 pending task；`stop` 走 abort 并 `request.cancel`。
- `reason.text_delta` 流式显示；`reason.response` final。
- auto-say 只对 final、无显式 say 的轮次；不重复。
- consent 只通知，不出现“同意”按钮。

## Invariants

1. iface 不推理、不调 MSP。
2. UI 写操作必须指定 agentId；不广播 `worker.input`。
3. 普通消息用 `append`；停止用 `abort`；不要混淆。
4. auto-say 只对 final round，且不重复。
5. consent 只通知；游戏内回答。
