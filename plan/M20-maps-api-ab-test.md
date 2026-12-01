# M20 — MAPS API A/B 实测

> 状态：计划，待实施  
> 日期：2026-12-01  
> 基线：M18（Menu View / World Observation / Events）  
> 前提：M16 已废弃，不再按 SDK 方案实现。

## 1. 目标

在**其他条件完全相同**的两个 Minecraft 实例中，对比：

```text
A：现有 Buddy，没有 MAPS API
B：新 Buddy + maps-api + 使用 MAPS API 的测试机器
```

验证三件事：

1. Agent 是否更容易掌握一台机器的操作与状态；
2. 事件推送与 Lua 回调是否可靠；
3. Token 消耗、试错轮次、完成时间是否下降。

## 2. 非目标

本轮不做：

- Native Client；
- 完整模组生态适配；
- 所有模组自动生成 MAPS API；
- 多 Agent 同时操作同一机器；
- 远程/跨世界操作。

## 3. A/B 实例

### A：基线

```text
mc-demo/maps-ab/instance-a/
```

内容：

```text
与 buddy-final-instance 相同的整合包
现有 buddy-neoforge-1.21.1-0.1.0.jar
没有 maps-api
没有 maps-test-provider
```

### B：实验组

```text
mc-demo/maps-ab/instance-b/
```

内容：

```text
相同整合包
新 buddy-neoforge jar（consumer）
maps-api jar
maps-test-provider jar
```

### 隔离要求

```text
两个实例不同目录
不同存档副本
不同日志目录
不共用 mods
不同时启动
```

两个实例的 mod 列表只允许以下差异：

```text
A: 旧 Buddy
B: 新 Buddy + maps-api + maps-test-provider
```

其余 mod、版本、配置、存档、模型、提示词完全一致。

## 4. 测试机器

为了控制变量，新增一个测试机器模组：

```text
maps-test-machine
```

### 机器能力

```text
1 个输入槽
1 个输出槽
1 个能量/燃料槽
1 个模式切换
start / stop
加工进度
阻塞原因
```

### 加工流程

```text
放入材料
  → 选择模式
  → 提供能量/燃料
  → start
  → 等待 progress
  → 产物进入输出槽
```

### 约束

```text
输入不够 → no_input
输出满   → output_blocked
没能量   → no_energy
模式不对 → wrong_mode
未启动   → idle
```

所有动作走真实服务端逻辑，不允许直接改进度/产物。

### Part I

测试机器同时提供：

```text
agent/modcard.json
agent/playbook/...
```

Part I 说明：

```text
机器在哪
放什么
放多少
模式怎么选
需要多少能量/燃料
如何判断完成
常见失败
```

### Part II

B 组额外提供：

```text
maps-api provider
  ├── observe
  ├── actions
  ├── task
  └── events
```

建议动作：

```text
machine.start
machine.stop
machine.set_mode
machine.put
machine.take
```

建议状态：

```text
state: idle | running | blocked | done
progress_percent
input_count
output_count
energy
mode
blocked.code / detail / hint
```

建议任务：

```text
machine.task("run", {count = 8})
```

建议事件：

```text
machine.started
machine.progress
machine.completed
machine.blocked
```

### 4.1 真实复杂机器目标：Mekanism 数字型采矿机

控制变量测试用 `maps-test-machine`；真实模组验证首选 **Mekanism 的数字型采矿机（Digital Miner）**。

选择理由：

```text
状态机多
配置项多
输入输出不直观
有能量
有过滤/反向/精准采集/自动输入输出
有长期运行任务
有阻塞状态
```

候选 observe 字段：

```text
state: idle | running | blocked | done
energy
energy_capacity
radius
min_y
max_y
silk_touch
inverse
redstone_mode
auto_pull
auto_eject
filters
mined_count
inventory
blocked.code / detail / hint
```

候选 action：

```text
digital_miner.start
digital_miner.stop
digital_miner.set_radius
digital_miner.set_y_range
digital_miner.set_filter
digital_miner.set_inverse
digital_miner.set_silk_touch
digital_miner.set_auto_pull
digital_miner.set_auto_eject
```

候选 task：

```text
digital_miner.task("mine", {filter = "c:ores/*", count = 64})
```

候选 event：

```text
digital_miner.started
digital_miner.progress
digital_miner.completed
digital_miner.blocked
digital_miner.inventory_full
```

接入方式：

```text
Mekanism 有公开 API 时，Provider 优先用公开 API；
没有公开入口时，桥梁插件明确标注适配的 Mekanism 版本。
```

需要记录：

```text
Mekanism 版本
数字型采矿机坐标
初始能量
过滤设置
半径/Y 范围
目标产物
```

### 4.2 温度机器目标：烘焙坊（Bakeries）

第二个真实模组目标：**烘焙坊（Bakeries）的烤炉**。

注意区分：

```text
烘焙坊 / Bakeries
  = 温度控制烤炉
  = 0–500°C
  = 面胚有最低温度、适宜区间、完美温度
  = 温度过高只出木炭

[Let's Do] Bakery
  = 燃料烤炉
  = 没有手动温度设定
```

选择理由：

```text
温度是显式状态
不同面胚有不同温度区间
完美温度有额外结果
温度错了会失败/烧焦
GUI 有温度调节控件
长活有进度
```

候选 observe 字段：

```text
state: idle | heating | baking | done | burnt | blocked
temperature_c
target_temperature_c
temperature_range_min
temperature_range_max
perfect_temperature_c
dough
progress_percent
output
blocked.code / detail / hint
```

候选 action：

```text
oven.set_temperature
oven.put_dough
oven.take_output
oven.start
oven.stop
```

候选 task：

```text
oven.task("bake", {dough = "bakeries:round_bread_dough", count = 4})
```

候选 event：

```text
oven.temperature_changed
oven.started
oven.progress
oven.completed
oven.burnt
oven.blocked
```

接入前要确认：

```text
1.21.1 是否有可用的 Bakeries 版本
烤炉的温度字段是否在服务端 BlockEntity 可读
温度调节是否只是客户端控件，还是服务端状态
```

## 5. 事件推送与 Lua 回调

B 组必须支持：

```lua
local sub = buddy.event.on("machine.completed", {subject = machine}, function(ev)
  -- 读产物、记录、继续下一批
  return true
end)

local ev = buddy.event.next(sub, {timeout = 120})
```

### 投递规则

```text
1. Lua 有匹配订阅且脚本仍在运行
   → 先投递 Lua
2. Lua handler 返回 handled
   → 不再投递 LLM
3. 没订阅 / handler 失败 / 超时 / 脚本结束
   → 回退 LLM inbox
```

### 第一版范围

```text
脚本作用域订阅
不做常驻 Lua worker
不做 session 作用域回调
```

### 不要默认 await

`await` 只适合脚本明确要等一条事件时使用。机器完成事件不应该默认把 Agent 停在那里。

事件投递应分四种去处：

```text
1. 正在运行且订阅了的 Lua
   → 交给 Lua handler
   → handled 后抑制 LLM

2. LLM inbox（紧急）
   → 机器阻塞、失败、需要决策

3. 非必要事件库（不紧急）
   → 熔炉完成、产物出现
   → Agent 正在干别的时先排队
   → 空闲/下一轮再处理

4. 丢弃/合并
   → 同类进度事件、可合并的重复事件
```

因此 Lua 侧需要：

```text
buddy.event.poll(opts)    非阻塞取一条
buddy.event.drain(opts)   取走当前队列
buddy.event.wait(opts)    显式阻塞，保留
```

`wait` 不再是唯一入口。

非必要事件库依赖未来的 M4 队列；M20 先验证：

```text
事件到达
  → Lua 活跃则 Lua
  → 否则 LLM inbox
  → 不紧急则标记 non_essential
```

### 必须记录

```text
event_id
subject
delivered_to: lua | llm | both
handled
fallback_reason
```

## 6. 世界准备

在同一个存档副本中预置：

```text
测试机器
材料箱
能量/燃料
输出箱
告示牌/说明
```

记录：

```text
机器坐标
材料箱坐标
输出箱坐标
初始材料数量
目标产物数量
```

A/B 使用同一份世界快照，运行前恢复。

## 7. 测试提示词

对 A/B 使用完全相同的提示词：

```text
用旁边的测试机器，把箱子里的 8 份原料加工成产物。
材料已经准备好，不需要去找。
完成后报告产物数量和机器状态。
```

不提供逐步指令，不告诉它槽位编号。

## 8. 运行流程

```text
1. 恢复世界快照
2. 启动实例 A
3. 启动 Brain / 连接 Buddy
4. 发送相同提示词
5. 等待完成或超时
6. 记录日志、usage、事件
7. 完全关闭 A
8. 恢复世界快照
9. 启动实例 B
10. 重复相同流程
```

每组至少跑 3 次；有条件跑 5 次。

## 9. 指标

### 主指标

```text
任务是否成功
完成时间
LLM 轮次
总 token
失败动作次数
```

### 次指标

```text
tool calls
observe 次数
重复 observe
人工干预次数
事件数量
Lua handled 次数
LLM fallback 次数
```

### 数据来源

```text
~/.buddy/logs/usage.jsonl
~/.buddy/logs/events.jsonl
Minecraft latest.log
runtime 日志
```

## 10. 预期

### A 基线

```text
看 GUI
猜槽位
猜按钮
反复观察
失败无原因
轮询进度
Token 高
轮次多
```

### B 实验

```text
observe 得到结构化状态
act 得到类型化结果
task 等待完成
event 推送完成
Lua 回调处理
Token 低
轮次少
```

如果 B 没有改善，优先检查：

```text
API 元数据是否太大
provider 是否真的接入
事件是否真的送达
Lua 回调是否被 LLM 兜底
机器动作是否仍走真实逻辑
```

## 11. 实施顺序

### P0：maps-api 核心

```text
SubjectRef
Capability
Provider 注册
Consumer 查找
observe / act / task / event
```

### P1：新 Buddy consumer

```text
maps.* 暴露到 Lua
consumer 调用 provider
无 provider 回退现有 scan/use/menu
```

### P2：测试机器

```text
maps-test-machine
  ├── 机器逻辑
  ├── GUI
  ├── Part I
  └── MAPS provider
```

### P3：事件与 Lua

```text
事件注册
事件队列
脚本作用域订阅
Lua 优先 / LLM 回退
ack / timeout / error
```

### P4：A/B 实例

```text
复制 buddy-final-instance
清理 .bak
生成 instance-a / instance-b
固定 mod 列表
复制存档
```

### P5：实测

```text
A 组 3 次
B 组 3 次
对比报告
```

## 12. 验收

```text
A/B 仅允许指定 mod 差异
两边世界快照一致
B 能 observe 机器状态
B 能 act 机器动作
B 能 task 加工
B 能收到完成事件
Lua 回调能处理并抑制 LLM
失败能回退 LLM
两边日志可对比
```

## 13. 风险

- API 元数据过大，B 的 Token 反而更高；
- 事件路由重复投递；
- Lua 回调阻塞脚本；
- provider 绕过真实机器逻辑，导致“作弊”；
- 测试机器太简单，不能代表真实模组；
- 两边世界状态因人工操作不一致。

## 14. 后续

A/B 通过后，再考虑：

```text
真实模组 provider（Farmer's Delight / 烟火凡人心）
更多机器类型
事件订阅扩展到 session
Native Client 对照
```
