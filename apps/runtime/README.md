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
    "maxToolResultChars": 4000
  },
  "provider": {
    "apiKey": "${DEEPSEEK_API_KEY}",
    "baseURL": "https://api.deepseek.com",
    "model": "deepseek-flash"
  }
}
```

`apiKey` 支持 `${ENV}` 展开；runtime 不会把 key 写进日志或仓库。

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
