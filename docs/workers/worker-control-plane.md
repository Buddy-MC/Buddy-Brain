# worker-control-plane（动态创建）

> 图：[`worker-control-plane.mmd`](worker-control-plane.mmd) · [`worker-control-plane.svg`](worker-control-plane.svg) · [`worker-control-plane.png`](worker-control-plane.png)  
> 时序：[`worker-control-plane.sequence.mmd`](worker-control-plane.sequence.mmd) · [`worker-control-plane.sequence.svg`](worker-control-plane.sequence.svg) · [`worker-control-plane.sequence.png`](worker-control-plane.sequence.png)

## 一句话

**worker 不是写死的类，而是由「类型注册表 + session 模板 + supervisor」在运行时创建；用户通过 CLI/UI/API 触发，`SessionRegistry.ensure()` 幂等创建/恢复。**

## 三层，不要混

| 层 | 是什么 | 谁创建 | 数量 |
|---|---|---|---|
| **body endpoint** | 一个 MSP 连接（Minecraft 客户端） | `BodyRegistry.add(endpoint)` | 用户添加几个就有几个 |
| **session** | 一只 companion 的 worker 集合 | `SessionRegistry.ensure(companion)` | 每个 companion 一个 |
| **worker** | reason/body facade/inbox/library/... | `WorkerSupervisor.create(spec)` | 由 session 模板决定 |
| **task** | 一次 `lua`/工具调用/MSP task | reason/body 运行时产生 | 不是 worker；可有多个 |

**关键：task 不是 worker。** 用户说“挖矿”“建房子”是创建 task/request，不是创建 worker。一个 reason worker 可以有多条 pending request；body facade 的 TaskMap 可以有多条 task；MSP 每只 companion 一个 FIFO task 队列。不要为每个任务起一个 worker（除非明确要做“多脑子”并行，那是另一个 design）。

## 组件

```
UI / CLI / HTTP API
        │
        ├── add body ────────▶ BodyRegistry ──▶ MspLink (per endpoint)
        │                                      └── buddy_list / buddy.seat
        │
        ├── summon / claim ──▶ SessionRegistry
        │                         ├── ensure(companion)  [幂等]
        │                         ├── SessionTemplate (data)
        │                         ├── ACL seed / ClaimTable
        │                         └── WorkerSupervisor
        │
        └── add worker ──────▶ WorkerSupervisor
                                   ├── WorkerTypeRegistry (type → factory)
                                   ├── create/start/stop/restart/suspend/resume/destroy/archive
                                   ├── manifest store
                                   └── snapshot store
```

### WorkerTypeRegistry

- `type -> { factory, paramSchema, defaultAcl, placement }`。
- 内置：`reason`、`body`、`inbox`、`iface`、`library`、`timer`、`policy`。
- 第三方/新类型：注册一个 factory 即可，supervisor 不需要改代码。
- 未知 type → 拒绝创建；参数用 schema 校验。

### SessionTemplate（数据，不是代码）

```jsonc
{
  "name": "buddy-default",
  "workers": [
    { "type": "body",   "id": "body.{bodyId}.{short}",   "params": {} },
    { "type": "inbox",  "id": "inbox.{bodyId}.{short}",  "params": {} },
    { "type": "reason", "id": "reason.{bodyId}.{short}", "params": { "provider": "deepseek", "model": "deepseek-flash" } }
  ]
}
```

- 模板里用占位符，不写死 ID：`{bodyId}`、`{companionUuid}`、`{short}`、`{sessionId}`。
- 用户可以在 `~/.buddy/templates/*.json` 里改模板，或在 UI 里选模板。
- `ensure()` 读取模板 → `WorkerSpec[]` → supervisor 创建；已存在的 worker 不重建。
- 高级用户可以在某个 session 上追加/移除 worker（例如加一个 `timer` 或自定义 worker）。

### SessionRegistry.ensure

```ts
ensure({ bodyId, companionId, template }): Session {
  // 1. 已有 session -> 返回（幂等）
  // 2. 新建 session 记录（持久化）
  // 3. 读取 template -> 展开 WorkerSpec[]（替换占位符）
  // 4. 为每个 spec 调 supervisor.create；已存在的 worker 跳过
  // 5. seed ACL；claim companion；恢复 reason snapshot
  // 6. 状态 active
}
```

- `buddy.seat(online)` → `ensure`；`seat(offline)` → `suspend`（保留 snapshot），不删。
- `buddy_create` 只是“请求已发”；等 `buddy.seat online` 再 `ensure`。
- 同名 companion 不影响：ID 用 UUID 的 short。
- 失败回滚：创建一半失败 → 停掉已建 worker，session 标 `failed`，不留下半套。

### WorkerSupervisor

- 接口对齐 niq：`create(spec)`、`start`、`stop`、`restart`、`suspend`、`resume`、`destroy`、`archive`、`list`、`get`。
- `spec` 可序列化；重启后按 manifest + snapshot 重新 materialize。
- `create` 幂等：同 ID 存在 → 返回现有；archived → restore；ID 冲突但类型不同 → 拒绝。
- `destroy`：stop、release claim、revoke identity、删 manifest；`archive`：保留 snapshot，不路由。

### BodyRegistry

- `add({endpoint, nodesDir, token})` → 一个 `MspLink`；`remove` 停掉并 release 所有 claim。
- 一个 endpoint 一个 MspLink；多个 companion 共享连接。
- 新 endpoint 可以是另一个 Minecraft 客户端、另一个服务器实例。
- 用户可以通过 CLI/UI 添加，不需要改代码。

## 用户怎么创建

### CLI

```bash
buddy body add --endpoint 127.0.0.1:8766 --nodes-dir ~/.msp/nodes
buddy body list
buddy body remove <bodyId>

buddy companion list --body <bodyId>
buddy companion summon Alex --body <bodyId>
buddy companion claim <name|uuid> --body <bodyId>
buddy companion release <uuid>

buddy session list
buddy session stop <sessionId>
buddy session resume <sessionId>
buddy session archive <sessionId>

buddy worker list --session <sessionId>
buddy worker add --session <sessionId> --type timer --params '{"...":...}'
```

### HTTP API

```
POST   /api/bodies
DELETE /api/bodies/:id
GET    /api/bodies

POST   /api/companions/:id/claim
POST   /api/companions/:id/release
POST   /api/companions/summon

GET    /api/sessions
POST   /api/sessions              # {bodyId, companionId, template}
POST   /api/sessions/:id/suspend
POST   /api/sessions/:id/resume
DELETE /api/sessions/:id          # archive 或 destroy

GET    /api/workers?session=...
POST   /api/workers               # advanced: {sessionId, type, params}
DELETE /api/workers/:id
```

### UI

- **Add Body**：endpoint / nodes dir / claim token。
- **Companions**：list/summon/claim/release。
- **Sessions**：每只 companion 的 worker 集合、状态、模板；stop/resume/archive。
- **Workers**（advanced）：查看动态创建的 worker、追加/移除、查看 manifest/snapshot。
- **Tasks**：属于 session，不属于 worker；显示 pending/running/completed。

## 动态创建 vs LLM 自己创建

- **v1**：worker 创建只允许用户/API（控制面动作）。LLM 可以创建 **task/goal**，不能创建 worker。
- **v1.5**：如果要做“agent 自己 spawn 子 agent”，给 reason 一个受策略限制的 `spawn` 能力：
  - 必须走 `WorkerSupervisor.create`；
  - 有 `maxChildren`、预算、ACL、父 session 限制；
  - 子 worker 的生命周期绑定父 session；
  - 默认关闭，需显式开启。
- 不要让 LLM 直接 `new` 一个 worker 或绕过 supervisor；那会绕过 ACL/快照/claim。

## 持久化与恢复

```
~/.buddy/
├─ state/
│  ├─ bodies.json       # endpoints
│  ├─ sessions.json     # companion -> {workers, template, status}
│  └─ workers.json      # manifests（含 ACL seed）
├─ templates/
│  └─ buddy-default.json
└─ agents/<short>/      # snapshots（reason transcript/tracker; library store）
```

- 启动：加载 manifests → 重连 bodies → `ensure` sessions（或懒加载到 seat online）。
- `suspend`：stop worker + snapshot；`resume`：restore + reconnect。
- `archive`：保留 snapshot，revoke identity；不路由。
- 断线：body facade 的 TaskMap 不持久化；旧 task 标 lost；reason 收 failed。

## 限制（防止“动态”变“失控”）

- `maxBodies`、`maxSessions`、`maxWorkersPerSession`、`maxTasksPerCompanion`。
- 每个 worker 的 `type` 必须已注册；参数 schema 校验。
- 创建/删除是**控制面**动作，需要 UI/API token；reason 的 `spawn` 需要额外策略。
- 每个 session 的 worker 只与自己的 body/inbox/library 通信；跨 session 走 `message`。
- 没有“每个 task 一个 worker”的默认行为。

## 测试

- `ensure` 幂等：重复 seat online 不重建。
- 两个 companion → 两个 session、两组 worker；A 不唤醒 B。
- 新 body endpoint → 新 MspLink；旧 session 不受影响。
- `worker add` 一个未知 type → 拒绝；合法 type → 创建并 seed ACL。
- 创建一半失败 → 回滚已建 worker。
- 重启 → 从 manifests/snapshots 恢复；archived session 不路由。
- `destroy` → identity revoked、claim released、worker gone。
- LLM 调用 `spawn`（v1.5）→ 策略拒绝/限额。

## Invariants

1. worker 由 `WorkerSupervisor.create(spec)` 创建；没有旁路 `new`。
2. session 由 `SessionRegistry.ensure(companion)` 幂等创建；重复调用不重建。
3. ID 来自模板 + UUID/短前缀，不写死。
4. task 不是 worker；不要为每个任务创建 worker。
5. 创建/销毁必须 seed/revoke ACL、claim、snapshot。
6. LLM 默认不能创建 worker；只能创建 task/goal。
