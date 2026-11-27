# library（self-extension，不是 worker）

> 图：[`library.mmd`](library.mmd) · [`library.svg`](library.svg) · [`library.png`](library.png)  
> 信号矩阵：[`signals.md`](signals.md)

## 职责

runtime 自持的 **memory / skills / todo**。它是 reason worker 的 self-extension：

- 有自己的存储（`~/.buddy/agents/<id>/memory.json`、`todo.json`、`skills/`）；
- **没有独立的 worker id、没有总线身份**；
- LLM 调用 `memory` / `skill` / `todo` 时，reason 在本地执行并写 tool_result；
- 记忆索引变化时，reason 在下一轮把 `<memory>` 注入 transcript；
- 计划/记忆变化通过 `ui.plan` / `ui.memory` 广播给 UI。

这与 niq 的 `context.compress` / `program.*` 同一模式；需要跨 Buddy 共享或独立重启时，再抽成 `library` worker。

## 工具

| 工具 | 行为 |
|---|---|
| `memory` | `remember` / `recall` / `forget`；索引是 `<memory>` 一行一条 |
| `skill` | 读取 `skills/<name>.md` 或 `skills/<name>/SKILL.md`；frontmatter 的 `description` 进索引 |
| `todo` | 写入整份计划；`[ ] [>] [x] [-]`，有剩余工作时恰好一个 `[>]` |

## 存储

```
~/.buddy/
├─ skills/                         # 全局技能（用户可编辑）
└─ agents/<short>/
   ├─ memory.json                  # notes
   ├─ todo.json                    # 当前计划
   └─ skills/                      # 该 Agent 的覆盖技能
```

- 记忆索引只在变化时注入；不放进 system prompt（会打碎缓存）。
- 技能索引在 session 创建时拼进 system prompt；改技能后重启 session 生效（M2）。
- `todo` 计划在 tool call/transcript 里；UI 从 `ui.plan` 渲染。

## 事件

| 事件 | 目标 | 触发 |
|---|---|---|
| tool_result（`memory`/`skill`/`todo`） | reason（self） | 本地工具执行完 |
| `ui.plan` | iface/UI | `todo` 更新；带 `session_id` / `companion_id` / `items` |
| `ui.memory` | iface/UI | `remember`/`forget`；带 `session_id` / `companion_id` / `index` |
| `<memory>` 注入 | reason transcript | 索引变化/restore 后下一轮 |

## 错误

- memory 缺 description / skill 不存在 / todo 标记非法：tool_result 带错误，让模型自己改。
- 文件损坏：memory/todo 从空开始；下一次写入重写。
- 路径穿越：`skill` 的 `file` 必须落在 skills 目录内。

## 测试

- remember/recall/forget；索引内容。
- skillsIndex/skill 读取。
- todo 合法/非法（缺 `[>]`）。
- reason：`memory` 作为 local tool；下一轮注入 `<memory>`。
- UI：`ui.plan` / `ui.memory` 带 session/companion id。

## Invariants

1. library 不是 worker；没有总线身份。
2. LLM 调用的能力是 tool event/self-extension，不是直接改内存。
3. 记忆索引只在变化时注入，不进 system prompt。
4. 技能索引可进 system prompt；正文按需 `skill` 读取。
5. todo 是整份替换，不是增量。
