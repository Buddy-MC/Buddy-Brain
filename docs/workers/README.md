# Worker 内部架构图

整体架构见 [`../architecture.svg`](../architecture.svg) / [`../ARCHITECTURE.md`](../ARCHITECTURE.md)。  
全局信号矩阵见 [`signals.md`](signals.md)。

## 顺序与状态

| # | 图 | 覆盖 | 阶段 | 状态 |
|---|---|---|---|---|
| 0 | [`worker-control-plane`](worker-control-plane.md) | 动态创建：BodyRegistry → SessionRegistry → 模板 → Supervisor → TypeRegistry；task ≠ worker | M0/M1 | M1 最小实现；模板/动态创建待 M2 |
| 1 | [`body`](body.md) | MspLink + BodyFacade：连接/claim/工具表、`lua`→task、task 表、task signals、`request.cancel`、重连 | M0/M1 | 已实现（含重建节点/退避重连/re-claim/lost task） |
| 2 | [`session-registry`](session-registry.md) | companion→worker、claim、ACL seed、生命周期 | M0/M1 | 已实现最小版（CLI 直接用 BuddySession） |
| 3 | [`reason`](reason.md) | `watch`、`tryReason`、`reason()` 三阶段、tracker、input modes、park/late、abort、snapshot | M1 | 已实现 |
| 4 | [`iface`](iface.md) | UI/游戏聊天→`worker.input`/`abort`、`reason.*`/`ui.*`→Tauri、auto-say | M1(CLI)/M3(Tauri) | CLI iface + runtime HTTP/SSE + Tauri 骨架已实现 |
| 5 | [`inbox`](inbox.md) | `buddy.*`→`worker.input`/`ui.*`、去重/合并 | M2 | 已实现 |
| 6 | [`library`](library.md) | memory/skill/todo、index 注入、store；self-extension | M2 | 已实现（self-extension） |
| 7 | [`timer`](timer.md) | round watchdog；独立 timer worker（remind/interval）待后续 | M2 | watchdog 已实现 |
| 8 | `policy` | ownerOnly/预算/危险动作/审计/consent | M3 | 待画 |

## 设计草案

- [`star-map.md`](star-map.md) — Worker 星图 / Signal Map：中央总线、挂载 worker、信封式消息动画（未实现）

## 已生成

- [`multi-bot-ui.mmd`](multi-bot-ui.mmd) · [`multi-bot-ui.svg`](multi-bot-ui.svg) · [`multi-bot-ui.png`](multi-bot-ui.png) — 多 Bot 聊天页路由
- [`inbox.md`](inbox.md) · [`inbox.mmd`](inbox.mmd) · [`inbox.svg`](inbox.svg) · [`inbox.png`](inbox.png) · [`inbox.sequence.mmd`](inbox.sequence.mmd) · [`inbox.sequence.svg`](inbox.sequence.svg) · [`inbox.sequence.png`](inbox.sequence.png)
- [`library.md`](library.md) · [`library.mmd`](library.mmd) · [`library.svg`](library.svg) · [`library.png`](library.png)
- [`timer.md`](timer.md) · [`timer.mmd`](timer.mmd) · [`timer.svg`](timer.svg) · [`timer.png`](timer.png)
- [`worker-control-plane.md`](worker-control-plane.md) · [`worker-control-plane.mmd`](worker-control-plane.mmd) · [`worker-control-plane.svg`](worker-control-plane.svg) · [`worker-control-plane.png`](worker-control-plane.png)
- [`worker-control-plane.sequence.mmd`](worker-control-plane.sequence.mmd) · [`worker-control-plane.sequence.svg`](worker-control-plane.sequence.svg) · [`worker-control-plane.sequence.png`](worker-control-plane.sequence.png)
- [`body.md`](body.md) · [`body.mmd`](body.mmd) · [`body.svg`](body.svg) · [`body.png`](body.png)
- [`body.sequence.mmd`](body.sequence.mmd) · [`body.sequence.svg`](body.sequence.svg) · [`body.sequence.png`](body.sequence.png)
- [`session-registry.md`](session-registry.md) · [`session-registry.mmd`](session-registry.mmd) · [`session-registry.svg`](session-registry.svg) · [`session-registry.png`](session-registry.png)
- [`session-registry.sequence.mmd`](session-registry.sequence.mmd) · [`session-registry.sequence.svg`](session-registry.sequence.svg) · [`session-registry.sequence.png`](session-registry.sequence.png)
- [`reason.md`](reason.md) · [`reason.mmd`](reason.mmd) · [`reason.svg`](reason.svg) · [`reason.png`](reason.png)
- [`reason.sequence.mmd`](reason.sequence.mmd) · [`reason.sequence.svg`](reason.sequence.svg) · [`reason.sequence.png`](reason.sequence.png)
- [`iface.md`](iface.md) · [`iface.mmd`](iface.mmd) · [`iface.svg`](iface.svg) · [`iface.png`](iface.png)
- [`iface.sequence.mmd`](iface.sequence.mmd) · [`iface.sequence.svg`](iface.sequence.svg) · [`iface.sequence.png`](iface.sequence.png)
- [`signals.md`](signals.md)
- [`render-mermaid.mjs`](render-mermaid.mjs) — Edge + Mermaid CDN 渲染脚本

## 每张图必须回答

1. **订阅什么**：事件类型、来源、定向还是广播。
2. **处理什么**：状态变化、调用什么、是否阻塞。
3. **发什么**：事件类型、target、方向、触发条件。
4. **外部调用**：MSP 工具、LLM、store、文件。
5. **错误/取消/超时**：abort、park、cancel、stall、断线怎么走。
6. **边界**：哪些 worker 直接通信，哪些只通过 bus。

## 约定

- 所有跨 worker 通信都走 EventBus；除 MspLink 的 MSP/TCP 外，没有“魔法直连”。
- 定向事件用 `send(evt, target)`；广播事件用 `broadcast(evt)`。
- 请求-响应按 `requestId` 配对；工具结果的 `requestId` 必须等于发起方的 tool_call id。
- 图里的信号名与代码常量同名；不一致视为文档 bug。
