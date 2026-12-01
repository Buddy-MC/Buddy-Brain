# M17 — Native Client Hand

> 设计日期：2026-12-01  
> 状态：设计记录，未实现  
> 目标：补第三种 Hand：真正带模组的 Minecraft 客户端，而不是服务端假玩家或 mineflayer。

## 1. 三种 Hand 的区别

三种 Hand 的区别，实际上是三个不同的技术取舍：

- Mod Hand：模组能力强、资源开销相对较低，但需要服务端和客户端同时安装。
- mineflayer：轻量、可以加入任意原版服务器，但不支持模组服务器。
- Native Client：可以加入各种服务器，能截图，视觉效果最好，但资源占用较高。

重新整理后的能力对比

| 维度 | Mod Hand | Mineflayer | Native Client |
|---|---|---|---|
| 原版服务器 | 视安装条件 | 支持 | 支持 |
| 模组服务器 | 支持 | 不支持 | 支持 |
| 模组服务端 API | 强 | 不支持 | 通过客户端桥接 |
| 截图 | 不擅长 | 不擅长 | 支持 |
| 视觉效果 | 有限 | 有限 | 最好 |
| 资源开销 | 较低 | 较低 | 较高 |
| 安装要求 | 服务端和客户端都安装 | 无需模组客户端 | 需要独立客户端 |

**Buddy 的设计哲学：One Brain, Multiple Hands. Use the right Hand for the right world.**

Native Client 不替代前两个 Hand；它补“只有真客户端才能做”的能力。

## 2. 为什么需要

### Mod Hand 的边界

强：

- 服务端逻辑；
- 模组注册表；
- 方块/实体/容器；
- 无 GPU。

弱：

- 不是完整客户端；
- 客户端模组、按键、屏幕、渲染、音效、资源包不完整；
- GUI 多数靠模拟；
- 第一视角截图/客户端事件困难。

### mineflayer 的边界

强：

- 轻量；
- 原版协议；
- 远程服务器；
- 不需要模组。

弱：

- 不能装客户端模组；
- 不能进要求客户端模组的服务器；
- 没有 GUI、渲染、按键、客户端事件；
- 模组服基本不可用。

### Native Client 补什么

- 加入需要客户端模组的服务器；
- 使用 JEI/EMI、HUD、按键、客户端事件；
- 真正打开 GUI 并点击；
- 读取客户端状态；
- 第一视角/离屏截图；
- 资源包、音效、模型；
- 更接近玩家等价操作。

## 3. 核心边界

### 必须是独立客户端

```text
用户客户端：用户玩，Buddy 不碰
Buddy 客户端：独立账号/实例，隐藏窗口，归 Buddy 控制
```

不要直接操控用户正在玩的客户端。

原因：

- 抢焦点、干扰输入；
- 服务器可能把两者当成同一客户端；
- 权限、审计、封号风险说不清；
- 用户无法同时正常玩。

### 不是“远程桌面”

不是 OS 级鼠标键盘自动化，而是：

```text
客户端桥接模组
  → 读客户端状态
  → 调用客户端输入管线
  → 读 Screen/Menu
```

### 不用于绕过规则

Native Client 不是反作弊规避工具。  
服务器禁止客户端自动化时，不应使用。

## 4. 架构

```text
Buddy Brain
  └── MSP
        └── Native Client Hand
              ├── Minecraft 客户端进程（独立实例）
              ├── 客户端桥接模组
              ├── 隐藏窗口/离屏渲染
              ├── 输入管线
              ├── GUI 读取/点击
              ├── 状态快照
              └── 可选截图
```

桥接模组暴露：

```text
buddy_world
buddy_state
buddy_create/despawn
buddy_gui       打开/读取/点击
buddy_input     按键/鼠标/聊天
buddy_screenshot
```

不一定全部一次做完。

## 5. 运行模式

### 模式 A：隐藏窗口

- 客户端正常渲染；
- 窗口不可见/最小化；
- 适合 GUI、截图、客户端模组；
- 需要 GPU/OpenGL。

### 模式 B：离屏渲染

- 不创建可见窗口；
- 渲染到 FBO；
- 更干净，但和光影/驱动兼容复杂。

### 模式 C：无渲染

- 只跑客户端逻辑，不渲染；
- 最轻；
- 但很多客户端模组/截图不可用。

建议先做 A，再考虑 B。  
C 只适合纯逻辑任务，不能叫完整 Native Client。

## 6. 账号与实例

- 独立游戏目录；
- 独立 `mods/`；
- 独立资源包/配置；
- 独立账号（离线或正版，按服务器规则）；
- 独立 MSP 端点；
- 独立 world_key。

不要和用户实例共用：

```text
.minecraft/
mods/
config/
saves/
```

## 7. 状态与动作

### 状态

```text
player position / dimension / health / food
screen / menu / containerId
inventory / selected slot
client-only mod state
world time/weather
```

### 动作

```text
key down/up
mouse move/click
chat / command
open screen / click slot
use item / attack / place
```

### 反馈

```text
screen changed
menu slot changed
chat/action bar
item delta
client event
```

## 8. 与 MAPS 的关系

- MAPS Part I 仍然提供结构化知识；
- Native Client 提供“玩家等价”的 Hand 能力；
- Part II 可选；
- 截图/第一视角可以成为 Native Client 的可选能力，不要求所有模组支持。

## 9. 风险

1. **内存/GPU**：每个客户端都是一整个 Minecraft。
2. **模组兼容**：客户端模组可能崩溃、弹窗、抢焦点。
3. **服务器规则**：自动化可能被禁止。
4. **账号安全**：不要把用户主账号交给无人值守客户端。
5. **窗口/输入**：隐藏窗口仍可能被系统/驱动影响。
6. **审计**：必须能区分用户操作和 Buddy 操作。
7. **升级**：客户端、模组、Java、NeoForge 版本组合复杂。

## 10. 分期

### P0 — 最小客户端桥

- 独立实例；
- MSP 端点；
- `buddy_world` / `buddy_state`；
- 聊天/移动/简单输入；
- 不截图。

### P1 — GUI 与截图

- 读取当前 Screen/Menu；
- 点击槽位/按钮；
- 隐藏窗口；
- 第一视角截图（可选离屏）。

### P2 — 客户端模组能力

- JEI/EMI 查询；
- 客户端事件；
- 资源包/音效；
- 多实例管理。

## 11. 验收

- 客户端能独立启动并加入模组服；
- MSP 能读到玩家/屏幕/容器状态；
- 能完成一次真实 GUI 操作；
- 用户客户端不受影响；
- 隐藏窗口不抢焦点；
- 有明确审计记录；
- 不依赖用户主账号。

## 12. 非目标

- 不替代 Mod Hand；
- 不替代 mineflayer；
- 不驱动用户正在玩的客户端；
- 不做反作弊规避；
- 不要求所有任务都走 Native Client；
- 不在 P0 做完整渲染器/光影。

## 13. 结论

Native Client 是第三种可选 Hand：

```text
服务端/模组逻辑 → Mod Hand
轻量原版/远程 → mineflayer
真客户端/GUI/渲染/客户端模组 → Native Client
```

