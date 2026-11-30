# Worker 星图 / Signal Map

> 状态：设计草案 · 2026-11-30  
> 范围：Brain 控制台可视化  
> 目标：打开一个“星图”界面，中央一根总线，周围挂着 worker，消息像信封一样在节点之间飞。展示优先，调试价值顺带。

## 1. 一句话

**一根总线，挂着所有 worker；每一条消息都是一个信封，沿着总线飞向目标节点。**

不改变 MSP、EventBus 或 worker 协议；只增加一个只读的 Trace Tap 和一层动画 UI。

## 2. 画面

深空背景，中央是一条会呼吸的主总线。每个 Agent 是一小簇星体，共享协作节点挂在总线附近：

```text
                         ✦ Reason · 小肥鱼
                      ╱          ╲
             ✦ Inbox              ✦ Body
                  ╲                ╱
        ══════════════ BUS ══════════════
                  ╱                ╲
            ✦ Memory           ✦ MSP / World

                         ✦ Reason · GPT
                      ╱          ╲
             ✦ Inbox              ✦ Body
                  ╲                ╱
        ══════════════ BUS ══════════════
                  │
            ✦ Collaboration
                  │
            ✦ WorkBoard
```

视觉规则：

- 节点是发光星体，带小号 HUD 标签；
- 总线是中央光带或缓慢旋转的环；
- 连接线是暗色细线，有消息时才亮；
- 信封沿贝塞尔曲线飞行，带光尾；
- 背景星点分远近层，镜头极慢漂移；
- 空闲时也有低频呼吸，不是完全静止。

## 3. 节点拓扑

星图必须反映真实架构，不能把“业务关系”画成“直连”。

### 每个 Agent 一簇

| 节点 | 说明 |
|---|---|
| `ReasonWorker` | 真正思考和收发 Agent 消息的 worker |
| `InboxWorker` | 主人消息、游戏事件、身体事件；**不负责 Agent 间通信** |
| `BodyFacade` | 工具/lua 调用的 Brain 侧代表 |
| `Memory / Library` | 记忆、经验、技能、todo；Reason 的本地工具 |
| `MSP / Hand` | 跨进程边界；进入世界后才有身体节点 |
| `World` | 游戏世界；退出后节点变暗，保留 playerdata 小磁盘 |

### 共享节点

| 节点 | 说明 |
|---|---|
| `EventBus` | 所有跨 worker 通信的唯一总线 |
| `Collaboration` | Agent 名册、邮件、团队策略；**不是 worker** |
| `WorkBoard` | 共享工作板；状态变更本身是协作信号 |

### 多 Agent 的真实链路

```text
Reason A
  │ agent send（本地工具）
  ▼
Collaboration
  ├─ messages.jsonl
  ├─ bus.send("agent.message", target = Reason B 的 reasonId)
  ▼
Reason B
```

- `agent.message` 定向到接收方的 `reasonId`；
- 接收方离线时进入 `pending`，`register` 后补投；
- `work` 工具改的是 `WorkBoard`，不是给某个 worker 发消息；
- 星图上 Agent 之间的信封应从 A 先到 `Collaboration`，再到 B，不能画成 A→B 直连。

## 4. 信封语法

| 消息 | 颜色 | 表现 |
|---|---|---|
| 主人输入 / `worker.input` | 白 | 从 OWNER/IFACE 进入 Reason |
| `reason.*` 思考与回复 | 青 | 节点环形脉冲，文本回复再飞向 Body/World |
| `request.*` 工具调用与结果 | 琥珀 | 请求实线，结果虚线回程 |
| `agent.message` | 紫 | 经 Collaboration 中转的信封 |
| `work` / `ui.work` | 蓝紫 | WorkBoard 格子亮起，不飞长线 |
| 游戏事件 | 绿 | 从 World 向上流入 Inbox |
| MSP 信号 | 暗青 | 穿过一个“门”，带延迟环 |
| 失败 / 超时 / 断线 | 红 | 断线、信封碎成粒子 |

信封细节：

- 到达时展开成一张一闪而过的卡片，再碎成粒子；
- 大消息信封略大，长任务信封后面拖一串小光点；
- 重复 heartbeat / token delta 合并成一条微光，不刷屏；
- 没有返回的请求保留一个半透明“幽灵信封”，超时后变红。

## 5. 三种模式

### 环境模式

控制台侧边一小块，只显示当前活跃 Agent 的几颗星和飞过的信封。不显示正文。

### 星图模式

全屏 overlay：

- 滚轮缩放，拖拽平移；
- 悬停节点高亮相关连接；
- 点击节点浮出最近消息；
- 点击信封暂停并展开摘要；
- 空格暂停，`C` 进入影院模式；
- 可按 Agent / 世界 / 消息类型过滤。

### 影院模式

隐藏按钮和侧栏，只保留星图、信封和少量遥测：

```text
BUDDY // SIGNAL MAP
BUS 12 msg/s    4 agents    LAT 3ms
```

适合演示、录屏和放在 Brain & Hands 架构视频里。

## 6. 动效脚本

### 一次主人回合

1. 白色信封从 OWNER 进入 Inbox；
2. Inbox → Reason；
3. Reason 环开始旋转，青色信封发往 LLM；
4. LLM 返回，Reason 亮一下；
5. 琥珀信封飞向 Body，牵出一条等待线；
6. Body 进度条生长，`buddy.talk.say` 变成小绿点飞向 World；
7. 结果返回 Reason；
8. 最后一句话从 Reason → Body → World，聊天气泡出现。

### 一次 Agent 协作

1. Leader 的 Reason 生成紫色信封；
2. 信封先到 Collaboration，短暂停留；
3. Collaboration 再发往成员 Reason；
4. 成员接收后，WorkBoard 对应格子亮起；
5. 成员完成时，绿色结果信封回到 Leader。

### 进入 / 退出世界

- 进入：World 节点出现，Body 节点实体化，绑定线变实；
- 退出：Body 溶解，留下 `playerdata` 小磁盘；
- MSP 断开：Brain↔Hand 的连接断开，在飞信封变红消失；
- 重连：连接重新长出，但不假装之前的请求完成。

## 7. 数据与实现边界

只读 Trace Tap，不参与调度：

```text
TraceEvent {
  id, traceId, turnId, taskId,
  at, from, to, kind,
  bytes, duration, status, summary
}
```

- 从 EventBus 和 MSP 两端采集；
- 用现有 `traceId` / `requestId` / `taskId` 配对请求与结果；
- `reasonId` 是 worker 的权威身份；
- UI 只拿摘要，不拿完整 prompt / 工具结果；
- 环形缓冲最近几分钟，支持暂停和回放；
- Canvas/WebGL 渲染，不按消息创建 React DOM；
- 高频事件在 30/60fps 合帧。

## 8. 最小实现

P0：静态星图 + 假数据循环，先把镜头、发光、信封手感调好。  
P1：接现有 SSE，只画 `worker.input`、`reason.*`、`request.*`、`agent.message`、`ui.work`。  
P2：hover/click、过滤、暂停、回放。  
P3：影院模式，导出演示片段。

第一版不做：

- 力导向布局（会抖）；
- 3D；
- 每个 token 一个信封；
- 复杂物理碰撞；
- 改协议。

## 9. 验收

- 一眼能看出“谁在和谁说话”；
- 信封方向与日志一致；
- 不把经过总线/中转的消息画成直连；
- 10 个 Agent 时仍能 60fps；
- 暂停/回放可重复；
- 1920×1080 和 2560×1440 都好看；
- 关掉动画后，控制台本身仍正常工作。

## 10. 相关

- 信号契约：[`signals.md`](signals.md)
- 总体架构：[`../ARCHITECTURE.md`](../ARCHITECTURE.md)
- Reason worker：[`reason.md`](reason.md)
- 多 Agent 协作实现：`packages/mc/src/collab.ts`
- 协作节点：`Collaboration`、`WorkBoard`、`EventBus`
