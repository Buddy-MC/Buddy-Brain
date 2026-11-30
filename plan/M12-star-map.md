# M12 — Worker 星图（Signal Map）

> 2026-11-30 · 设计草案，未实现  
> 详细视觉/交互设计：[`docs/workers/star-map.md`](../docs/workers/star-map.md)

## Context

控制台现在是列表、聊天和状态，缺少一个“系统是活的”的直观画面。星图把 EventBus 和 worker 拓扑做成深空星图：

- 中央一条总线；
- 每个 Agent 的 Reason/Inbox/Body 是挂在总线上的星体；
- 每条消息是一个信封，从发送方飞到接收方；
- 共享 Collaboration / WorkBoard / MSP / World 是特殊节点。

展示优先，调试价值顺带。它不参与调度，只读事件。

## Scope

### P0 — 静态星图

- 全屏 overlay，固定节点布局；
- 深空背景、总线呼吸、节点发光；
- 假数据循环播放信封；
- 镜头慢漂移、视差星点；
- 打开/关闭动画、影院模式骨架。

### P1 — 接真实事件

- 通过现有 SSE / EventBus tap 接 `worker.input`、`reason.*`、`request.*`、`agent.message`、`ui.work`；
- 信封方向、颜色、大小按消息类型；
- 重复 heartbeat/token delta 合并；
- 失败/超时/断线显示红色幽灵信封。

### P2 — 交互

- 滚轮缩放、拖拽平移；
- hover 高亮连接；
- 点击节点看最近消息；
- 点击信封暂停并展开摘要；
- 按 Agent / 世界 / 类型过滤；
- 暂停、回放、单步。

### P3 — 影院模式

- 隐藏 UI，只留星图、信封和少量遥测；
- 可录屏/导出演示片段；
- 适合放进架构视频和 README。

## 数据

只读 Trace Tap，不改协议：

```text
TraceEvent {
  id, traceId, turnId, taskId,
  at, from, to, kind,
  bytes, duration, status, summary
}
```

- `reasonId` 是 worker 权威身份；
- 用现有 `traceId` / `requestId` / `taskId` 配对请求与结果；
- 只拿摘要，不拿完整 prompt/工具结果；
- 环形缓冲最近几分钟；
- Canvas/WebGL 渲染，不按消息建 React DOM。

## 非目标

- 不做 3D / 力导向布局；
- 不画每个 token；
- 不替代日志/调试器；
- 不把经过 Collaboration 的 Agent 消息画成直连；
- 不改 MSP 或 EventBus 协议。

## 验收

- 一眼看出谁在和谁说话；
- 信封方向与日志一致；
- 10 个 Agent 时仍能 60fps；
- 暂停/回放确定；
- 1920×1080 和 2560×1440 都好看；
- 关掉星图后控制台正常工作。

## 依赖

- M3 的 Tauri 控制台与 SSE；
- M11 的扩展节点（如果先做扩展）；
- `docs/workers/signals.md` 的事件名。
