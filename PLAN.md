# Buddy Brain — TypeScript 重写方案

> 版本：0.3（修正异步模型）  
> 日期：2026-11-27  
> 目标仓库：`AGENTS/Buddy`  
> 架构图：[`docs/architecture.svg`](docs/architecture.svg) · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)  
> 现状依据：`AGENTS/niq`（Go runtime）、`mc-demo/buddy-work`（Buddy 模组）、`mc-demo/bot/msp-ts`（MSP TypeScript 实现）  
> 0.3 修正：reason worker 不是 agent loop；body worker 拥有长任务；`park ≠ cancel`；触发源是事件而非“用户+完成”。

---

## 0. 一句话结论

**不把 niq 逐行翻译成 TypeScript，而是用 TS 重写它的 runtime 内核，专门服务 Minecraft。**

保留 niq 的三个思想——**Worker / Program / Event**——但砍掉所有非 MC 的部署形态（多项目 daemon、gateway、旧 WebUI、mac 菜单栏、cluster、发布链）。新的 TS runtime 作为 **Buddy 的大脑**，通过 **MSP** 驱动 `buddy-work` 模组里的身体；新 UI 用 **Tauri 2 + React 19**，只做 Minecraft 同伴的控制台。

```
Tauri 桌面端 ──HTTP/SSE──▶ Buddy Brain (TypeScript, Node)
                                  │  EventBus + Workers + reason()
                                  │
                                  └──MSP/TCP──▶ Buddy 模组（Java/NeoForge）
                                                    └── 服务端假玩家（身体）
```

**身体留在 Java 模组里，不重写。** 本方案重写的是 niq 这个「大脑 + runtime + UI」，不是 Minecraft 模组本身。TypeScript 也不适合重写模组（它依赖 NeoForge、`ServerPlayer`、原生寻路和方块状态）。

### 0.1 niq 的运行模型（必须遵守）

niq 的 reason **不是** `while (LLM → tool → LLM)` 的 agent loop。它是：

- 每个 worker 一个单线程事件循环（`watch`），事件到达 → `process(evt)`。
- `tryReason()` 在事件循环末尾判断 `needReason && !isReasoning`，然后 `go reason()` 跑**一次** LLM 调用；事件循环继续收事件。
- 一次 LLM 返回的 tool calls 被 `finishReasoning` 插入占位、`handleToolCalls` 分发、登记到 `RequestTracker`，然后 `reason()` 就结束了。**它不等工具完成。**
- 工具结果是 `request.completed/failed/rejected` 事件；当所有 pending 都 resolved，`needReason=true`，下一轮才开始。
- 工具还没回来时，新输入按 `input_mode` 处理：
  - `schedule`：只在空闲时开新一轮；
  - `append`：追加消息并开新一轮；pending 工具被 **parked**（不是取消，body 继续跑）；
  - `interrupt`：取消正在飞的 LLM 调用，开新一轮；pending 工具同样 parked。
- parked 工具的真实结果晚到 → `ResolveLate`，作为一条“迟到结果”写进 transcript；空闲时 `wakeIfIdle` 再开一轮。
- `message` 是 fire-and-forget；`run` 在 program worker 自己的 goroutine 里跑，reason 只把它当 pending request。
- 所以：**任务执行时，reason worker 仍可被新事件唤醒、继续推理、说话；任务不需要结束才能推理。**

代码位置：

- `core/impl/reason/worker.go:302` — `watch` 事件循环；
- `core/impl/reason/worker.go:321` — `tryReason` spawn `reason()`；
- `core/impl/reason/reason.go:22` — `reason()` 是一次 LLM 调用；
- `core/impl/reason/reason.go:607` — `handleToolCalls` 分发并登记，不阻塞；
- `core/impl/reason/process.go:180` — 三种 input_mode；`parkPending` / `ResolveLate`；
- `core/impl/reason/requesttracker/requesttracker.go:143` — `ParkAll` / `ResolveLate`；
- `core/impl/workers/program/execute.go:191` — `handleRun` 在独立 goroutine 跑脚本，worker 事件循环继续收 `request.*`。

**我上一版错在**：把 `TaskBridge.wait()` 放在 reason worker 里，把工具结果当成“下一轮的唯一触发”，这等于把 niq 退化成一个同步 agent loop；而且每只 Buddy 再套一个 loop，就会有 N 个同步 agent loop。正确做法是：**每只 Buddy 一个 reason worker（actor），body 任务在 body worker 的 goroutine 里跑；reason worker 只登记 pending request，不 await。**

---

## 1. 事实基础（已核对代码）

这些不是假设，是从现有代码里读到的：

| 事实 | 位置 |
|---|---|
| niq 是事件驱动 runtime：Worker / Program / Event 三概念 | `niq/README.md`、`core/itfs/event/event.go` |
| niq 的 Worker 通过总线收发事件，工具调用 = 事件类型 | `core/itfs/worker/worker.go`、`core/impl/baseworker/base.go` |
| niq 有完整 LLM provider、transcript、compaction | `core/itfs/llm/*`、`core/impl/reason/*` |
| Buddy 模组是 **body-only**：无内置 LLM、无 provider、无 MCP server，只走 MSP | `mc-demo/buddy-work/README.md`、`AGENTS.md` |
| Buddy 模组是 **客户端模组**（`Dist.CLIENT`），MSP 节点挂在 `ClientServices` | `BuddyContentNeoForgeClient.java`、`ClientServices.java` |
| MSP 节点默认 `127.0.0.1:8766`，node_id=`buddy`，无鉴权，可选 claim_token | `config/buddy/client/msp/msp_node.json`、`MspConfig.java` |
| MSP 有 15 个控制工具：list/claim/release/tools/guide/state/say/create/delete/call/do/task/tasks/wait/cancel | `MspTools.java` |
| 身体能力通过 `buddy_call` / `buddy_do` 调 `lua`、`skill`、`todo`、`memory` 等工具 | `ScriptTool.java`、`SkillTool.java`、`MemoryTool.java`、`TodoTool.java` |
| **已确认**：模组端 Agent 将被移除；记忆/技能/待办改由 runtime 自持；允许最小改模组 | 2026-11-27 决策 |
| `lua` 工具背后是约 148 个 `buddy.*` API 函数（status/move/work/build/fight/inv/scan/shape/…） | `buddy/common/src/main/java/.../tools/` |
| MSP 信号：`buddy.event`、`buddy.inbox`、`buddy.task`、`buddy.task.result`、`buddy.task.progress`、`buddy.consent`、`buddy.consent_cleared`、`buddy.seat`、`buddy.node`、`buddy.error` | `MspMode.java`、`MspTasks.java` |
| 任务有 started/progress/done/failed/cancelled/stalled、心跳、elapsed、task_id | `MspTasks.java` |
| 内置大脑的系统提示（guide）由人设 + API 索引 + 技能表 + 本能 + 记忆/对话/说话规则组成；外接大脑可通过 `buddy_guide` 原样取得 | `SystemPromptComposer.java`、`BuddyPrompts.java`、`MspTools.java` |
| MSP 没有代答 consent 的工具，征询必须在游戏内回答 | `MspConsent.java` |
| `msp-ts` 已有 M1+M2：TCP、4 字节大端分帧、HELLO/ACK、去重、PING/PONG、目录发现、请求-响应、发布-订阅；**未做**自动重连、鉴权、M3 模式层 | `mc-demo/bot/msp-ts/README.md` |

### 1.1 一个必须正视的部署事实

`MspMode` 挂在客户端 `ClientServices` 上，模组 entrypoint 是 `Dist.CLIENT`。这意味着：

> **每一具身体都需要一个持续在线的 Minecraft 客户端（装了 Buddy + MSP 已启用），而不是一个纯服务端插件。**

假玩家本身在服务端，但驱动它的 MSP 节点在客户端。客户端断线，身体就没了。

**已确认（2026-11-27）：接受「每具身体一个持续在线的客户端」；brain 与客户端同机运行。** 因此三种形态在 v1 的实现方式：

| 形态 | 部署 | 说明 |
|---|---|---|
| 玩家贴身同伴 | **同机**：MC 客户端 + Tauri + runtime | 最自然，MSP 走 loopback |
| 服务器常驻机器人 | **同机**（机器可以是服务器/VM）：常驻 MC 客户端 + runtime | 客户端必须在线；不是纯服务端模组 |
| 自主运维/建筑 | 同机 + Goal/Scheduler | 人可以不在，UI 只做监督 |

如果未来要「纯服务端、不开客户端」，需要改 Buddy 模组把 MSP/身体下沉到服务端——那是另一个项目，不在本方案 v1 范围。

---

## 2. 目标与非目标

### 2.1 目标

1. **TS runtime**：事件总线、Worker 生命周期、事件/转录持久化、LLM provider、reason loop、上下文压缩、任务桥、策略/审计。
2. **MSP 接入**：连接/发现/claim、工具调用、任务生命周期、信号路由、断线重连、多端点。
3. **每只 Buddy 一个 reason worker**：独立转录、tracker、记忆索引、策略；共享 body worker 的 MSP 连接。
4. **MC 专用系统提示**：runtime 自持 persona / skills / 规则；模组只提供只读 API 索引。过渡期可继续用 `buddy_guide`，模组 Agent 移除后切到 `buddy_api_index`。
5. **Tauri 新 UI**：只服务 MC——同伴名册、对话、计划、工具回执、身体状态、背包、附近实体、任务、征询通知、事件流、设置。
6. **可无头运行**：runtime 是独立 Node 服务，Tauri 只是客户端；远程/服务器模式不依赖桌面。
7. **可测试**：用 `msp-ts` 起假 MSP 节点，不装 Minecraft 也能跑集成测试。

### 2.2 非目标（v1 明确不做）

- 不重写 Buddy 模组、不改 NeoForge/寻路/方块逻辑。
- 不移植 niq 的 gateway / 多项目 daemon / cluster / 旧 WebUI / TUI / mac 菜单栏 / 发布链。
- 不做 Bedrock（模组只支持 NeoForge 1.21.1）。
- 不做 Minecraft 世界渲染/3D 地图；UI 只展示数据，后续可加 2D 俯视扫描图。
- 不做 embeddings/RAG 向量库；v1 用结构化笔记 + 转录 + 关键词检索。
- 不做 UI 代答 consent（MSP 没有该工具；主人在游戏内答）。
- 不做多租户 SaaS 鉴权；v1 是单用户 + token。
- 不做模组大改；允许只读 API 索引等最小改动（已确认）。

---

## 3. 总体架构

```
┌─────────────────────────────────────────────────────────────────────┐
│ apps/desktop (Tauri 2 + React 19)                                   │
│  Companions · Chat · Plan · Tools · Body · Tasks · Events · Settings │
└───────────────────────────┬─────────────────────────────────────────┘
                            │ HTTP + SSE (127.0.0.1, Bearer token)
┌───────────────────────────▼─────────────────────────────────────────┐
│ apps/runtime (Node 22.6+, TypeScript)                               │
│                                                                     │
│  ┌────────────┐   ┌────────────────┐   ┌──────────────────────────┐ │
│  │ iface      │   │ inbox /        │   │ timer / scheduler        │ │
│  │ worker     │   │ perception     │   │ worker (v1.5)            │ │
│  └─────┬──────┘   └───────┬────────┘   └────────────┬─────────────┘ │
│        │ worker.input     │ worker.input            │ worker.input  │
│  ┌─────▼───────────────────▼─────────────────────────▼────────────┐ │
│  │ EventBus (in-process, typed, request/reply + pub/sub)          │ │
│  └─────┬───────────────────┬─────────────────────────┬────────────┘ │
│        │                   │                         │              │
│  ┌─────▼───────────────┐   │   ┌─────────────────────▼───────────┐  │
│  │ reason worker A     │   │   │ body facade A/B（每只 Buddy）   │  │
│  │  watch + tryReason  │   │   │  shared MspLink / claim / catalog│  │
│  │  reason() one-shot  │   │   │  lua → buddy_do → task_id       │  │
│  │  RequestTracker     │   │   │  task_id ↔ RequestId            │  │
│  │  pending / parked   │   │   │  task.result → request.completed│  │
│  │  input modes        │   │   │  task.progress → request.progressed
│  │  transcript/compact │   │   │  request.cancel → buddy_cancel  │  │
│  └─────────────────────┘   │   └─────────────────────┬───────────┘  │
│  ┌─────────────────────┐   │                         │ MSP/TCP      │
│  │ reason worker B     │   │                         │              │
│  └─────────────────────┘   │                         │              │
│  Library (memory/skills/todo) · Store · LLM providers               │
└─────────────────────────────────────────────────────────────────────┘
                                                     │
                                      ┌──────────────▼──────────────┐
                                      │ Buddy mod (Java/NeoForge)   │
                                      │  MSP node + fake player     │
                                      │  lua + buddy.* API          │
                                      └─────────────────────────────┘
```

---

## 4. 关键设计决策

| # | 决策 | 理由 |
|---|---|---|
| D1 | **重写内核，不逐行移植** | niq 63k 行 Go 里大半是非 MC 部署形态；MC 只需要 event/worker/reason/provider/store 这一小片 |
| D2 | **单进程事件总线，MSP 作为唯一边界** | LLM/工具/UI 都是 I/O 密集；Node 事件循环足够。跨进程只会增加延迟和部署复杂度 |
| D3 | **每只 Buddy 一个 reason worker（actor），不是 agent loop；body worker 按 MSP endpoint 共享** | reason worker 只登记 pending request；body worker 在自己的 goroutine 等 MSP task；多个 reason worker 通过事件协作 |
| D4 | **LLM 只看到 7 个工具，不暴露 148 个 Lua API** | 与模组内置大脑一致：`lua` 是唯一动作工具，API 在 `<api>` 索引 + `buddy.api.help` 里渐进披露；工具 schema 省 token |
| D5 | **系统提示 = runtime 自持 + 模组只读 API 索引** | 模组端 Agent 将移除；runtime 必须拥有 persona/skills/rules。过渡期可复用 `buddy_guide`，之后切 `buddy_api_index` |
| D6 | **`lua` 是 pending request，不是同步调用** | reason 分发后立即继续收事件；结果/进度/取消都是事件；body worker 在独立 goroutine 等 MSP task（复刻 `program.handleRun`） |
| D7 | **记忆/技能/待办由 runtime 自持** | 用户已确认模组端 Agent 移除；runtime 存 `~/.buddy/agents/<id>/`，不再依赖模组 `memory`/`skill`/`todo` |
| D8 | **Tauri 只是 runtime 的客户端** | runtime 同机独立运行；桌面端可换；UI 不绑死在 sidecar 里 |
| D9 | **msp-ts 直接复用/内嵌，不重写协议** | 已有字节级互通实现；只补 supervisor/reconnect/typed wrapper |
| D10 | **默认 DeepSeek，兼容 Anthropic / OpenAI-compatible** | 用户已确认默认 provider 为 DeepSeek；provider 层保持可插拔 |
| D11 | **不引入原生 Node 模块** | Tauri sidecar 打包最怕 `better-sqlite3` 这类 ABI；用 Node 内置 `node:sqlite` |
| D12 | **MSP 只绑 loopback + claim_token** | MSP 无鉴权；绝不暴露公网 |
| D13 | **park ≠ cancel** | 新一轮推理 park pending 工具只是 reason 不再等；body 的任务继续跑；只有 abort/stop 才发 `request.cancel` → `buddy_cancel` |
| D14 | **触发源是事件，不是“用户+完成”两种** | 工具结果、迟到结果、timer、urgent、peer message、进度/stall、压缩完成、能力变化都能触发；`input_mode` 决定侵入程度 |

---

## 5. 概念映射：niq → Buddy Brain

| niq (Go) | Buddy Brain (TS) | 说明 |
|---|---|---|
| `Event`（type/source/target/request_id/trace_id） | `Event` 同形 | 保留请求-响应配对语义 |
| `Worker` / `ManagedWorker` | `Worker` / `ManagedWorker` | `start/stop/snapshot/restore` |
| `BaseWorker` 的 `ReplyCompleted` | `BaseWorker.reply()` | `request.completed/failed/rejected/progressed` |
| `EventStore`（SQLite） | `EventStore`（`node:sqlite`） | 追加、按 Agent/类型/时间查询、重放 |
| `Program`（prompt/script） | `Program` + body 的 `lua` | 运行时 playbook；MC 脚本由 body worker 跑 |
| `reason` worker（watch / tryReason / reason / tracker / input modes） | `ReasonWorker` | **必须保留异步语义**：一次 LLM 调用，不 await 工具 |
| `requesttracker`（Pending/Parked/Late） | `RequestTracker` | `ParkAll` / `ResolveLate` / `Resolved` |
| `message` / `request` / `run` | 同名 self-tool | `message` 是 append；`request` 走 tracker；`run` 可映射到 body `lua` |
| `iface` worker（human I/O） | `IfaceWorker` | Tauri 是它的 backend；UI 发 `worker.input` |
| `timer` worker | `TimerWorker` | round timeout / 提醒 / 周期唤醒 |
| `llm.LLMProvider` | `LlmProvider` | DeepSeek（默认）/ Anthropic / OpenAI-compatible |
| `workerctl` | `Supervisor` | 启停/重启/快照 |
| `busctl` + identity | `BodyRegistry` + `BodyWorker` facade | MSP claim 即身份；facade 按 Buddy 隔离 |
| `app/client/webui` | `apps/desktop`（Tauri） | 全新 MC 专用 UI |
| `app/standalone/gateway` | `apps/runtime` 的 HTTP API | 不再有多项目代理 |
| `workspace/host/mcp` workers | **不移植**；`timer` 移植为 timer worker | v1 不需要文件系统工具 |
| `app/standalone/project` 多项目 | **不移植**；一个 runtime 管 N 个 Body | 部署形态简化 |

---

## 6. 运行时内核设计

### 6.1 事件与总线

```ts
// packages/core/src/event.ts
export type EventType =
  // 通用 worker 协议（niq 同名）
  | "worker.ready" | "worker.gone" | "worker.discover"
  | "worker.input" | "worker.abort"
  // 请求-响应配对：requestId = LLM tool_call id
  | "request.completed" | "request.failed" | "request.rejected"
  | "request.progressed" | "request.cancel"
  // 推理生命周期（流式增量是 transient）
  | "reason.start" | "reason.end" | "reason.response"
  | "reason.thinking_delta" | "reason.text_delta" | "reason.interrupted"
  // reason 的 self-tools / 扩展
  | "message" | "request" | "context.compress"
  | "memory" | "skill" | "todo"
  // 定时器
  | "timer.timeout"
  // body worker（MSP 适配）
  | "body.connected" | "body.disconnected" | "body.error"
  | "body.seat" | "body.node" | "body.event" | "body.inbox"
  // UI 专用（不喂 LLM）
  | "ui.state" | "ui.task" | "ui.plan" | "ui.memory" | "ui.consent"
  | "system.error";

export interface Event<T = unknown> {
  id: string;              // UUIDv7，可排序
  type: EventType;
  source: string;          // agentId / bodyId / "runtime" / "ui"
  target?: string;         // 定向
  payload: T;
  requestId?: string;      // 请求-响应对
  traceId?: string;        // 一轮 reason 的 trace
  timestamp: number;
  transient?: boolean;     // 流式增量：只推 UI，不落库
}
```

总线实现要点：

- **同步分发 + 异步 handler 队列**：保证事件顺序；一个 handler 抛错不影响其他订阅者。
- **模式匹配**：`*`、`Prefix.*`、精确匹配，沿用 niq 的 `PatternMatches` 语义（含「空模式不匹配任何东西」的 fail-closed）。
- **request/reply**：`request(event, timeout)` 返回 Promise；`reply` 事件按 `requestId` 兑现；超时 reject。
- **不引入外部 broker**：v1 全部 in-process；未来如果 UI 要远程，只把 SSE 暴露出去，不让 Worker 跨进程。

### 6.2 Worker 与生命周期

```ts
export interface Worker {
  readonly id: string;
  start(ctx: AbortSignal): Promise<void>;
  stop(): Promise<void>;
}

export interface ManagedWorker extends Worker {
  snapshot(): Promise<Uint8Array>;
  restore(state: Uint8Array): Promise<void>;
}
```

- `Supervisor`：注册 worker、启动/停止、崩溃重启（指数退避）、状态机 `starting/running/stopping/stopped/failed`。
- **v1 不做进程级 worker**：所有 MC worker 都是 in-process；只有 MSP BodyLink 是 I/O 边界。
- **快照粒度**：reason worker 的 transcript + request tracker（pending/parked）+ programs；body worker 的 `task_id ↔ RequestId`；目标、UI 可恢复状态；不序列化 LLM 流。

### 6.3 存储

`node:sqlite`（Node 22.5+ 内置，免原生 ABI）。运行时索引在 `~/.buddy/runtime.db`；每个 reason worker 的转录在 `~/.buddy/agents/<id>/transcript.db`，便于单独导出/迁移。

```sql
-- runtime.db
events(id TEXT PRIMARY KEY, type TEXT, source TEXT, target TEXT,
       request_id TEXT, trace_id TEXT, payload TEXT, ts INTEGER, transient INTEGER);
tasks(task_id TEXT PRIMARY KEY, agent_id TEXT, tool TEXT, state TEXT,
      args TEXT, result TEXT, error TEXT, created_at INTEGER, updated_at INTEGER);
audit(id TEXT PRIMARY KEY, agent_id TEXT, kind TEXT, detail TEXT, ts INTEGER);
agents(id TEXT PRIMARY KEY, name TEXT, config TEXT, state TEXT);

-- agents/<id>/transcript.db
transcripts(seq INTEGER PRIMARY KEY, role TEXT, content TEXT,
            tool_call_id TEXT, ts INTEGER);
plans(seq INTEGER PRIMARY KEY, items TEXT, ts INTEGER);
```

- 事件默认落库；`transient=true` 的流式增量只推 UI。
- 转录按 reason worker 追加；tool call 与 tool result 必须成对，压缩时保留配对。
- 提供 `export`：某个 reason worker 的完整 JSONL（故障排查/评测）。
- 日志用 `pino`，按天滚动，脱敏 API key。

### 6.4 配置

`~/.buddy/config.json`（0600）：

```jsonc
{
  "server": { "host": "127.0.0.1", "port": 0, "token": "..." },
  "bodies": [
    {
      "id": "local",
      "kind": "msp",
      "host": "127.0.0.1",
      "port": 8766,
      "nodeId": "buddy",
      "nodesDir": "C:/Users/asus/.msp/nodes",
      "claimToken": "",
      "reconnect": { "minMs": 500, "maxMs": 15000 }
    }
  ],
  "providers": {
    "deepseek":  { "apiKey": "${DEEPSEEK_API_KEY}", "baseURL": "https://api.deepseek.com" },
    "anthropic": { "apiKey": "${ANTHROPIC_API_KEY}", "baseURL": null }
  },
  "agents": {
    "default": {
      "provider": "deepseek",
      "model": "deepseek-chat",
      "maxSteps": 30,
      "maxTokensPerTurn": 64000,
      "reasoningDisplay": "summarized"
    }
  },
  "policy": { "ownerOnly": true, "allowlist": [], "maxTaskMinutes": 30 }
}
```

- 支持 `${ENV}` 展开，密钥不落明文（或落 0600 文件并明确提示）。
- Tauri 端只持有 runtime 的 Bearer token；provider key 由 runtime 持有。
- `deepseek-reasoner` 可作为备用模型；Anthropic 的 `effort` 等参数只在该 provider 下生效。

---

## 7. 身体接入：MSP BodyLink

### 7.1 连接、发现、claim

`packages/msp`：内嵌/引用 `mc-demo/bot/msp-ts`（MIT，保留 LICENSE），补：

1. **`BodyLink` supervisor**
   - 启动时 `MSPNode("buddy-brain", { nodesDir, host: "127.0.0.1" })`。
   - 优先从 `nodes_dir` 发现 `buddy`；发现不到直接 dial `127.0.0.1:8766`。
   - 连接成功 → `buddy_list` → 对每只 Buddy `buddy_claim`（带 claimToken）。
   - 连接断开 → 指数退避重连 → 重新 list/claim → 重新订阅。
2. **peer 校验**：只接受 node_id=`buddy`（可配置）；校验 frame 上限；不信任 peer manifest 的任意字段。
3. **心跳**：msp-ts 已有 PING/PONG；BodyLink 额外维护 `lastSignalAt`，超过 `staleMs` 主动重连。
4. **多端点**：`BodyRegistry` 管理 N 个 `{bodyId, host, port, nodeId}`，每个一个共享 `MspLink`（连接/claim/信号）；每只 Buddy 一个 body facade，负责自己的 companion 路由和 task 表。reason worker 绑定到 `bodyId + companionId`。

### 7.2 工具面

LLM 可见的工具有两类。

**A. 控制工具（runtime 内部用，不直接给 LLM）**

| 工具 | 用途 |
|---|---|
| `buddy_list` | 发现身体上的同伴 |
| `buddy_claim` / `buddy_release` | 占用/释放驾驶席 |
| `buddy_create` / `buddy_delete` | 召唤/遣散 |
| `buddy_tools` | 拉取身体工具清单（`lua` / MCP 工具） |
| `buddy_guide` / `buddy_api_index` | 过渡期 guide；模组 Agent 移除后只读 API 索引 |
| `buddy_state` | 拉取 `<runtime_state>` |
| `buddy_task` / `buddy_tasks` / `buddy_wait` / `buddy_cancel` | 任务查询/等待/取消 |

**B. LLM 工具（7 个 + `request` 逃生口）**

| 工具 | 实现 | 说明 |
|---|---|---|
| `lua` | `buddy_do({tool:"lua", args:{code}})` | 主动作；程序可调用 148 个 `buddy.*` API |
| `skill` | runtime 技能库 | 读 `~/.buddy/agents/<id>/skills/` |
| `todo` | runtime store | 写/替换计划 |
| `memory` | runtime store | 记/读/忘笔记 |
| `say` | `buddy_say({companion,text})` | 在游戏里说话 |
| `state` | `buddy_state({companion})` | 需要时主动读身体状态；每轮也会自动注入 |
| `message` | niq 内置 self-tool | fire-and-forget，向另一个 reason worker 发 `worker.input(append)` |
| `request` | niq 内置 self-tool（可选） | 对未列入工具表的 capability 的逃生口；走 tracker |

> 为什么只有这几个：把 148 个 API 逐个暴露给 LLM 会让工具表爆炸、破坏缓存前缀，也与模组设计相悖。`skill`/`todo`/`memory` 是 runtime 自持的脑侧工具，不是身体工具；模组端 Agent 移除后它们不再经过 MSP。`message`/`request` 是 niq 默认 reason worker 的 self-tool，保留它们才能做 peer 协作和逃生调用。

`buddy_tools` 里如果有 MCP 远程工具（模组已支持），runtime 可以额外透传，作为「模组生态」的扩展点；v1 默认只暴露上述 7 个，MCP 工具按需开启。

### 7.3 信号面

`BodyLink` 订阅 `buddy.**`，归一化为内部事件：

| MSP path | 内部事件 | 用途 |
|---|---|---|
| `buddy.event` | `body.event` / `worker.input` | 主人说话、受伤、死亡等；inbox 决定 append/interrupt |
| `buddy.inbox` | `body.inbox` / `worker.input` | 成批渲染的收件箱文本 |
| `buddy.task` | `ui.task` | 任务开始（UI） |
| `buddy.task.progress` | `request.progressed` / `ui.task` | 心跳、elapsed、`state_text`；默认只推 UI |
| `buddy.task.result` | `request.completed/failed` / `ui.task` | done/failed/cancelled/stalled；按 RequestId 配对 |
| `buddy.consent` | `ui.consent` | 征询通知（只能游戏内答） |
| `buddy.consent_cleared` | `ui.consent` | 征询撤销 |
| `buddy.seat` | `body.seat` | 同伴上线/下线 |
| `buddy.node` | `body.node` | peers/claims/running_tasks/main_thread_ms |
| `buddy.error` | `body.error` | 节点内部错误 |

Payload 形态（来自 `MspMode.java` / `MspTasks.java`）：

```jsonc
// buddy.event
{ "companion": "...", "name": "Alex", "type": "owner_chat", "text": "<query>...",
  "urgent": true, "ts": 1795663125, "id": "..." }

// buddy.task.result
{ "task_id": "t-42", "companion": "...", "name": "Alex", "tool": "lua",
  "state": "done", "elapsed_ms": 34210, "result": {...} }

// buddy.consent
{ "id": 7, "companion": "...", "companion_name": "Alex",
  "doing": "break a chest", "remembers": ["..."] }
```

### 7.4 body worker 与 request 生命周期

reason worker 只做两件事：把 `lua` 作为一次 request 发出去，登记到 tracker；然后继续收事件。真正等 MSP task 的是 body worker 的独立 goroutine（复刻 `program.handleRun`）。

```
reason worker                 body worker                    MSP
    │ tool_call lua               │                             │
    ├─ tracker.Add(r1) ──────────▶│ buddy_do(tool=lua) ────────▶│ task t-42
    │  (本轮结束，不等)            │ 起 goroutine 等 result        │
    │◀─ request.progressed(r1) ───┤◀──── buddy.task.progress ────┤
    │  (只推 UI，不喂 LLM)         │                             │
    │◀─ request.completed(r1) ────┤◀──── buddy.task.result ─────┤
    │  tracker 解析 → 下一轮       │                             │
```

规则：

- **`lua`/长工具**：`buddy_do`；body worker 记录 `task_id ↔ RequestId`；`buddy.task.result` → `request.completed/failed`（同一个 RequestId）；`buddy.task.progress` → `request.progressed`（UI）+ 策略性 `worker.input(append)`。
- **快工具**（`say`/`state`/claim 等）：`buddy_call`，立即 `request.completed`。
- **取消**：`request.cancel`（reason abort/recall 或 UI stop）→ `buddy_cancel(task_id)`；这是唯一会停 body 任务的路径。
- **不要在 reason worker 里 `await`**。reason 的 `tryReason` 只判断 `needReason`；body 的结果是事件。
- **park ≠ cancel**：reason 侧 pending 被 park 只代表“不再等”，body 的 task 继续；完成时按迟到结果 `ResolveLate` 处理。
- **并发**：MSP 每只 Buddy 的 task 是 FIFO；reason 可以在一轮里发多个 tool calls（并行请求），body 分别映射。
- **进度**：心跳默认只进 UI；`stalled`/`blocked`/有意义变化才由 inbox 发 `append`。
- **重启对账**：body worker 用 `buddy_tasks` 恢复未决映射；reason 从 snapshot 恢复 tracker/transcript 占位；无法恢复的标记 lost。
- **不要**用 `buddy_call` 跑 `lua`：4s 后它返回 running 状态，你会误以为工具已完成。

### 7.5 断线、claim 与恢复

- `buddy_claim` 是按连接（`MspConnection`）记的；断线后 claim 自动释放（`releaseAll`）。
- 重连后必须重新 claim；`cancel_on_release=true` 会取消该连接上的运行任务。
- reason worker 的未决请求在断线时 park/interrupted，并注入一条系统事件给 LLM；不要静默丢掉。
- 服务器/客户端重启：MSP node 重新出现 → BodyRegistry 重新发现 → 重新 claim → 重新拉 guide/tools/state。
- 建议在 UI 显示 `body.node` 的 `main_thread_ms`；客户端主线程卡住 >10s 会发 `buddy.error`。

---

## 8. Buddy 的 worker 编排

### 8.1 每只 Buddy 是一组 worker，不是 BuddyAgent

`BuddyAgent` 不是 niq 的概念，是我上一版生造出来的同步封装。正确的拆法是 worker 集合：

| worker | 作用 | 粒度 |
|---|---|---|
| **`reason`** | niq 的推理机制：事件循环 + 一次性 `reason()` + request tracker + transcript | 每只 Buddy 一个 |
| **`body`** | MSP 适配：工具目录、`lua`/`say`/`state`、MSP task ↔ caller/RequestId | 每只 Buddy 一个 facade；共享每个 endpoint 的 `MspLink` |
| **`inbox`** | 把 `buddy.event/inbox/task.progress/consent` 归一化、去重、合并；决定哪些值得触发一轮推理 | 每只 Buddy 或每个 endpoint 一个 |
| **`iface`** | Tauri/游戏聊天的入口：`worker.input`、`worker.abort`、UI 事件流 | 整个 runtime 一个 |
| **`library`** | runtime 自持的 memory / skills / todo；也可以先做成 reason 的 self-extension | 每只 Buddy 一个 |
| **`timer`** | round timeout、提醒、周期唤醒；`timer.timeout` / `worker.input(append)` | 整个 runtime 一个 |
| **`policy`** | ownerOnly、预算、危险动作、审计、kill switch | v1.5；v1 先放在 body/iface |

**关键：reason worker 不拥有任务。** 它把 `lua` 当一次 request 发出去，登记到 tracker，然后继续收事件；body worker 在自己的 goroutine 里等 MSP task，结束时回 `request.completed`。这正是 niq `program.handleRun` 的做法（`core/impl/workers/program/execute.go:191`：`handleRun` 起独立 goroutine 跑脚本，worker 的事件循环继续收 `request.*`）。

```
reason worker A ── event bus ── body worker ── MSP ── Buddy A
reason worker B ── event bus ── body worker (same endpoint) ── Buddy B
```

生命周期：

1. `buddy.seat` online → 创建/恢复 reason worker（加载 snapshot：transcript + tracker + programs/readme）。
2. body worker 连接/claim → 发布工具能力（`lua`/`say`/`state`/MCP）。
3. 拼系统提示：runtime persona / skills / rules + 模组只读 API 索引（过渡期用 `buddy_guide`）。
4. 加载 runtime 记忆索引 → 作为 `<memory>` 注入（变化/压缩后重贴）。
5. `buddy.seat` offline → 停止 reason worker；未决请求标记 parked/interrupted，保留转录；body 侧任务按 `cancel_on_release` 处理。

### 8.2 系统提示：runtime 自持 + 模组 API 索引

```
┌ 稳定前缀（缓存） ─────────────────────────────────────┐
│ runtime persona（人设）                               │
│ runtime skills 索引（<available_skills>）             │
│ 模组只读 API 索引（buddy_api_index）                  │
│   <api> … </api> / 模块 / 函数帮助入口                │
│ runtime 操作规则                                      │
│   多 Agent 协作（v1.5） / 自主目标（v1.5）            │
│   安全 / 审计 / 停止规则                              │
└───────────────────────────────────────────────────────┘
┌ 每轮注入（不缓存） ───────────────────────────────────┐
│ <memory>索引</memory>（变化时）                       │
│ <events>…</events>（收件箱）                          │
│ <query>主人原话</query>                               │
│ <runtime_state>…</runtime_state>（最后）              │
└───────────────────────────────────────────────────────┘
```

要点：

- **模组只提供 API 索引，不提供人设/记忆/技能**。模组端 Agent 移除后，`buddy_guide` 只保留「身体怎么干活」的只读部分，或换成更窄的 `buddy_api_index`。
- 过渡期（模组 Agent 尚未移除）可以直接用 `buddy_guide` 作为起点；把其中的人设/记忆/技能段落视为可替换，逐步迁到 runtime。
- `<runtime_state>` 每轮现拉，**不进历史**（避免旧状态污染）。
- `<memory>` 只在索引变化时注入；压缩/清空后重贴。
- 说话规则由 runtime 持有（可参考模组 `SPEAKING`），放在稳定前缀末尾。
- 如果 API 索引过长，按模块分段缓存；先测量 token。

### 8.3 Reason worker 的运行模型（不是 agent loop）

```
事件到达
  │
  ▼
process(evt)                      ← 单线程事件循环（watch）
  ├─ worker.input   → 转 transcript 输入，按 input_mode 处理
  ├─ request.*      → tracker 解析；全部 resolved → needReason=true
  ├─ timer.timeout  → 记录超时，append 一轮
  ├─ worker.abort   → 取消当前 LLM 调用；park 所有 pending；发 request.cancel
  ├─ worker.ready/gone → 更新能力/工具表
  └─ extension      → message / request / memory / skill / todo / context.compress
  │
  ▼
tryReason()                       ← 事件循环末尾
  ├─ !needReason || isReasoning → 返回
  └─ needReason && !isReasoning → go reason()   ← 一次 LLM 调用
                                      │
                                      ├─ 流式 text/thinking → reason.text_delta / thinking_delta
                                      ├─ 最终 message → transcript
                                      ├─ tool_call → 插入占位 + dispatch + tracker.Add
                                      └─ 本轮结束（不等工具）
```

**一次 `reason()` 只做一次 LLM 调用。** 它不包含 `while (tool → LLM)`；下一轮由事件触发：

| 触发 | 行为 |
|---|---|
| 所有 pending 工具 resolved | `needReason=true`，自然下一轮 |
| parked 工具的迟到结果 | `ResolveLate` → 写一条“迟到结果”上下文 → `wakeIfIdle` |
| `worker.input`（人/peer/timer） | `schedule` 空闲才开；`append` 追加并置 `needReason`（下一轮 `prepareReasoning` 时 park pending）；`interrupt` 取消当前 LLM 再置 `needReason` |
| `timer.timeout` | append 一轮，处理超时 |
| context.compress 完成 | `TryReason` |
| `worker.abort` | 取消 LLM、park pending、发 `request.cancel`（body 映射到 `buddy_cancel`） |

**park ≠ cancel。** pending 工具被 park 只是 reason 侧“不再等它”；body worker 的任务继续跑。任务完成时回 `request.completed`，reason 作为迟到结果接收。这是“边做事边思考”的关键。

### 8.4 触发源：不止“用户”和“任务完成”

| 来源 | 事件 | input_mode / 处理 | 是否喂 LLM |
|---|---|---|---|
| 主人在游戏里说话 | `buddy.event` → inbox | `append`（普通）；`interrupt`（“停/回来”） | 是 |
| Tauri 发消息 | iface → `worker.input` | UI 选择 `schedule`/`append`/`interrupt` | 是 |
| 另一个 reason worker | `message` | `append` | 是 |
| 定时提醒 | timer → `worker.input` | `append`（无 mode 默认 append） | 是 |
| 工具全部完成 | `request.completed` | tracker resolved → `needReason` | 是 |
| parked 工具迟到完成 | `request.completed` | `ResolveLate` + `wakeIfIdle` | 是 |
| 有意义进度 / stalled / blocked | body/inbox | `append`（策略决定） | 是 |
| 受伤 / 死亡 / 被攻击 | `buddy.event` urgent | `interrupt` | 是 |
| 普通心跳 / task.progress | body/inbox | 只推 UI | 否 |
| 征询 | `buddy.consent` | 只通知 UI；不代答 | 否 |
| 能力变化（工具有变） | `worker.ready/gone` | 更新工具表 | 否 |
| 上下文压缩完成 | self | `TryReason` | 是 |
| 停止按钮 | iface → `worker.abort` | park + `request.cancel` → `buddy_cancel` | 是 |
| 目标/定时巡检（v1.5） | scheduler → `worker.input` | `append` | 是 |

### 8.5 “边做事、边说话、边推理”的时间线

```
owner ──"去挖铁"──▶ iface ──worker.input(append)──▶ reason
reason: tryReason → reason()（第 1 次 LLM）
        └─ text "好，这就去" + tool_call say + tool_call lua
           ├─ say  → body → buddy_say（立即完成）
           └─ lua  → body → buddy_do → task t-42，登记 pending r1
body: t-42 继续跑（寻路/挖矿…）

owner ──"顺便熔了"──▶ iface ──worker.input(append)──▶ reason
reason: needReason=true → tryReason → prepareReasoning()
        └─ park r1（只是不再等；body 的 t-42 继续跑）
        └─ reason()（第 2 次 LLM）：读取新指令，继续说话/推理
           └─ 可以再发 say / 新的 lua，或只回答

body: t-42 完成 → request.completed(r1)
reason: handleToolResult → ResolveLate(r1) → 写入“迟到结果”上下文
        → wakeIfIdle → 第 3 次 LLM 看到“铁挖完了”，继续收尾/汇报
```

要点：

- **说话不依赖任务结束**：`say` 是快速 request，和 `lua` 同一轮并行分发；新一轮推理也能在任务进行中发生。
- **任务不被推理打断**：`append`/`interrupt` 只影响 reason 的 LLM 调用和 tracker（park），不会 cancel body 的 MSP task。
- **只有 abort/停止** 才通过 `request.cancel` 让 body 调 `buddy_cancel` 停任务。
- **进度不是每一条都喂 LLM**：body 把 progress 推给 UI；inbox 只在 stalled/blocked/有意义变化时发 `append`，避免上下文爆炸。
- **超时看门狗**：reason 在 dispatch 工具时如果模型没有自带 timeout，就 arm 一个 `timer.timeout`；body 一直不回也不会把 reason 卡死。

### 8.6 记忆、技能、待办（runtime 自持）

- **记忆**：runtime 是真源，落在 `~/.buddy/agents/<id>/memory/*.md`；索引注入 `<memory>`，`memory.updated` 刷新 UI。首次启动可从模组旧目录 `config/buddy/client/companions/<id>/memory/` 一次性导入。
- **技能**：runtime 技能库 `~/.buddy/agents/<id>/skills/*.md`（frontmatter + 正文），索引进 `<available_skills>`；`skill` 工具按需加载。首次可从模组 `config/buddy/skills/` 导入。
- **待办**：runtime store 保存计划；`todo` 工具写入，runtime 解析 `[ ]/[>]/[x]/[-]` 并发 `plan.updated` 给 UI。
- **runtime 级 program**：放「多 Agent 协作」「自主目标」「安全策略」这类与身体无关的 playbook；MC 玩法技能也在 runtime 技能库里。
- **跨 Agent 共享记忆**：v1.5 用 runtime SQLite 存「共享事实」（基地坐标、公共箱子、分工），通过 `message`/system 注入；不要让每只 Buddy 各记一份互相矛盾的世界事实。
- **迁移原则**：模组端 Agent 移除后，模组不再写 memory/skill/todo；runtime 是唯一写入方，避免双真源。

### 8.7 三种形态的装配

| 形态 | 装配 | 关键行为 |
|---|---|---|
| **玩家贴身同伴** | 1 body worker + 1 reason worker + inbox/iface | 跟随主人、响应 `<query>`、主动告警；低频 `buddy_state` |
| **服务器常驻机器人** | 1 MspLink（N claims）+ N body facades + N reason workers | 名册、claim、任务分配；Coordinator 只是另一个 reason worker |
| **自主运维/建筑** | 1 MspLink + N body facades + N reason workers + goal/timer worker | 目标队列、定时唤醒、空闲巡检、失败重试；人不在也能跑 |

`Goal/Scheduler worker`（v1.5）：

- 目标 = `{id, description, acceptance, deadline, priority, status}`。
- 到点/事件触发时，向对应 reason worker 发 `worker.input`（`input_mode: append`）；**不直接调用 LLM，也不在 reason 里塞循环**。
- 目标持久化；重启恢复；UI 展示进度。
- **不做**开放式「永远自主」；必须有预算、停止条件、人工 kill switch。

### 8.8 多 Agent 协作（v1.5）

借用 niq 的「协作即扩展」：Worker 之间只通过事件通信。

- **`message`**（niq 内置）：fire-and-forget 的 `worker.input`，`input_mode: append`；对方不会被打断，只是被追加一条补充并排新一轮。这是 reason worker 之间说话/协作的默认方式。
- **`request`**（niq 内置）：对一个不在自己工具表里的 capability 发起调用；登记到 tracker，结果回来再开轮。用于“我知道目标 worker 有某个事件，但没被列成工具”的逃生口。
- `Coordinator`：只是另一个 reason worker，负责分派/汇总；它不直接动身体，也不拥有子 agent 的循环。
- 共享世界状态：`WorldModel` 由各 Buddy 的 inbox/perception worker 合并（位置、任务、背包摘要）；注意冲突（同一箱子/同一区域）。
- v1 先做「多个独立 reason worker + UI 名册」，协作留到 v1.5；不要过早引入复杂调度。

### 8.9 隔离与路由：会不会串线？

“一组 worker”不是一个总线对象，而是一张 **SessionRegistry** 路由表 + 一组命名约定。niq 的隔离单位始终是 **worker identity**；组只是我们用来管理生命周期的逻辑单位。

#### 1. 一个 Buddy 的 worker id

| 逻辑角色 | worker id | 数量 |
|---|---|---|
| body facade | `body.<endpoint>.<companionShort>` | 每只 Buddy 一个 |
| reason | `reason.<endpoint>.<companionShort>` | 每只 Buddy 一个 |
| inbox | `inbox.<endpoint>.<companionShort>` | 每只 Buddy 一个 |
| library | `library.<endpoint>.<companionShort>` | 每只 Buddy 一个 |
| iface | `iface` | 1 |
| timer | `timer` | 1 |

共享的 `MspLink` **不是 worker**，只是 body facade 下面的传输对象（连接、claim、`task_id ↔ caller/RequestId` 表）。`SessionRegistry` 维护 `companionUuid → session`，负责创建/销毁 worker、seed ACL、把 UI 的 agentId 映射到具体 reason worker。

#### 2. 五层隔离

1. **定向投递优先**：工具调用、`request.*`、`worker.input`、`timer.timeout`、`worker.abort` 全部用 `Send(evt, target)`，不用 `Broadcast`。niq 的 `handleSend` 只投给 target 的 channel（`engine.go:166`），不做订阅匹配。
2. **订阅收窄**：只有 inbox 订阅 `buddy.**`；reason 不订阅原始 MSP 信号，只订阅定向的 `worker.input` / `request.*` / `timer.timeout` / `worker.abort`，以及 `worker.ready/gone` 做能力发现。这样 A 的 MSP 事件不会广播给 B 的 reason。
3. **ACL**：每个 identity 有自己的 `PublishAllow` / `SubscribeAllow`；`PublishPattern{Type, Target}` 可以把 reason 的 `lua` 限定到自己的 body facade，把 `worker.input` 限定到自己的 reason。总线在 send/broadcast 时强制检查（`engine.go:482/498`）。定向投递不依赖订阅，但**发布权限仍然检查**，所以 target 限定是有效的。
4. **状态隔离**：每个 reason worker 有自己的 event loop、transcript、`RequestTracker`、pending/parked map、snapshot；body facade 有自己的 task 表；library 有自己的 memory/skill/todo。没有共享可变单例。
5. **会话级工具面 + ownership 校验**：reason 的 `ToolListBuilder` 只列本 session 的 body/library 能力（否则每个 reason 都会“看见”所有 Buddy 的 `lua`）；body facade 在每次调用时校验 `evt.WorkerId` 是否是这只 companion 的 claim owner，**不信任 payload 里的 companion 字段**。

#### 3. 路由表

| 方向 | 事件 | target | 校验 |
|---|---|---|---|
| iface → reason | `worker.input` / `worker.abort` | `reason.<session>` | UI 必须给 agentId；无 target 拒绝 |
| inbox → reason | `worker.input` | `reason.<session>` | companion 必须属于该 session |
| reason → body | `lua` / `say` / `state` / `request.cancel` | `body.<session>` | body 校验 caller = claim owner |
| body → reason | `request.completed/failed` | `callerWorkerId` | task 表记录 caller；不按 tool 名猜 |
| body → iface/inbox | `request.progressed` / `body.*` / `ui.*` | `inbox.<session>` / `iface` | companion 过滤 |
| reason → library | `memory` / `skill` / `todo` | `library.<session>` | session 绑定 |
| timer → reason | `timer.timeout` / `worker.input` | `reason.<session>` | timer 记录 caller id |
| reason ↔ reason | `message` | 目标 reason | 协作白名单；append |

#### 4. 最容易串线的 6 个点

1. **`worker.input` 广播**：所有 reason 都收到。→ 只允许定向；iface/inbox 必须有 target。
2. **reason 订阅 `buddy.**`**：A 的事件唤醒 B。→ 只有 inbox 订阅原始 MSP。
3. **共享 body 只按 `task_id` 回包**：task id 可能复用。→ task 表记录 `callerWorkerId + RequestId`，回包定向给 caller；`RequestId` 用 UUIDv7。
4. **工具名碰撞**：两个 body facade 都暴露 `lua`。→ 每个 reason 的 `ToolListBuilder` 只列本 session 的能力；或工具名带 session 前缀。
5. **按名字路由**：两只 Buddy 都叫 Alex。→ 一律用 companion UUID；名字只显示。
6. **claim 被别的进程抢走**：MSP 无鉴权。→ `claim_token`；claim 失败就不驱动；只允许一个 brain 进程。

#### 5. 隔离级别选择

| 级别 | 做法 | 成本 | 适用 |
|---|---|---|---|
| 逻辑隔离（推荐） | 共享 bus + 定向 + 订阅收窄 + ACL + SessionRegistry | 低 | 同机、可信 agent |
| 进程级（每 endpoint） | 一个 endpoint 一个 runtime 进程，进程内仍逻辑隔离 | 中 | 服务器多 endpoint |
| 强隔离（每 session） | 每 session 一个 bus/进程/容器 | 高 | 不可信插件/多用户 |
| 无隔离 | 共享 bus + 广播 | 低但必串 | 不要 |

niq 的 reason 默认 `PublishAllow` 是 `"*"`（因为它要转发到动态发现的 peer）；在 Buddy 里我们已知本 session 的 body/library/iface/timer，可以把 ACL 收窄。如果未来要接动态 MCP 工具，让 body facade 代理，不放开 reason 的 ACL。

#### 6. 必须测的串线用例

- 两个 companion A/B、两个 reason：交错发 `buddy.event` / `task.result`，断言 A 的 result 只 resolve A 的 tracker，B 不被唤醒。
- A 向 body 发 `lua` 但 companion=B：body `request.rejected`。
- UI 发 `worker.input` 不带 agentId：拒绝，不广播。
- A、B 同时用 `call_1`：body 按 `(caller, requestId)` 回包，各自配对。
- A park r1、B 跑 r2；A 的迟到结果不得 resolve B 的 r2。
- 重启后分别恢复 A/B 的 tracker/transcript，不串。

#### 7. 强隔离好不好？什么时候值得？

强隔离（每 session 一个进程/容器/独立 bus）买到的不是“更正确的架构”，而是：

- 故障隔离：一个 session 崩/卡不拖垮其他；
- 安全边界：不可信插件/多租户；
- 独立升级/重启/资源限额。

它买不到：

- 不需要 claim owner 校验；
- 不需要 `task ↔ caller/RequestId` 映射；
- 不需要工具面收窄/ACL；
- 不需要 UI 聚合和跨 session 协作。

它反而增加：

- N 个 Node 进程的内存/启动/端口/token/日志/配置；
- 每个进程自己连 MSP、自己 claim；mod 的 `claim_token` 是全局的，进程间没有 per-session 鉴权；
- UI 要 fan-in；跨 session 协作要再造一层 IPC bus（等于把 bus 复制到进程间）；
- 调试/快照/升级版本漂移。

所以：**按信任边界隔离，不按 agent 边界隔离。** 同一个用户、同一台机器、自己写的 worker，用逻辑隔离；不可信第三方插件、多租户、不同 OS 用户，才用进程/容器。

v1 推荐：**一个进程 + 逻辑隔离**。把 `SessionHost` 做成 seam：

- `InProcessSessionHost`：在同一个 bus 里建 worker（v1）；
- `ProcessSessionHost`：以后可以把一个 session 的 worker 放进子进程，只换 transport，`SessionRegistry` 不变。

这样 v1 不背进程复制的复杂度，又保留了升级路径。

---

## 9. 模型与上下文策略

### 9.1 Provider 抽象

```ts
export interface LlmProvider {
  readonly id: string;
  listModels(): Promise<ModelInfo[]>;
  stream(req: LlmRequest, signal: AbortSignal): AsyncIterable<LlmStreamEvent>;
}

export type LlmStreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "usage"; input: number; output: number; cacheRead?: number; cacheWrite?: number }
  | { type: "done"; stopReason: string }
  | { type: "error"; error: LlmError };
```

适配器（默认 DeepSeek）：

1. **DeepSeek（默认，OpenAI-compatible）**
   - `baseURL: https://api.deepseek.com`；默认模型 `deepseek-chat`，可选 `deepseek-reasoner`。
   - `POST /chat/completions` 流式；tool_calls delta 聚合；`reasoning_content` 归入 thinking（如果有）。
   - 工具 schema 用 JSON Schema；上下文窗口/价格可配置。
2. **Anthropic（可选）**
   - 模型 `claude-opus-5-5`（1M 上下文），备选 `claude-sonnet-5-5`、`claude-haiku-5-5`。
   - `thinking: { type: "adaptive", display: "summarized" }`；用 `output_config.effort` 控制深度。
   - 流式：`client.messages.stream(...)`；`max_tokens` 64k 级别，避免超时。
   - 提示缓存：稳定前缀（persona + API 索引 + tool defs）加 `cache_control`；每轮状态放最后。
   - 处理 `stop_reason: "refusal"` 与 `stop_details`；按需启用服务端 fallback。
   - 不要把 `budget_tokens` 写给 Opus 5.5（400）；不要用 assistant prefill（400）。
3. **其他 OpenAI-compatible（可选：Kimi / Qwen / Doubao / 本地）**
   - 复用 DeepSeek 适配器，只换 `baseURL` / `apiKey` / 模型名。
   - 不做 Anthropic 专属参数。
4. **模型注册表**：`models.json` 记录 context_window / max_output / 价格 / 能力；启动时可从 provider `listModels` 刷新；UI 展示 token/$。

### 9.2 Transcript 与压缩

- 追加式消息：`user` / `assistant`（text + thinking + tool_calls）/ `tool`（tool_result）。
- Token 估算：字符近似 + provider usage 校准；预算阈值：软 70%、硬 90%。
- 压缩：保留 system + 最近 N 轮 + 未配对工具；把中间部分交给摘要模型（默认 DeepSeek 轻量模型；Claude 可用 Haiku/Sonnet）生成 `<summary>`；**工具调用/结果必须成对保留或成对删除**。
- 压缩后重贴 `<memory>` 索引（复刻 `MemoryPreamble`）。
- 不把 `<runtime_state>` 写进历史；只在请求末尾临时挂。
- 每次 turn 记录 `usage`；UI 显示本 Agent 的累计 token/$。

### 9.3 成本控制

- 提示缓存优先：persona + API 索引 + 工具定义 + 技能索引是稳定前缀；不要每轮改。
- 感知摘要用便宜模型（DeepSeek 轻量 / Haiku），主循环用 DeepSeek 主模型（或 Claude）。
- `maxSteps`、`maxTaskMinutes`、每 Agent 每日预算。
- 任务进度/心跳不进 LLM 上下文。
- 长任务用 `lua` 程序批处理（一次调用做多步），而不是每步一次 LLM 往返——这正是模组设计 `lua` 的原因。

---

## 10. 新 UI：Tauri 桌面端

### 10.1 定位

**一个 Minecraft 同伴控制台，不是通用聊天 UI。**

- 左边：同伴名册（头像、HP/饥饿、在线/claim、当前任务）。
- 中间：对话 + 计划 + 工具回执。
- 右边：身体状态（坐标/维度/HP/饥饿/经验/背包/附近实体/当前任务）。
- 底部抽屉：任务、事件流、MSP 原始日志。
- 顶部：连接状态、MSP 端点、模型、总消耗、停止按钮。

### 10.2 线框

```
┌──────────────────────────────────────────────────────────────────────┐
│ Buddy  ● buddy@127.0.0.1:8766   opus-5-5 · 12.4k tok · $0.08  [■ 停止]│
├────────────┬─────────────────────────────────────┬───────────────────┤
│ 同伴        │ 对话 / 计划 / 工具                  │ 身体              │
│            │                                     │                   │
│ ◉ Alex     │  HXH  去挖点铁回来                  │  HP  ███████ 18/20│
│   mining   │  Alex 好，这就去                    │  饥饿 ██████ 16/20│
│            │  ┌───────────────────────────────┐  │  坐标 -44,113,-34 │
│ ○ Steve    │  │ lua · 12 calls · 34s · done   │  │  维度 overworld   │
│   idle     │  │ stderr: dug 8 iron_ore …      │  │  附近: zombie@3f9a│
│            │  │ [展开回执]                    │  │                   │
│ + 召唤     │  └───────────────────────────────┘  │  背包             │
│            │                                     │  [▣][▣][ ][ ] …  │
│            │  计划                               │                   │
│            │  [x] 找到铁矿                       │  当前任务         │
│            │  [>] 挖 8 个                        │  digging iron_ore │
│            │  [ ] 回去熔炼                       │  00:34            │
├────────────┴─────────────────────────────────────┴───────────────────┤
│ 任务 · 事件 · MSP 日志                                              │
│ t-42 lua running 34s | buddy.event owner_chat | buddy.node 3 peers   │
└──────────────────────────────────────────────────────────────────────┘
```

### 10.3 页面与交互

| 区域 | 内容 | 交互 |
|---|---|---|
| 同伴名册 | 头像、名字、在线/claim、HP/饥饿、当前任务、最后一句 | 点选切换；右键 claim/release/召唤/遣散 |
| 对话 | 主人消息、同伴消息、thinking（折叠）、工具卡片、错误 | 发送消息（UI 也走 runtime，不直接进游戏）；重试；复制 |
| 工具卡片 | `lua` 代码（Lua 高亮）、耗时、状态、stderr/stdout、结果摘要 | 展开完整回执；复制错误；取消 |
| 计划 | `todo` 解析出的清单 | 只读（模型维护）；完成/进行中高亮 |
| 身体 | 坐标、维度、HP/饥饿/经验、朝向、效果、背包网格、附近实体 | 复制坐标；点击实体看详情；背包只读 |
| 任务 | 队列/运行/完成/失败/取消/停滞 | 取消；查看 result；筛选 |
| 事件 | `buddy.event`/`inbox` 时间线；urgent 红色 | 过滤类型；跳到对应对话 |
| 征询 | `buddy.consent` 通知 | 只提醒「请在游戏内回答」；不提供代答按钮 |
| 设置 | MSP 端点/claim token、provider/model/key、effort、安全策略、存储路径、日志 | 测试连接；保存；导出诊断 |
| MSP 调试 | 原始 signal 流、帧计数、延迟、peer/claim 状态 | 仅开发者模式 |

### 10.4 状态与数据流

- 前端只用 HTTP + SSE，不直接连 MSP。
- SSE 事件：`agent.message`、`agent.delta`、`agent.thinking`、`tool.call`、`tool.result`、`task.*`、`body.state`、`body.node`、`consent.*`、`plan.updated`、`error`。
- 发送消息：`POST /api/agents/:id/messages`；停止：`POST /api/agents/:id/stop`；取消任务：`POST /api/tasks/:id/cancel`。
- 断线重连：SSE `Last-Event-ID` + 增量事件；UI 显示重连状态。
- 乐观更新：用户消息先上屏，服务端回执后去重。

### 10.5 视觉与素材

- 暗色 + 苔绿/铜色点缀；像素描边、方块网格；数据用等宽字体。
- **不要使用 Mojang 纹理/字体/图标**；全部原创 SVG/CSS。避免版权问题。
- 中文为主，英文可切换（模型提示是英文，UI 可中文化）。
- 动效克制：流式文本、任务进度、受伤/死亡告警。

### 10.6 Tauri 集成

- `apps/desktop/src-tauri` + `apps/desktop/src`（React 19 + Vite）。
- **Runtime 作为 sidecar**：Tauri `externalBin` 启动 `buddy-runtime`；runtime 写 `~/.buddy/runtime.json`（port + token），前端通过 Tauri command 读取后连 HTTP。
- 也支持「连接已有 runtime」：设置里填 URL + token（服务器模式）。
- Tauri 插件：notification（征询/任务完成）、tray（状态/暂停/退出）、single-instance、updater（后续）。
- 安全：CSP 只允许 `connect-src http://127.0.0.1:*`；不加载远程内容；token 只在内存/受限文件。
- 打包：Windows 优先；sidecar 用 Node SEA（或随包 Node runtime）构建；msp-ts 需要 Node ≥22.6。

---

## 11. 仓库与技术栈

```
Buddy/
├─ apps/
│  ├─ runtime/            # Node 服务：buddy serve
│  ├─ cli/                # buddy doctor / serve / chat / export
│  └─ desktop/            # Tauri 2 + React 19 + Vite
│     ├─ src/
│     └─ src-tauri/
├─ packages/
│  ├─ msp/                # 内嵌 msp-ts（MIT）+ reconnect/typed wrapper
│  ├─ core/               # event / bus / worker / store / llm / reason / program
│  ├─ body/               # body worker / MSP 工具与信号归一化 / request 映射
│  ├─ mc/                 # Buddy session 装配 / guide 薄层 / policy / goal
│  └─ shared/             # 类型 / Zod schema / 常量
├─ docs/
├─ package.json
├─ pnpm-workspace.yaml
├─ tsconfig.base.json
└─ biome.json
```

| 领域 | 选择 | 理由 |
|---|---|---|
| 运行时 | Node 22.6+（LTS），TypeScript 5.8，ESM | msp-ts 要求；`node:sqlite` 内置 |
| 包管理 | pnpm workspaces | 快、严格、monorepo 常用 |
| HTTP/SSE | Hono | 轻、SSE/WS 友好、类型好 |
| 校验 | Zod | 工具参数/配置/事件 payload |
| 存储 | `node:sqlite` | 零原生依赖，Tauri sidecar 友好 |
| 日志 | pino | 结构化、可脱敏 |
| LLM | `@anthropic-ai/sdk` + `openai`（或 fetch） | 原生 SDK，流式/工具调用完整 |
| UI | React 19 + Vite + Tailwind（或 CSS Modules） | Tauri 生态成熟 |
| 桌面 | Tauri 2 | 体积小、原生通知/托盘/sidecar |
| 测试 | Vitest + Playwright | 单测/集成/UI |
| Lint/Format | Biome | 快、零配置 |
| 构建 | tsup + Node SEA | runtime sidecar 单文件 |
| 发布 | GitHub Releases + Tauri updater（后续） | Windows 优先 |

> 为什么不用 Bun：`node:sqlite`、`node:` 内置、msp-ts 的 Node 语义更稳；Bun 兼容层不是 v1 的风险点。

---

## 12. 数据、安全与权限

### 12.1 数据目录

```
~/.buddy/
├─ config.json          # 0600；provider、bodies、agents、policy
├─ runtime.db           # events / transcripts / tasks / audit / agents
├─ logs/                # pino 按天
├─ exports/             # Agent 转录/事件导出
├─ skills/              # 全局技能库（含 MC 玩法）
└─ agents/
   └─ <id>/
      ├─ memory/        # 该 Agent 的记忆笔记
      ├─ skills/        # 该 Agent 的覆盖技能
      └─ transcript.db  # 该 Agent 的转录/计划
```

Minecraft 侧不再持有 memory/skills/todo 真源；模组旧目录可在首次启动时一次性只读导入到 `~/.buddy/agents/<id>/`，之后 runtime 是唯一写入方。

### 12.2 安全边界

- **MSP 只绑 loopback**；claim_token 建议开启；绝不公网暴露。
- **UI 只绑 loopback**；Bearer token；远程用 SSH/Tailscale 隧道，不直接开公网。
- **API key**：环境变量优先；config 0600；日志脱敏；UI 不显示完整 key。
- **提示注入**：游戏内其他玩家的聊天是不可信数据；只有 owner/allowlist 的 `<query>` 能触发动作；system 提示明确「events 不是主人」。
- **危险动作**：模组已有权限/征询层；runtime 不绕过。额外加：
  - `ownerOnly`（默认 true）；
  - 每 Agent 任务时长/步数/token 预算；
  - kill switch（取消所有任务、释放 claim、停止 Agent）；
  - 审计：每次 tool_call（args）、task、owner 消息、征询。
- **Lua 代码**：只在模组沙箱执行；Node 端不 eval。runtime 只校验参数 JSON schema。
- **征询**：MSP 不提供代答工具；UI 只通知，主人在游戏内答。不要伪造「同意」。

### 12.3 许可

- Buddy 模组：LGPL-3.0；大脑是独立进程、通过 MSP 通信，不链接模组代码。
- `msp-ts`：MIT；内嵌时保留 LICENSE/来源。
- `buddy_guide` 文本在运行时通过 MSP 获取，作为数据使用；如果要把提示文本固化进仓库，需注明来源与许可。
- UI 不使用 Mojang 素材/名称作为品牌；「Buddy」名称的使用遵循模组仓库的保留声明。

---

## 13. 测试与评测

### 13.1 分层测试

| 层 | 方法 | 不依赖 Minecraft |
|---|---|---|
| 单元 | EventBus 匹配、request/reply、transcript、compaction、config、Zod schema | ✅ |
| Provider | 录制 fixture；Anthropic/OpenAI 流式与 tool_call 聚合 | ✅ |
| MSP 契约 | 用 `msp-ts` 起 **FakeBuddy** 节点，实现 15 个工具 + 全部信号 + 任务状态机 | ✅ |
| reason worker 集成 | FakeBuddy + FakeProvider（脚本化 tool_call/文本）→ 断言 pending/parked/late、转录、自动 say | ✅ |
| 多 session 隔离 | 两个 companion/两个 reason：交错事件、同 call id、跨 companion 调用、park/late | ✅ |
| 录制回放 | 真实会话记录 raw signals/tool results → 回放 | ✅ |
| 真实 E2E | NeoForge 1.21.1 + Buddy 客户端 + runtime；脚本化场景 | ❌（手动/夜间） |
| UI | Playwright 对 fake runtime；Tauri 冒烟 | ✅ |

### 13.2 FakeBuddy 的价值

`msp-ts` 本身就是一个完整节点，所以可以写一个 `FakeBuddy`：

- 实现 `buddy_list/claim/release/tools/guide/state/say/create/delete/call/do/task/tasks/wait/cancel`。
- 模拟 `buddy.task` / `progress` / `result` 的时序（含 stall/cancel）。
- 模拟 `buddy.event`（owner_chat、hurt、death）、`buddy.seat`、`buddy.consent`。
- 断言 runtime 的 claim/重连/task ↔ RequestId 映射/自动说话。
- **串线用例**：A/B 交错事件、同 call id、A 调 B 的 companion、A park 后 B 的结果、重启分别恢复。没有这些测试，隔离只是口头承诺。

这让 80% 的开发不依赖启动 Minecraft。

### 13.3 评测（衡量外部大脑 vs 模组内置大脑）

场景集（固定种子/超平坦或预设存档）：

1. 挖 8 个铁矿并返回。
2. 在指定坐标建 3×3 石墙。
3. 跟随主人 60 秒，不掉队/不卡墙。
4. 合成石镐（找木头→工作台→镐）。
5. 把背包里的东西放进指定箱子。
6. 夜晚被僵尸攻击：反击或撤退。
7. 主人中途打断：停止当前任务并回应。

指标：成功率、步数、工具调用数、token、$、耗时、安全违规（误拆/误伤/征询绕过）、主人主观评价。

先录 20 条真实会话做回归；每次改 prompt/loop 跑一遍。

---

## 14. 里程碑与工作量

> 单人全职估算；有 Claude Code 辅助可压缩 30–40%。Windows 优先。

### M0 — 打通 MSP（2–3 天）

- monorepo 脚手架、pnpm、Biome、Vitest。
- 内嵌 `msp-ts`。
- `buddy doctor`：连接/发现、list/claim、guide/state/tools、say、原始 signal 日志。
- FakeBuddy 测试骨架。
- **验收**：不装 MC，用 FakeBuddy 跑通；装 MC 时 `buddy doctor` 能列出并 claim 真 Buddy。

### M1 — 最小 reason worker + body worker（1 周）

- EventBus / Worker / Store（node:sqlite）。
- Provider：DeepSeek（默认）+ Anthropic / OpenAI-compatible；transcript。
- Reason worker：`watch` 事件循环 + `tryReason` + 一次性 `reason()` + request tracker；`lua` 走 `buddy_do`，结果回 `request.completed`；`say` 并行。
- Body worker：MSP 连接/claim；`task_id ↔ RequestId`；独立 goroutine 等 MSP task；`request.cancel` → `buddy_cancel`。
- CLI `buddy chat`：选 Buddy、发消息、看流式/工具回执。
- **验收**：主人说「挖 3 个方块」，Buddy 真的挖完并回话；**任务 running 时再发一句话，reason 能开新一轮、任务不被取消；任务完成后迟到结果唤醒下一轮**；转录落库；重启能恢复。

### M2 — 事件、记忆、任务、恢复（1 周）

- `buddy.event/inbox` 接入；owner query / urgent 的 `append`/`interrupt` 策略。
- `timer` worker：round timeout、提醒；`worker.abort` → `request.cancel`。
- runtime `memory` 索引注入；`todo` 计划；`skill` 读取（首次从模组旧目录导入）。
- 任务 progress/stall/cancel；进度只推 UI，stalled/blocked 才 `append`；断线重连/重新 claim；tracker/transcript 快照恢复。
- 上下文压缩；usage/成本展示；kill switch。
- **验收**：游戏内聊天可驱动；受伤/死亡能打断；长任务进度可见；任务进行中可说话/继续推理；断线重连不丢会话。

### M3 — Tauri UI v1（1.5–2 周）

- 名册、对话、工具卡片、计划、身体面板、背包、任务、事件、设置、托盘/通知。
- Sidecar 启动/连接；SSE 重连；诊断导出。
- **验收**：不打开 Minecraft 也能管理连接；日常使用不碰 CLI。

### M4 — 多 Buddy 与常驻（1 周）

- 多 reason worker 名册/切换；每个 reason worker 独立策略/预算。
- 同机常驻：客户端 + runtime 的启动/守护/自动重连文档。
- 多 BodyLink（多个 MSP 端点）。
- 可选：远程 runtime + token（后续，不阻塞 v1）。
- **验收**：一个 runtime 管 2+ Buddy；同机常驻稳定；Tauri 可连本机 runtime。

### M5 — 自主与生态（持续）

- GoalWorker / Scheduler：目标、定时、空闲巡检、失败重试。
- 多 reason worker 协作（Coordinator / `message` / 共享世界模型）。
- 模组 MCP 工具透传；2D 扫描地图；评测集与 CI。
- 可选：Bedrock/Fabric adapter（需要模组侧支持，另立项）。

**总计**：M0–M3 约 4–5 周；M4 约 1 周；M5 持续。单人全职 6–8 周可到「日常可用」；两人并行可 4–5 周。

---

## 15. 风险与对策

| # | 风险 | 影响 | 对策 |
|---|---|---|---|
| R1 | **模组是客户端模组**，服务器常驻需要常驻 MC 客户端 | 高 | v1 明确「每具身体一个客户端」；文档给出无头客户端/VM 方案；长期考虑模组服务端化（另立项） |
| R2 | MSP 无鉴权、无重连、无 M3 模式 | 高 | 只绑 loopback + claim_token；BodyLink supervisor 重连；不依赖 M3（Batch 任务信号已够） |
| R3 | 系统提示从模组 guide 迁到 runtime，语义可能漂移 | 高 | 过渡期用 guide 做基线；模组提供只读 `buddy_api_index`；复刻 runtime_state/memory/inbox/自动 say/任务等待语义；录 20 条会话做一致性评测 |
| R4 | `lua` 程序长、任务取消/打断语义复杂 | 中 | `buddy_do` + task signals；reason 只登记 pending；park/late result；stall/心跳/取消/重启对账；UI 明确状态 |
| R13 | **把 niq 退化成同步 agent loop**（reason 里 await body，或每 Buddy 套一个 while 循环） | 高 | reason worker 只做 `tracker.Add + dispatch`，不 await；body worker 独立 goroutine 等 MSP task；用 `append/park/ResolveLate` 保证任务进行中仍可推理；M1 验收专门测这个交错 |
| R14 | **多 session 串线**（广播、共享 body、工具名碰撞、按名字路由） | 高 | 每 Buddy 一个 body facade；定向投递；只有 inbox 订阅 `buddy.**`；SessionRegistry 用 companion UUID；body 校验 caller=claim owner；per-session ToolListBuilder；串线测试 |
| R5 | 提示注入（其他玩家聊天） | 高 | ownerOnly/allowlist；events 视为数据；危险动作依赖模组征询；审计/kill switch |
| R6 | 上下文膨胀/成本 | 中 | persona/API 索引缓存、稳定前缀、压缩、心跳不进上下文、`lua` 批处理、预算 |
| R7 | Provider 差异（Anthropic/OpenAI） | 中 | 统一内部 message/tool 模型；适配器 fixture 测试；能力探测 |
| R8 | Tauri sidecar + Node 打包 | 中 | 零原生依赖；Node SEA；Windows 先行；CI 矩阵 |
| R9 | 模组/MC 版本漂移（1.21.1 NeoForge） | 中 | 固定版本；MSP 字节兼容测试；升级另开分支 |
| R10 | 记忆/技能双真源 | 中 | 明确「runtime 是唯一写入方」；模组旧目录只做一次性只读导入，之后不再写 |
| R11 | 多 reason worker 抢同一身体/同一区域 | 中 | 每 Buddy 一个 claim；任务串行；v1 不做复杂调度；Coordinator 后置 |
| R12 | 许可/分发 | 低 | 大脑独立进程；msp-ts MIT；不复制模组代码；UI 原创素材 |

### 已确认决策（2026-11-27）

1. **常驻形态**：接受「每具身体一个持续在线的 Minecraft 客户端」。
2. **Brain 运行位置**：与 MC 客户端同机。
3. **Provider 默认**：DeepSeek（`deepseek-chat`；可选 `deepseek-reasoner`）。
4. **记忆/技能归属**：runtime 自持；模组端 Agent 将移除，不再保留第二份真源。
5. **模组改动**：允许；v1 只加只读 `buddy_api_index`，不把 Agent 逻辑放回模组。

> 如果未来要「纯服务端、不开客户端」，需要把 MSP/身体下沉到服务端——另立项目，不在本方案 v1 范围。

---

## 16. 明确不移植清单（从 niq）

| niq 组件 | 处理 |
|---|---|
| `app/standalone/gateway`、多项目 proxy、daemon | 丢弃；runtime 单进程 |
| `app/client/webui`（19.5k 行 React） | 丢弃；重做 Tauri UI |
| `app/client/tui`、`app/client/mac` | 丢弃 |
| `app/cluster`、`app/publish`、npm/goreleaser 链 | 丢弃 |
| `core/impl/workers/workspace`（文件系统工具） | 丢弃；大脑不需要给 LLM 开文件系统 |
| `core/impl/workers/host`、`directory`、`history`、`mcp`、`timer` | v1 丢弃；`timer` 由 Scheduler 替代；MCP 由模组透传 |
| `core/impl/eventbus/transport/httptrans`（跨进程 HTTP 总线） | 丢弃；MSP 是唯一跨进程边界 |
| `busctl` 多进程身份/ACL | 丢弃；MSP claim 即身份 |
| Go `workerctl` 进程监管 | 丢弃；TS Supervisor 只监管 in-process |
| `sdk/ts`（niq worker SDK） | 参考其 HTTP/SSE 设计；不直接复用（新 runtime 不需要外部 worker） |
| **保留** | Event/Worker/Program 概念、request/reply 约定、transcript/compaction、provider 分层、snapshot/restore 思想、审计/事件日志 |

---

## 附录 A：MSP 控制工具

| 工具 | 参数 | 返回 |
|---|---|---|
| `buddy_list` | — | `{buddies:[{companion,name,claimed_by?}]}` |
| `buddy_claim` | `companion`, `token?` | claim 结果 |
| `buddy_release` | `companion` | `{ok:true}` |
| `buddy_tools` | — | `{tools:[{name,description,inputSchema}]}` |
| `buddy_guide` / `buddy_api_index` | `companion` | 过渡期 `{text}`（完整 guide）；之后只读 API 索引 |
| `buddy_state` | `companion` | `{text}`（`<runtime_state>`） |
| `buddy_say` | `companion`, `text` | `{ok}` |
| `buddy_create` | `name` | `{ok}` |
| `buddy_delete` | `companion` | `{ok}` |
| `buddy_call` | `companion`, `tool`, `args?`, `timeout_ms?` | 任务状态/结果（同步，最多 `sync_wait_ms`） |
| `buddy_do` | `companion`, `tool`, `args?` | `{task_id,companion,state:"queued"}` |
| `buddy_task` | `task_id` | 任务状态 |
| `buddy_tasks` | `companion?`, `limit?` | `{tasks:[]}` |
| `buddy_wait` | `task_id`, `timeout_ms?` | 任务状态 |
| `buddy_cancel` | `task_id` | 任务状态 |

身体工具（经 `buddy_call`/`buddy_do`）：

| 工具 | 用途 |
|---|---|
| `lua` | 运行 Lua 程序，调用 148 个 `buddy.*` API |
| `skill` / `todo` / `memory` | 过渡期模组工具；模组 Agent 移除后由 runtime 自持 |
| MCP 远程工具 | 模组已注册的 MCP 工具（可选透传） |

## 附录 B：MSP 信号

| 信号 | 触发 | 关键字段 |
|---|---|---|
| `buddy.event` | 收件箱每条事件 | companion, name, type, text, urgent, ts, id |
| `buddy.inbox` | 一批渲染后的收件箱 | companion, name, text, batch_id |
| `buddy.task` | 任务开始 | task_id, companion, name, tool, state=started, elapsed_ms |
| `buddy.task.progress` | 2s 心跳 / 5s 状态 | task_id, tool, elapsed_ms, heartbeat, state_text? |
| `buddy.task.result` | 终态 | state=done/failed/cancelled/stalled, result/error |
| `buddy.consent` | 需要主人点头 | id, companion, companion_name, doing, remembers[] |
| `buddy.consent_cleared` | 征询撤销/已回答 | id, why |
| `buddy.seat` | 同伴上线/下线 | companion, name, state |
| `buddy.node` | 5s 节点心跳 | peers[], claims[], running_tasks, main_thread_ms, seat_ok |
| `buddy.error` | 节点内部错误 | kind, message |

## 附录 C：内部事件与 runtime API

内部事件（对齐 niq，不是自造）：

- `worker.input` — 人/peer/timer 的输入；payload 带 `input_mode: schedule|append|interrupt`
- `request.completed` / `request.failed` / `request.rejected` — 工具结果；按 `RequestId` 配对
- `request.progressed` — 长任务进度；默认只推 UI，不喂 LLM
- `request.cancel` — 取消一个在飞请求；body 映射到 `buddy_cancel`
- `worker.abort` — 停止按钮：取消当前 LLM、park pending、发 `request.cancel`
- `timer.timeout` — round 超时；`timer` 也发 `worker.input` 做提醒
- `worker.ready` / `worker.gone` / `worker.discover` — 能力发现/工具表变化
- `reason.start` / `reason.end` / `reason.response` / `reason.thinking_delta` / `reason.text_delta` / `reason.interrupted` — 推理生命周期
- `message` — fire-and-forget `worker.input(append)`；reason worker 之间说话
- `request` — 对未列入工具表的 capability 的逃生口；走 tracker
- UI 专用：`body.state` / `task.progress` / `consent.*` / `plan.updated` / `memory.updated`
- `system.error` — runtime 自身错误

HTTP API（Bearer token）：

```
GET    /api/health
GET    /api/config              PUT /api/config
GET    /api/providers           POST /api/providers/test
GET    /api/bodies              POST /api/bodies/:id/connect
GET    /api/agents              POST /api/agents/:id/messages
GET    /api/agents/:id/transcript
POST   /api/agents/:id/stop
GET    /api/agents/:id/state
GET    /api/tasks               POST /api/tasks/:id/cancel
GET    /api/events              (SSE)
GET    /api/buddies             POST /api/buddies/:id/claim
POST   /api/buddies/:id/release POST /api/buddies/:id/say
POST   /api/buddies/create      POST /api/buddies/:id/delete
POST   /api/kill
GET    /api/diagnostics/export
```

## 附录 D：第一周清单（可直接开工）

1. `pnpm init` monorepo：`apps/runtime`、`apps/cli`、`packages/{msp,core,body,mc,shared}`。
2. 把 `mc-demo/bot/msp-ts` 复制为 `packages/msp`（保留 MIT/LICENCE/README 来源），加 `README.vendor.md`。
3. `buddy doctor`：
   - 读 `~/.msp/nodes` / 直连 `127.0.0.1:8766`；
   - `buddy_list`、`buddy_claim`、`buddy_guide` / `buddy_api_index`、`buddy_state`、`buddy_tools`、`buddy_say`；
   - 订阅 `buddy.**` 打印原始 signal；
   - `--json` 输出，便于测试。
4. `FakeBuddy`：基于 `msp-ts` 实现 15 个工具 + 信号 + 任务状态机；覆盖 claim/断开/重连/任务取消。
5. `packages/core` 最小 EventBus + Worker + `node:sqlite` store；Vitest。
6. `packages/core` DeepSeek provider（OpenAI-compatible）流式 + 工具调用聚合；Anthropic 作为第二个适配器；用 fake provider 写 golden test。
7. 决策记录 `docs/adr/0001-runtime-architecture.md`、`0002-prompt-source-and-api-index.md`、`0003-msp-task-bridge.md`。

---

**最后一句**：这不是「把 Go 换成 TS」，而是「把 niq 的 runtime 思想收敛成一个 MC 专用的 brain host」。身体、寻路、方块、权限留在 Java 模组；TypeScript 负责模型循环、事件、任务、记忆索引、UI。这样既保留了 niq 的架构价值，又避免了把 63k 行 Go 和 148 个 MC API 一起搬进 TS 的泥潭。
