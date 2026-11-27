# 日志与 token 分析

runtime 落盘两类 JSONL，默认在 `~/.buddy/logs/`：

| 文件 | 内容 | 用途 |
|---|---|---|
| `usage.jsonl` | 每轮 LLM 一行：token、transcript 规模、工具、耗时、stop_reason | 找 token 花在哪 |
| `events.jsonl` | runtime/worker 事件（不含流式 delta） | 看工具执行与用户输入的时序 |

日志是本机文件，不写 API key。事件里的 `text` 可能包含聊天内容；分享日志前自行脱敏。

## usage.jsonl 字段

| 字段 | 说明 |
|---|---|
| `ts` / `session_id` / `companion_id` / `reason_id` | 时间与路由 |
| `trace_id` | 对应一轮 `reason.start/end` |
| `model` | provider model |
| `input_tokens` / `output_tokens` / `total_tokens` | 本轮的 token |
| `cache_read_tokens` / `cache_write_tokens` / `cache_miss_tokens` | DeepSeek 缓存命中/写入/未命中；命中率 = read / input |
| `stop_reason` | `stop` / `tool_calls` / … |
| `duration_ms` | LLM 调用耗时 |
| `transcript_messages` / `transcript_chars` | 发送前的 transcript 规模 |
| `system_chars` | system prompt 字符数 |
| `tool_count` | 暴露给模型的工具数 |
| `tool_calls` | 本轮模型调用的工具名数组 |

`events.jsonl` 一行至少包含 `ts`、`type`、`source`、`session_id`、`payload`。
`iface.input` / `iface.abort` / `iface.session.open|close` / `iface.kill`
是 UI 侧动作；`ui.task` 的 heartbeat 不落盘。

## 命令

```bash
# 汇总：总 token、按 session、按工具、按 stop_reason、Top input rounds
node apps/runtime/src/usage-report.ts

# 只看一个 session
node apps/runtime/src/usage-report.ts --session 21f5d461

# 机器可读
node apps/runtime/src/usage-report.ts --json

# 指定文件
node apps/runtime/src/usage-report.ts ~/.buddy/logs/usage.jsonl

# 或
pnpm usage
```

## 从日志看“工具执行时插话”

真实日志示例（`events.jsonl`）：

```
08:06:16.991  iface.input   用 lua 运行 buddy.time.wait(20)...
08:06:17.498  reason.end    stop=tool_calls
08:06:17.499  ui.task       buddy.task started
08:06:17.558  iface.input   你在干嘛？...
08:06:17.558  reason.start
08:06:18.670  reason.response
08:06:19.187  ui.task       buddy.task.progress
```

工具 task 在 17.499 开始，用户在 17.558 插话，18.670 就回复；19.187 的 progress
说明身体任务仍在跑。**reason 不 await 工具**，新输入直接开新一轮；旧 call 被 park，
结果晚到后作为 late result 写回 transcript 并唤醒下一轮。

## 优化 token 的入手点

- **看 `input_tokens` 与 `transcript_chars` 的相关性**：Top input rounds 往往是
  transcript 太长或工具结果太大。
- **看 `tool_calls` 分布**：`state`/`inventory` 类重复查询可改成一次读取 +
  让 body 在任务结果里带状态。
- **看每轮 `input_tokens` 中 cache-read 的比例**：system prompt / 前缀稳定才有缓存。
- **看一次用户请求产生几轮**：模型为了“确认任务是否完成”反复调工具，可以用
  prompt 约束（当前 system prompt 已要求任务运行时先文本回答）。
- **看 late result**：长任务的 late result 会触发新一轮；如果结果太大，先摘要再
  写回 transcript。

## 压缩阈值与缓存账

DeepSeek 的前缀缓存是自动的：只要前缀（system + 历史）不变，后续请求大部分
按 **cache hit** 计价。压缩会重写前缀，代价是：

1. 摘要请求本身用不同 system，基本是 cache miss；
2. 压缩后的第一轮也是新的前缀，第一次 miss；
3. 之后才重新预热缓存。

所以**不要按固定轮数/小阈值频繁压缩**。用以下记号：

- `P`：压缩前 prompt tokens；
- `P'`：压缩后 prompt tokens（通常约 `0.15–0.3 P`）；
- `h` / `m`：cache-hit / cache-miss 单价；
- `o`：输出单价；`S`：摘要输出 tokens。

一次压缩的额外成本约：

```
C = P*m + S*o + P'*(m-h)
```

压缩后每轮节省：

```
save = (P - P')*h
```

回本轮数：

```
N ≈ C / save
```

按 2026-11 的 `deepseek-flash`（V4.1-Flash）档估算：`h≈$0.003/M`，
`m≈$0.15/M`，`o≈$0.60/M`（off-peak；peak 翻倍）。`m/h≈50`，所以：

```
N ≈ (50 + 0.1 + 0.2*49) / (0.8*1) ≈ 75–80 轮
```

即：**在 Flash 上，压缩一次通常要聊 75+ 轮才回本**；只有接近 1M 上下文上限、
不得不压缩时才划算。日志里 11,801 input / 11,648 cache-read 的一轮，实际成本
约 `$0.0001`；同规模压缩一次约 `$0.0027`。频繁压缩会显著变贵。

推荐：

| 设置 | 默认 | 说明 |
|---|---|---|
| `compactAtTokens` | `800000` | Flash 1M 上下文的 ~80%；128k 老模型用 `96000` |
| `keepRecentMessages` | `8` | 压缩后保留最近 8 条原文 |
| `maxToolResultChars` | `4000` | 单个工具结果超过就截断，避免单条撑爆 |

> 大上下文不是“更便宜”，而是“同样单价下可以少压缩”。**每轮仍然按实际
> prompt tokens 计费**；不要为了用满 1M 而把所有历史都塞进去。缓存命中率
> 通常看 `cache_read / input`，UI 顶栏和日志都会显示。

用户自定义优先级：CLI flag > 环境变量 > `~/.buddy/config.json`：

```bash
BUDDY_COMPACT_AT_TOKENS=96000
node apps/runtime/src/main.ts --compact-at-tokens 96000
```

> 如果只想要“省钱”而不是“防爆上下文”，可以把阈值设到接近模型上限
> （128k 模型用 100k–110k；1M 模型用 800k–900k）；压缩越少，缓存前缀越稳定。
> 如果经常长任务 + 长工具输出，优先调小 `maxToolResultChars`，不要调小
> `compactAtTokens`。

## 日志生命周期

- runtime 每次启动都会追加，不自动轮转；长期运行需按大小切分/归档。
- `POST /api/kill` 只清 session 内存状态，不删日志。
- 归档 transcript 不会删日志；两者独立。
