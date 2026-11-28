# @buddy/runtime

同机 runtime：一个 MSP 连接、一个 EventBus、N 个 Buddy session。UI 通过
HTTP + SSE 连接它，不直接碰 MSP。

## 启动

```bash
# 演示：FakeBuddy + DemoProvider，不连接 Minecraft、不调用 LLM
pnpm --filter @buddy/runtime dev:demo

# 真实：先启动 Minecraft + Buddy 模组，并设置 key
export DEEPSEEK_API_KEY=sk-...
pnpm --filter @buddy/runtime start
```

默认：

- UI/SSE: `http://127.0.0.1:8790`
- MSP: `127.0.0.1:8766`
- store: `~/.buddy`
- config: `~/.buddy/config.json`（可选）

配置优先级：CLI flag > 环境变量 > `~/.buddy/config.json` > 默认值。

```json
{
  "runtime": {
    "endpoint": "127.0.0.1:8766",
    "port": 8790,
    "bodyId": "local",
    "nodesDir": "~/.msp/nodes",
    "storeRoot": "~/.buddy",
    "compactAtTokens": 800000,
    "keepRecentMessages": 8,
    "maxToolResultChars": 4000,
    "planAheadMs": 0,
    "mspNodeId": "buddy-brain",
    "mspPeerId": "buddy"
  },
  "provider": {
    "apiKey": "${DEEPSEEK_API_KEY}",
    "baseURL": "https://api.deepseek.com",
    "model": "deepseek-flash"
  }
}
```

`apiKey` 支持 `${ENV}` 展开；runtime 不会把 key 写进日志或仓库。

`planAheadMs` 是“身体动作跑了多久后开一轮规划”的阈值（毫秒）：**0 = 关闭（默认）**；
大于 0 时，每个超过阈值的 `lua` 动作会多一次 LLM 规划轮，建议只在确实需要提前想下一步时
设成 `30000` 以上。环境变量 `BUDDY_PLAN_AHEAD_MS`、CLI `--plan-ahead-ms` 可覆盖。

**多个 MSP 节点**：`mspNodeId` 是 runtime 自己的节点 id，必须在一台机器/共享
`~/.msp/nodes` 内唯一（例如 `brain-a`、`brain-b`）。`mspPeerId` 是身体端 node id 的
**前缀**（默认 `buddy`），匹配 `buddy` 或 `buddy-*`。

模组端 `msp_node.json` 的 `auto_suffix` 默认 `true`：启动时把 `node_id`（默认 `buddy`）
变成 `buddy-<8位随机>`，避免同时开两个模组时 presence/HELLO 串号；内部 companion UUID、
任务、claim 不受影响。要固定 id 就设 `"auto_suffix": false` 并自己保证唯一。

两个模组对应两个 direct endpoint 时，各自 runtime 用默认 `--msp-peer-id buddy` 即可；
如果靠 discovery 同时看到两个 `buddy-*`，请给每个 runtime 独立的 `nodes_dir` 或显式
endpoint，避免一个 link 选错 peer。**多个 agent 共用一个身体端点时不需要拆 node id**——
MSP 用 companion UUID 区分角色；只有多个身体/客户端进程才需要。

默认模型是 `deepseek-flash`（V4.1-Flash，1M context）。压缩阈值默认
`800000` prompt tokens（1M 的 ~80%）。不要调太低：DeepSeek 前缀缓存命中
约为 miss 价的 1/50，压缩会打断缓存；在 1M 模型上压缩一次通常要几十轮才回本。
算法和自定义方式见 [`docs/LOGS.md`](../../docs/LOGS.md#压缩阈值与缓存账)。

## API

| Method | Path | 用途 |
|---|---|---|
| GET | `/api/health` | 连接、provider、model、session 数 |
| GET | `/api/buddies` | `buddy_list` + 已打开 session |
| GET | `/api/sessions` | session 列表、usage |
| GET | `/api/agents` | 团队、agent cards、work board、area claims |
| GET/POST | `/api/work` | 查看 / owner 创建 work item |
| GET/POST | `/api/team` | 查看 / 设置 `{mode,leader,members}` |
| POST | `/api/sessions` | `{companion}`：claim + 创建 reason/body/inbox |
| DELETE | `/api/sessions/:sid` | 停止一个 session（release claim） |
| POST | `/api/sessions/:sid/input` | `{text, mode}`；mode = append/interrupt/schedule |
| POST | `/api/sessions/:sid/abort` | 取消本轮 LLM + 在飞任务 |
| GET | `/api/sessions/:sid/state` | `buddy_state` |
| GET | `/api/sessions/:sid/history` | runtime 侧聊天记录（刷新 UI 用） |
| POST | `/api/kill` | 停止全部 session |
| GET | `/api/events` | SSE：`reason.*` / `ui.*` / `body.*` / `system.*` |

`sid = bodyId:companionId`。SSE 一条流带所有 session；UI 按 payload 的
`session_id` 路由，`source` 仍是 reason worker id。

## 多智能体协作（P0）

- 每个 session 额外拿到 `agent` 与 `work` 两个本地工具。
- `~/.buddy/team.json`：`{mode:"leader|peer|hybrid", leader:"Buddy", members:[...],
  allow_member_to_member, wake_budget_per_hour}`。leader 模式下队员只能给 leader 发消息；
  只有 leader 的 `assign`/`escalate` 可以 `wake=true`，且受每对每小时预算限制。
- `~/.buddy/shared/board.json`：work item（`w-1`）与 area claim（`a-1`），不是身体任务；
  一个 work item 可以派生出很多 `buddy.task` 执行。
- `~/.buddy/shared/messages.jsonl`：agent 邮件审计。
- agent card：`~/.buddy/agents/<shortId>/agent.json`，字段 `role/intro/capabilities`。
- `agent.message` 默认 ambient（只进 transcript，不额外开一轮）；leader 的 assign/escalate
  才会唤醒目标。这样可以避免两个外部 Brain 互相唤醒、双倍账单。

工具速览：

```text
agent list | profile | team | send(to,text,intent,refs,reply_to,wake)
work  list | get | post | assign | claim | start | update | block | complete | fail |
      release | claim_area | renew_area | release_area | claims
blueprint list | info | plan | stock | build   # only for designer agents (Architect)
```

`work update` 可以重写 `title`/`description`（leader 可改任意工单）；工单描述只写目标、范围、
验收和汇报格式，不写矿道几何或身体级步骤——方法归 specialist。

Architect 的 `blueprint` 私有库在 `~/.buddy/agents/<shortId>/blueprints/`，
共享回退在 `~/.buddy/blueprints/`；`build` 按 chunk 返回 Lua，用 `lua` 执行。

## 日志

runtime 追加写：

- `~/.buddy/logs/usage.jsonl`：每轮 LLM 的 token / transcript 规模 / 工具 / 耗时。
- `~/.buddy/logs/events.jsonl`：事件时序（不含流式 delta 和 task heartbeat）。

```bash
node apps/runtime/src/usage-report.ts
node apps/runtime/src/usage-report.ts --json
```

字段与分析方法见 [`docs/LOGS.md`](../../docs/LOGS.md)。

## 安全边界

- HTTP 只绑 `127.0.0.1`，没有远程监听。
- 不提供“同意 consent”接口：征询只能在游戏内回答。
- API key 只进 provider，不返回给 UI。
- `--fake-body` 使用 `nodesDir/demo` 子目录，避免和真实 `buddy` 节点在同一
  discovery 目录里重名。
