# M22 — 白日梦游戏内卡片 / Y 键批准

状态：待实现  
目标读者：接手 Buddy-Mod 客户端的人  
前置：M5 Daydream 已有 Idea、Runtime pending、Tauri 卡片和 `InboxWorker` 批准拦截。

## 1. 目标

按 `Y` 时，如果没有权限征询，但有一个待批准的白日梦 Idea，就打开**游戏内卡片**，而不是普通聊天。

卡片必须：

- 每个 Agent 一张，显示是谁的想法；
- 显示标题、原因、证据、风险；
- 有 `去做` 和 `丢弃` 两个按钮；
- 在点 `去做` 之前，Idea 不得进入主 reason，也不得执行；
- 不占用右上角 HUD，不做自动弹出的 toast 卡片；
- 不使用主 reason 的 LLM 轮次来渲染或决定。

`Y` 的优先级固定为：

```text
1. 有 Consent（权限征询） → 原逻辑，打开聊天里的 Consent 卡片
2. 有 Daydream pending     → 打开 Daydream 卡片
3. 都没有                 → 普通聊天
```

## 2. 当前已有

### Runtime

`Buddy-Brain/apps/runtime/src/daydream.ts`

```text
DaydreamManager
  pending: Map<sessionId, DaydreamIdea>
  intercept(companionId, text)
  accept(sessionId, ideaId)
  reject(sessionId, ideaId)
```

当前行为：

```text
生成 Idea
  → 存 pending
  → 游戏里说一句“按 Y 说好”
  → 不进入主 reason
```

`Y` 现在是聊天；主人说“好/可以/去做”时，`InboxWorker` 的
`interceptOwnerInput` 把这句话换成 Idea 批准文本，才进入主 reason。

### Runtime API

已有：

```text
GET  /api/daydreams
POST /api/daydreams/enabled
POST /api/daydreams/run
POST /api/daydreams/accept
POST /api/daydreams/reject
```

`GET /api/daydreams` 当前返回每个 session 的：

```json
{
  "session_id": "local:...",
  "companion_id": "uuid",
  "name": "大肥鱼",
  "enabled": true,
  "can_dream": false,
  "state": "ready"
}
```

**待补一个字段**：

```json
"pending": {
  "id": "dream-...",
  "kind": "mine",
  "title": "...",
  "why": "...",
  "evidence": ["..."],
  "sketch": "...",
  "risk": "safe",
  "autonomy": "suggest",
  "priority": 70,
  "personaFit": 60,
  "dedupeKey": "...",
  "createdAt": 1790000000000
}
```

没有 pending 时为 `null`。

### Tauri UI

已有：

```text
BUDDY // DAYDREAMS
  [交给主脑] [丢弃]
```

Tauri 的卡片不是这次的目标；这次只做 Minecraft 客户端卡片。

## 3. 建议实现

### 3.1 Runtime：暴露 pending

文件：

```text
Buddy-Brain/apps/runtime/src/daydream.ts
```

在 `list()` 返回项里加：

```ts
pending: DaydreamIdea | null
```

值来自 `this.pending.get(session.sessionId) ?? null`。

不要新增接口。不要在这里做 UI 或轮询。

### 3.2 客户端数据层

新增：

```text
Buddy-Mod/buddy-api/common/src/client/java/com/buddymc/buddy/api/client/daydream/DaydreamCards.java
```

职责：

- 用 `java.net.http.HttpClient` 请求：

```text
GET http://127.0.0.1:8790/api/daydreams
```

- 解析 `daydreams[]` 里的 `pending != null` 项；
- 缓存成不可变列表；
- 提供：

```java
static void refreshAsync(Runnable done)
static List<Card> pending()
static void openIfPending(Runnable fallback)
static void accept(Card card, Runnable done)
static void reject(Card card, Runnable done)
```

`Card` 至少包含：

```java
record Card(
    String sessionId,
    String companionId,
    String name,
    String ideaId,
    String title,
    String why,
    List<String> evidence,
    String sketch,
    String risk
) {}
```

要求：

- HTTP 超时 2–3 秒；
- 解析失败/连接失败 → 空列表，不抛到客户端主线程；
- 所有 UI 调用回到 `Minecraft.getInstance().execute(...)`；
- 不阻塞客户端 tick；
- 不在每 tick 发请求。只在 `Y` 按下时刷新，或者最多 2 秒轮询一次缓存。

验收时允许写死：

```text
http://127.0.0.1:8790
```

后续可读系统属性：

```text
-Dbuddy.brain.url=...
```

### 3.3 卡片 Screen

新增：

```text
Buddy-Mod/buddy-api/common/src/client/java/com/buddymc/buddy/api/client/daydream/DaydreamScreen.java
```

要求：

- `extends Screen`；
- 居中面板，不是右上角 HUD；
- 每个 pending Agent 一张卡片；
- 每张卡显示：

```text
<Agent 名字>
<title>
why
证据：...
风险：safe / ask
[去做] [丢弃]
```

- 多张卡纵向排列；超出屏幕时至少支持上下切换或分页；
- `去做`：

```text
POST /api/daydreams/accept
{"session":"...","idea":"..."}
```

成功后关闭卡片，并刷新列表。

- `丢弃`：

```text
POST /api/daydreams/reject
{"session":"...","idea":"..."}
```

成功后关闭卡片，并刷新列表。

- 不能直接调用 MSP，也不能自己执行 Idea；执行只由 Runtime 的主 reason 做。

### 3.4 Y 键接入

文件：

```text
Buddy-Mod/buddy-api/common/src/client/java/com/buddymc/buddy/api/client/BuddyKeys.java
```

现有 Y 逻辑：

```text
有 ConsentCards.first() → 打开聊天回答 Consent
否则 → 打开当前交互对象的普通聊天
```

改成：

```text
有 ConsentCards.first()
  → 原逻辑

否则：
  DaydreamCards.openIfPending(
      fallback = 打开当前交互对象的普通聊天
  )
```

注意：

- `openIfPending` 是异步的；不要在 `tick()` 里阻塞；
- 如果客户端没有选中目标，但存在 Daydream pending，仍然必须能打开卡片；
- 如果 Runtime 离线/没有 pending，必须回退到普通聊天，不能卡住；
- 不要和 Consent 复用同一个 pending 队列。

## 4. 状态与边界

- 一个 Agent 同时最多一个 pending Idea；
- 批准后 pending 清除；
- 丢弃后 pending 清除；
- 过期 Idea（后续加 `expiresAt`）不得显示；
- Runtime 重启后 pending 丢失是允许的；开启状态已持久化；
- 卡片打开期间 Idea 不得自动执行；
- 卡片只做批准/丢弃，不编辑 Idea；
- 不做“以后都自动允许”；这属于后续自主策略。

## 5. 验收清单

必须逐条验证：

1. 没有 pending、没有 Consent：按 Y → 普通聊天。
2. 有 Consent：按 Y → Consent 聊天卡片，Daydream 不抢。
3. 有 pending：按 Y → 游戏内 Daydream 卡片，不打开普通聊天。
4. 卡片显示对应 Agent 名字、标题、原因、证据、风险。
5. 点 `去做` → Runtime 收到 accept → pending 清除 → 主 reason 才收到 Idea。
6. 点 `丢弃` → Runtime 收到 reject → pending 清除 → 主 reason 完全没收到。
7. 多 Agent 同时 pending → 每个 Agent 一张卡。
8. Runtime 停止时按 Y → 不崩溃，回退普通聊天。
9. 卡片打开/关闭不产生 LLM 调用。
10. 批准前检查 Runtime 日志：主 reason 不应出现该 Idea。

## 6. 不要做的事

- 不要把 Daydream 做成 `ConsentCards` 的一种，权限征询和白日梦是两套语义；
- 不要在主 reason 里渲染卡片；
- 不要让客户端自己执行挖矿/合成；
- 不要在每 tick 轮询 LLM；
- 不要新增第二套 Daydream 队列；
- 不要把卡片放到右上角 HUD；
- 不要在未批准时把 Idea 发进主 reason。

## 7. 交付文件

预计改动：

```text
Buddy-Brain/apps/runtime/src/daydream.ts                 pending 字段
Buddy-Mod/.../client/daydream/DaydreamCards.java         新增
Buddy-Mod/.../client/daydream/DaydreamScreen.java        新增
Buddy-Mod/.../client/BuddyKeys.java                      Y 优先级
（可选）语言文件                                           卡片文案
```

完成后跑：

```text
Buddy-Brain: pnpm --filter @buddy/runtime test
Buddy-Brain: pnpm --filter @buddy/runtime typecheck
Buddy-Mod:   gradle build（至少 client 编译）
```

最终行为只有一句：

> **Y 打开卡片；人点“去做”之前，Idea 不进入主循环。**
