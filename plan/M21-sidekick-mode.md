# M21 — 小跟班模式（Sidekick Mode）

> 状态：设计完成，待实现  
> 目标：给另一个 AI / 开发者一份可以直接开工的实现说明。  
> 范围：Brain 侧模式控制 + 现有 Buddy API；第一版不新增模组 API。

## 1. 一句话

**小跟班模式不是自由 Agent，而是“跟着主人、顺手帮忙、不擅自行动”的陪伴模式。**

```text
自由模式：
  Agent 自己规划、自己找事、可以做白日梦

小跟班模式：
  Agent 跟随主人
  主人优先
  只做附近、低风险、可解释的协助
  不主动远行、不主动拆建、不主动战斗（除非开启）
```

## 2. 目标用户

```text
主人正在挖矿、砍树、探索、搭房子
Agent 跟在旁边
帮捡掉落物
递工具/食物
提醒危险
偶尔说话
```

## 3. 非目标

第一版不做：

```text
自动打 Boss
自动远距离采集
自动建造大型建筑
自动交易/拆别人家
无人值守长时间运行
跨维度传送
```

这些属于自由模式或专门任务。

## 4. 模式优先级

```text
小跟班 > 自由行动
主人输入 > 小跟班循环
危险反射 > 小跟班循环
白日梦 = 关闭
```

小跟班开启时：

```text
DaydreamWorker.enabled = false
自主 plan 不启动
只保留主人指令和低风险协助
```

## 5. 状态机

```text
OFF
  │ enable
  ▼
FOLLOWING
  ├── 主人远离 → CATCHING_UP
  ├── 附近有掉落物 → COLLECTING
  ├── 主人受伤/被攻击 → GUARDING（可选）
  ├── 主人要求物品 → HANDOFF
  ├── 主人停下 → WAITING
  └── disable / 主人离线 → OFF
```

```text
WAITING
  → 主人重新移动 → FOLLOWING
  → 危险 → GUARDING
```

```text
CATCHING_UP
  → 追上 → FOLLOWING
  → 走不到 → WAITING + 报告
```

## 6. 配置

```json
{
  "enabled": false,
  "followDistance": 3,
  "catchUpDistance": 5,
  "maxDistance": 32,
  "collectDrops": true,
  "collectRadius": 6,
  "collectOwnerDrops": false,
  "handoff": true,
  "guard": false,
  "warnOwnerLowHp": true,
  "quiet": false,
  "maxCollectPerCycle": 5
}
```

### 默认

```text
跟随距离 3
超过 5 格开始追
32 格以上不追，先报告
只捡主人附近 6 格内的掉落物
不捡主人刚丢出的物品
不自动攻击
低血量提醒
```

## 7. 循环

第一版用 **宿主侧循环**，不用 LLM 每 tick 推理。

```text
每 1–2 秒：
  读 owner / self / 附近
  选一个动作
  执行
  回到 wait
```

### 伪代码

```text
while mode == SIDEKICK:
  state = body.state()
  owner = nearest owner player
  if owner == null:
    wait 2s; continue

  distance = owner.distance(self)

  if distance > config.maxDistance:
    say("太远了，我追不上")
    wait 2s; continue

  if distance > config.catchUpDistance:
    buddy.move.follow(owner, {distance: followDistance, seconds: 5})
    continue

  if config.guard and owner.isAttacked:
    buddy.fight.attack(attacker)
    continue

  if config.collectDrops:
    drops = buddy.scan.entities("item", {radius: collectRadius})
    take up to maxCollectPerCycle:
      if drop is near owner and not ownerDropped:
        buddy.move.walk(drop, 1)
    continue

  wait 2s
```

### 重要

不要在循环里调用 LLM。

```text
LLM 只负责：
  开启模式
  解释异常
  决定是否升级为自由模式
  和主人对话
```

## 8. 工具/物品递交

触发：

```text
主人在聊天里说“给我镐/给我面包”
```

执行：

```text
走到主人身边 2 格内
  → buddy.gear.hold(item)
  → 面朝主人
  → buddy.inv.drop(item, {count})
```

要求：

```text
只递交主人点名或明确允许的物品
不主动丢贵重物品
递完报告
```

## 9. 危险

### 默认

```text
不攻击
只在主人低血量/附近敌对生物时提醒
```

### 可选 guard

```text
仅当：
  主人先被攻击
  或敌对生物进入 4 格
攻击目标：
  不是主人
  不是主人的宠物
  不是其他 Agent
```

权限层仍会裁决。

## 10. 声音

```text
开启/关闭模式
追上/跟不上
捡到重要物品
主人低血量
递交物品
```

不播报每一步。

## 11. 与 Daydream 的关系

```text
SIDEKICK 开启
  → DaydreamWorker 禁用
  → 不生成空闲计划
  → 不主动找事
```

关闭小跟班后：

```text
恢复自由模式
Daydream 重新按自己的 idle 条件工作
```

## 12. UI / 接口

第一版最小：

```text
Tauri Agent 卡片：
  [小跟班模式] 开关
  跟随距离
  自动捡取
  自动护卫
  暂停
```

运行时 API：

```text
POST /api/agents/:id/sidekick/enable
POST /api/agents/:id/sidekick/disable
PATCH /api/agents/:id/sidekick
GET  /api/agents/:id/sidekick
```

游戏内：

```text
/buddy sidekick on
/buddy sidekick off
/buddy sidekick status
```

## 13. 失败与恢复

```text
主人离线
  → WAITING，不追
  → 主人回来继续

身体死亡
  → 模式暂停
  → 复生后重新 FOLLOWING

世界切换
  → 暂停
  → 新世界确认后恢复

追不上
  → 报告一次
  → 进入 WAITING，不无限重试
```

## 14. 验收测试

```text
1. 主人走 10 格 → Agent 跟上，保持 3 格
2. 主人停下 → Agent 停在附近，不绕圈
3. 主人丢物品 → Agent 捡起（若允许）
4. 主人明确丢弃 → 不捡
5. 主人要镐 → 走到 2 格内递交
6. 主人低血量 → 提醒
7. 敌对生物靠近 + guard off → 不攻击，只提醒
8. guard on + 主人被攻击 → 攻击敌人
9. 主人退出 → WAITING，不追出世界
10. 主人回来 → 恢复 FOLLOWING
11. 关闭模式 → 立即停止循环
12. 开启模式 → Daydream 不启动
```

## 15. 实现任务（给另一个 AI）

按顺序做，不要一次改核心：

### P0

```text
新增 SidekickConfig
新增 SidekickMode 状态机
新增 SidekickLoop（宿主定时器）
接 state / owner / scan / move / drop
```

### P1

```text
Tauri 开关
游戏命令
日志/指标
```

### P2

```text
guard
handoff
Daydream 互斥
```

### P3（可选）

```text
把跟随 + 捡取做成模组原生 SidekickTask
减少 Lua 循环和任务切换
```

## 16. 不做的事

```text
不要每个 tick 调 LLM
不要让小跟班自己远行
不要自动拆主人建筑
不要自动攻击村民/宠物/其他 Agent
不要把 Daydream 和小跟班混在一起
```

## 17. 一句话交付

> **小跟班模式 = 一个宿主侧的低成本跟随/协助循环；主人优先、只做附近低风险动作、不调用 LLM 每 tick；Daydream 在模式期间关闭。**
