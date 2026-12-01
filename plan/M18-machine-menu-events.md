# M18 — 机器 Menu、世界状态与事件订阅

> 设计讨论记录：2026-12-01  
> 来源：两次关于“菜单能力 / 槽位生命周期 / Lua 回调 / 事件投递”的讨论，原样保存。  
> 状态：**当前基线**，讨论稿，未实现。  
> M16 的 `maps-api` SDK 设计已废弃，以本文为准。

## 讨论一：Menu View、World Observation、Events 两层/三层

可以，而且应该明确分成两层，不要混成一个“机器状态”。

## 第一层：Menu View（打开才有）

生命周期绑定当前打开的 `AbstractContainerMenu`。

```text
slots
buttons
menu progress
menu data
```

特点：

```text
打开 → 存在
关闭 → 失效
```

适合：

- 点槽位；
- 摆合成格；
- 按排序/开始/停止按钮；
- 读当前 Menu 同步的进度。

关闭后旧 `slot index`、按钮、快照全部作废。

## 第二层：World Observation（关闭可读）

直接读世界里的方块/实体，不依赖 Menu。

```lua
buddy.scan.block(pos).details.furnace
```

```json
{
  "fuel_seconds": 32,
  "cook_percent": 64,
  "cook_seconds_left": 4
}
```

特点：

```text
不打开也能读
只要区块加载、BlockEntity 在
不是 Menu 生命周期
```

现有熔炉就是这个能力。

但要注意：

```text
区块卸载 → 读不到
机器没加载 → 没有实时状态
```

## 第三层：Events（可选，推送）

这个可以有，但不是所有机器都有。

```text
machine.progress
machine.completed
machine.blocked
```

例如：

```lua
buddy.watch({
  target = {x=120,y=64,z=-35},
  event = "smelt.complete",
})
```

它不是 Menu 生命周期，而是世界事件订阅。

特点：

```text
机器完成 → 事件
即使 Menu 已关闭，也可以收到
区块卸载 → 事件停止
```

## 关系

```text
Menu View
  = 你现在能看到/点的这个界面

World Observation
  = 这台机器在世界里的当前状态

Events
  = 状态变化时主动告诉你
```

关闭 Menu 后：

```text
Menu View：没有
World Observation：还有
Events：如果订阅还在，可能有
```

## 现有实现情况

现在已经有：

```text
Menu View 的底层：menu.clicked / GuiItems / StationTask
World Observation：buddy.scan.block
```

还没有：

```text
公开的 buddy.menu
通用的 machine event
```

熔炉完成事件也没有现成 API；现在只能轮询：

```lua
local f = buddy.scan.block(pos).details.furnace
if f and f.cook_percent == 100 then ...
end
```

## 建议

先固定这两层语义：

```text
buddy.menu.*     → 只在 Menu 打开时有效
buddy.scan.*     → 关闭可读，受区块加载限制
```

事件作为第三层：

```text
buddy.watch.*    → 可选，机器/适配器提供
```

不要把 `progress` 硬塞进 Menu：
- Menu progress 是界面同步值；
- World progress 是机器实体状态；
- Event 是变化通知。

三者生命周期不同。

## 讨论二：Lua 回调、LLM/Lua 双订阅与投递优先级

方向合理，但当前不是“Lua 写个回调就能工作”。

## 现状

- Lua 是一段同步程序；
- API 调用是阻塞式 `ScriptCall`；
- 脚本结束，函数和局部状态就没了；
- 沙箱没有开放 `coroutine`；
- 游戏事件目前主要进 `InboxWorker` → LLM；
- 没有 Lua 事件订阅、回调注册、事件路由器。

所以现在：

```text
Lua 运行中
  → 只能主动调 API 等结果

事件到达
  → 进 LLM inbox
  → Lua 收不到
```

## 你想要的分层

可以这样设计：

```text
EventRouter
  ├── LLM 订阅（默认）
  ├── Lua 订阅（可选）
  └── 投递策略
```

### LLM 订阅

就是现在的 inbox：

```text
furnace.complete → reason worker
```

### Lua 订阅

需要一个**脚本作用域**的订阅：

```lua
local sub = buddy.event.on("furnace.complete", {target = pos}, function(ev)
  -- 处理
  return true  -- 表示已处理
end)

-- 等待事件，直到脚本结束
local ev = buddy.event.next(sub, {timeout = 60})
```

或者事件循环：

```lua
while true do
  local ev = buddy.event.next({timeout = 60})
  if ev.type == "furnace.complete" then
    handle(ev)
    break
  end
end
```

## 投递优先级

建议：

```text
1. Lua 有匹配订阅，且脚本还在运行
   → 先投递 Lua
2. Lua 处理成功（handler 返回 handled）
   → 不再投递 LLM
3. Lua 没订阅 / handler 失败 / 超时 / 脚本已结束
   → 投递 LLM inbox
```

不能出现：

```text
Lua 没处理，但事件被吞掉
```

所以需要明确 ack：

```json
{
  "event_id": "...",
  "handled": true,
  "by": "lua",
  "reason": "..."
}
```

## 订阅范围

有两个选择：

### A. 脚本作用域（推荐先做）

```text
Lua 程序启动时订阅
Lua 程序结束时自动退订
```

优点：

- 不会留下后台 Lua 回调；
- 生命周期清楚；
- 和“Lua 运行中”这个条件一致。

### B. Session 作用域

```text
Lua worker 常驻
程序结束后回调还在
```

更强大，但复杂：

- 需要常驻 Lua worker；
- 需要 coroutine/事件循环；
- 需要清理、超时、重入规则。

建议先做 A，不做 B。

## 对熔炉

现在没有熔炉完成事件，只有：

```lua
buddy.scan.block(pos).details.furnace
```

可以轮询：

```lua
while true do
  local f = buddy.scan.block(pos).details.furnace
  if f and f.cook_percent == 100 then break end
  buddy.time.wait(1)
end
```

要做事件，需要事件源：

```text
FurnaceWatcher
  → 每 tick/每 N tick 检查 BlockEntity
  → cook_percent 到 100
  → 发 machine.completed
```

或者模组适配器直接发。

## 结论

> **Lua 可以支持回调，但需要新增事件循环/订阅层，当前没有。**
>
> **LLM 和 Lua 可以同时订阅；Lua 先收，处理成功才抑制 LLM；失败/超时/未订阅则回退 LLM。**
>
> **第一版建议做脚本作用域订阅，不做常驻 Lua worker；熔炉完成事件需要单独的 watcher/adapter，不能靠现有 scan 自动推送。**
