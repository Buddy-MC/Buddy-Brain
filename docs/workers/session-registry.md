# SessionRegistry（控制面，不是 worker）

> 图：[`session-registry.mmd`](session-registry.mmd) · [`session-registry.svg`](session-registry.svg) · [`session-registry.png`](session-registry.png)  
> 时序：[`session-registry.sequence.mmd`](session-registry.sequence.mmd) · [`session-registry.sequence.svg`](session-registry.sequence.svg) · [`session-registry.sequence.png`](session-registry.sequence.png)  
> 动态创建（BodyRegistry / SessionTemplate / WorkerSupervisor）：[`worker-control-plane.md`](worker-control-plane.md)  
> 信号矩阵：[`signals.md`](signals.md)

## 职责

维护 `companionUuid → session` 的路由表，负责创建/恢复/销毁一只 Buddy 的 worker 集合，并 seed ACL。**它不是总线参与者，没有 worker id，不订阅/发布事件。**

`MspLink` 负责 connection/claim；`SessionRegistry` 负责“哪只 companion 由哪组 worker 服务”。

## Session 形状

```ts
interface Session {
  sessionId: string;          // `${bodyId}:${companionUuid}`
  bodyId: string;             // MspLink endpoint id
  companionId: string;        // UUID, 路由键
  companionName: string;      // 仅显示，不路由
  claimOwner: string;         // reason worker id
  reasonWorkerId: string;     // reason.<bodyId>.<short>
  bodyFacadeId: string;       // body.<bodyId>.<short>
  inboxWorkerId: string;      // inbox.<bodyId>.<short>
  libraryWorkerId?: string;   // M2; 或 self-extension
  status: "starting" | "active" | "suspended" | "archived";
  snapshotDir: string;        // ~/.buddy/agents/<short>/
}
```

## 生命周期

| 输入 | 动作 |
|---|---|
| `MspLink` 启动 + `buddy_list` | 为 roster 里每只 companion 建 session；未 claim 的不启动 reason |
| `buddy.seat(online, c)` | 建/恢复 session；`buddy_claim(c)`；创建 body facade/inbox；创建/恢复 reason；seed ACL |
| `buddy.seat(offline, c)` | 停止 reason/body/inbox；release claim；未决 task 标记 interrupted；保留 snapshot |
| UI `create` | `buddy_create(name)` → poll `buddy_list` → 等 `seat online` 再 claim |
| UI `delete` | `buddy_delete(c)` → 等 `seat offline` → archive session |
| claim 失败/被抢 | session 标 `blocked`；不创建 reason；UI 告警 |
| runtime 重启 | 从 `~/.buddy/agents/<id>/` 恢复 reason snapshot；重新 claim 后 active |
| `worker.gone(reason)` | 释放 claim；body/inbox 停止；session 标 suspended |

## ACL seed

每个 session 的 identity 在创建时 seed；已存在的 identity 保留 durable grant（只 seed 一次）。

| identity | PublishAllow（建议） | SubscribeAllow（建议） |
|---|---|---|
| `reason.s` | `request.*`、`reason.*`、`message`、`request`、`worker.input`（到 peer）、`worker.ready`；到本 session body/library/timer 的工具事件 | `worker.input`、`worker.abort`、`request.*`、`timer.timeout`、`worker.ready/gone` |
| `body.s` | `request.*`、`body.*`、`ui.task`、`worker.ready` | 定向工具事件不需要订阅；广播只收 `worker.gone` |
| `inbox.s` | `worker.input`、`ui.*`、`body.*`（如转发） | `body.event`、`body.inbox`、`body.seat`、`body.node`、`body.error` |
| `library.s`（M2） | `request.*`、`ui.plan`、`ui.memory` | `memory`、`skill`、`todo`（定向）；`worker.discover` |
| `iface` | `worker.input`、`worker.abort`、`ui.*` | `reason.*`、`ui.*`、`body.*`（只读展示） |
| `timer` | `request.*`、`timer.timeout`、`worker.input`、`worker.ready` | `worker.discover` |

> 定向发送只检查 `PublishAllow`；`SubscribeAllow` 只影响广播。ACL 收窄是为了防止 reason 广播/发给别的 session；body facade 的 owner 校验是第二道门。

## 路由

| 查询 | 结果 |
|---|---|
| `companionUuid` | 唯一 session；找不到 → `unknown` |
| UI `agentId` | session；无 agentId → 拒绝，不广播 |
| MSP signal `companion` | MspLink → session → BodyFacade |
| MSP task `task_id` | BodyFacade 的 TaskMap；不跨 session |
| reason tool call | 只允许到本 session 的 body/library/timer |

**名字只用于显示**：两只 Buddy 都叫 Alex 时，按 UUID 路由；`buddy_list` 的名字歧义由 MspLink 解析成 UUID 后交给 registry。

## 隔离

- 一个 session 的 worker 只与自己的 body/inbox/library 通信；跨 session 只允许显式 `message`（协作白名单）。
- `SessionRegistry` 不做广播；它只创建/销毁 worker 和 seed ACL。
- `MspLink` 共享，但 `BodyFacade` 按 companion 隔离；一个 facade 的 TaskMap 不跨 companion。
- 关闭 session 时 revoke 它的 identities；archive 保留 snapshot，但不路由。

## 错误 / 恢复

- **重复 `seat online`**：幂等，不重建 worker。
- **`seat offline` 后 task 还在跑**：MSP 的 `cancel_on_release` 会取消；body 标 interrupted；reason 收 `request.failed`。
- **claim 被抢**：标 blocked；不驱动；UI 显示 `claimed_by`。
- **snapshot 损坏**：reason transcript 失败为 fatal；tracker 失败只日志（结果不再匹配）。
- **重启**：restore reason；body 的 TaskMap 不持久化，旧 task 视为 lost；重连后重新 claim。

## 测试

- 两只 companion → 两个 session、两组 worker；A 的事件不唤醒 B。
- 同名 companion → 按 UUID；名字歧义不路由。
- `seat offline` → 停止 worker、释放 claim、未决 task failed。
- 重启 → reason transcript/tracker 恢复；旧 task 标 lost。
- claim 失败 → session blocked，不创建 reason。
- UI 无 agentId → 拒绝，不广播。

## Invariants

1. `SessionRegistry` 不是 worker；没有 worker id，不总线通信。
2. `companionUuid` 是唯一路由键；名字只显示。
3. 一只 Buddy 一个 reason + 一个 body facade；MspLink 按 endpoint 共享。
4. 创建 session 时 seed ACL；已存在的 durable grant 不被覆盖。
5. 关闭/archive 时 revoke identity；snapshot 保留。
6. 没有 session 的 companion 不投给任何 reason。
