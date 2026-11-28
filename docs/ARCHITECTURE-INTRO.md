# Buddy 架构介绍：Brain / Hands 分离

> 用途：对外讲解 + 视频 AI 素材。  
> 日期：2026-11-28  
> 说明：下面先逐字保存主人的原话，再给解释、架构图和分镜建议。

---

## 一、原话（逐字保存）

> 能不能写个我们的架构介绍？关于我们的brain hands分离架构，我们第一个进行宣传的，准备使用mineflayer，他可以直接将大肥鱼加入你的服务器，或者将大肥鱼、克劳德、豆包、哈基米一起加入。很好玩。在介绍原理的时候就可以提到。提到我们的 mineflayer 对模组的支持很不好，所以我们有模组端，可以使用一个brain连接Mineflayer端和模组端如果觉得这个brain不好，Miflier和模组端都是用标准的MSP协议引出，可以自行搭配客户端，比如 DeepSeek harness 安装 MSP 插件，或者使用 niq。另外，我们的 brain 其实是 niq Go 语言版改造成 TS 语言的精简实现。把我的原话保存到一个文档，并且加以你的解释，然后我会给视频 AI 做视频

---

## 二、一句话版本

**Buddy 把“会想的”和“会做的”拆开：Brain 负责模型、记忆、计划、对话；Hands 负责在 Minecraft 里登录、移动、挖矿、建造。两边只通过 MSP 协议说话，所以 Brain 可以换，Hands 也可以换。**

---

## 三、为什么要 Brain / Hands 分离

传统 Minecraft agent 往往把“模型循环”和“游戏客户端”绑死：

- 模型代码和模组/客户端代码混在一起，换模型要改客户端；
- 一个 agent 只能服务一个客户端，多角色要开多份；
- 想用 Mineflayer 这类无头客户端，就得重写一套工具；
- 想用模组里的方块、实体、UI，又只能回到模组端。

Buddy 的拆法：

| 层 | 负责 | 不负责 |
|---|---|---|
| **Brain** | LLM 循环、上下文、记忆、经验、技能、todo、多 agent 调度、控制台 | 不直接碰 Minecraft 世界 |
| **Hands** | 登录/身体、寻路、挖矿、建造、背包、权限、征询、任务执行 | 不决定“为什么做” |
| **MSP** | 两层之间的唯一协议：工具调用、任务、事件、状态 | 不绑定具体模型或具体客户端 |

这样：

- 同一套 Brain 可以接 Mineflayer，也可以接 NeoForge 模组；
- 同一个 Hands 可以接 Buddy Brain，也可以接别的 MSP 客户端；
- 多角色只是同一个 Brain runtime 里的多个 agent（不同 persona / memory / skills），不是复制四套客户端逻辑。

---

## 四、架构图

```mermaid
flowchart LR
  LLM["LLM Provider<br/>DeepSeek / Claude / 豆包 / 其他"] <--> Brain["Buddy Brain (TypeScript)<br/>reason · memory · skills · todo · team"]
  UI["Tauri 控制台<br/>HTTP + SSE"] <--> Brain
  Brain <-->|"MSP<br/>TCP 127.0.0.1:8766"| MF["Mineflayer Hands<br/>无头 / 原版服务器"]
  Brain <-->|"MSP"| MOD["NeoForge Mod Hands<br/>1.21.1 + 模组方块/实体/UI"]
  Brain --- Agents["同一 runtime 下的多个 agent<br/>大肥鱼 · 克劳德 · 豆包 · 哈基米"]
```

> 当前实现：`Buddy-Brain`（TS runtime）+ `Buddy-Mod`（NeoForge 1.21.1）已经可用。  
> Mineflayer 端是计划中的 hands 适配器；它和模组端一样说 MSP，所以 Brain 不需要改。

---

## 五、两条 Hands 路线

### 5.1 Mineflayer 路线：把角色直接拉进服务器

Mineflayer 是一个 Node.js 的 Minecraft 客户端库。用它可以：

- 让“大肥鱼”作为一个玩家登录你的服务器；
- 也可以让“大肥鱼、克劳德、豆包、哈基米”四个角色一起登录；
- 不需要开四个 Minecraft 客户端窗口，适合无头服务器、演示、视频。

每个角色 = 一个 Mineflayer bot（一个玩家）+ 一个 Brain agent（persona/memory/skills）。
它们可以在服务器里碰面、聊天、分工、合作——这就是“很好玩”的地方。

### 5.2 模组路线：补 Mineflayer 补不了的部分

Mineflayer 对模组支持很不好：

- 看不到模组方块、实体、GUI、物品组件；
- 不保证模组交互、客户端侧行为、精确朝向/状态；
- 复杂的建造、权限、征询、身体动画很难做。

所以 Buddy 有 **模组端**（NeoForge 1.21.1）：

- 身体、寻路、挖矿、建造、背包、权限、征询都在 Java 模组里；
- 模组端通过 MSP 暴露工具和事件；
- Brain 仍然在外部，不把模型塞进模组。

### 5.3 一个 Brain 连接两边

架构上，Brain 可以挂多个 Hands：

```text
                 ┌─ Mineflayer bot A（大肥鱼）
Brain runtime ───┼─ Mineflayer bot B（克劳德）
                 ├─ Mineflayer bot C（豆包）
                 └─ NeoForge 模组身体（哈基米 / 建筑队）
```

每个 hand 暴露一个 MSP endpoint；Brain 侧为每个 agent/身体建一个 body facade。
当前 runtime 默认连一个 MSP endpoint；多 endpoint 是部署扩展，不是协议改动。

---

## 六、如果觉得这个 Brain 不好：MSP 是标准出口

Brain 不是锁死的。**Mineflayer 端和模组端都把能力用 MSP 协议引出来**，所以可以自行搭配客户端：

- **DeepSeek harness + MSP 插件**：用 DeepSeek 的 harness 当 Brain，装一个 MSP 插件就能驱动 Hands；
- **niq**：Go 版 agent runtime，接 MSP 也能用；
- 任何能说 MSP 的客户端：工具调用、任务、事件、状态都是同一套。

这就是“Brain / Hands 分离”的真正价值：**协议在中间，两边都可以换。**

---

## 七、我们的 Brain 是什么

- 它**不是**从零写的一个大 `while (LLM → tool → LLM)`；
- 它是 **niq（Go 语言版）改造成 TypeScript 的精简实现**；
- 核心模型：
  - 每个 agent 一个事件循环；
  - 一轮只做一次 LLM 调用；
  - 工具调用登记后立即返回，**不阻塞**等工具；
  - 工具结果、迟到结果、新输入、定时器、abort 都是事件；
  - 任务在 Hands 侧继续跑，Brain 可以边等边说话、边推理；
  - memory / experience / skills / todo 由 runtime 自持，存在 `~/.buddy/agents/<id>/`。

TS 版保留了 niq 的运行模型，但把实现压到更适合本地 runtime、Tauri 控制台和多 agent 的规模。

---

## 八、多角色：大肥鱼、克劳德、豆包、哈基米

它们不是四套架构，而是**同一个 Brain runtime 下的四个 agent**：

- 每个有自己的 `persona.md`、`memory.json`、`experience.json`、`skills/`；
- 可以接不同模型/Provider（DeepSeek、Claude、豆包等）；
- 各自有 Hands：Mineflayer bot 或模组身体；
- 通过 team / work board / agent mail 协作；
- 可以有一个 leader（例如 Buddy），其他角色做设计、采矿、建造、战斗。

视频里可以拍：

- 四个角色同时进服，互相打招呼；
- 大肥鱼去挖矿、克劳德做建筑、豆包采集、哈基米跟随/战斗；
- leader 在控制台/游戏里分任务；
- 一个角色卡住，另一个去帮忙——这是“多 agent 协作”，不是四个单人脚本。

---

## 九、给视频 AI 的分镜建议

| 时间 | 画面 | 旁白/字幕 |
|---|---|---|
| 0–5s | 四个角色同时出现在服务器出生点 | “如果大肥鱼、克劳德、豆包、哈基米同时进你的服务器？” |
| 5–15s | 传统 agent 与客户端绑死的示意 | “大多数 Minecraft agent，模型和客户端是绑死的。” |
| 15–30s | Brain / Hands 分离图 | “Buddy 把会想的和会做的拆开。” |
| 30–45s | Mineflayer bot 登录、走路、挖方块 | “Mineflayer 路线：不用开客户端，角色直接进服。” |
| 45–60s | 模组端方块/实体/建造 | “模组端补上 Mineflayer 看不到的模组内容。” |
| 60–75s | MSP 协议线、替换 Brain 的示意 | “两边都说 MSP；Brain 可以换，Hands 也可以换。” |
| 75–90s | 多角色分工/协作 | “同一套 Brain，四个角色，各干各的，也能一起干。” |
| 90–100s | 架构图 + 项目名 | “Brain / Hands 分离，MSP 在中间。” |

字幕关键词：

- Brain / Hands 分离
- 一个 Brain，多个 Hands
- Mineflayer + NeoForge 模组端
- MSP：可替换的中间协议
- niq Go → TypeScript 精简实现
- 多角色：大肥鱼 / 克劳德 / 豆包 / 哈基米

---

## 十、事实边界（视频里建议这么说）

- **“第一个进行宣传的”**：建议表述为“我们第一个对外主推的架构点”，
  不要断言“行业首创”。这是宣传定位，不是对行业先后的证明。
- **Mineflayer 端**：当前是计划/适配路线；模组端和 TS Brain 是已实现部分。
- **一个 Brain 连两边**：架构支持多 Hands；当前 runtime 默认一个 MSP endpoint，
  多 endpoint 是部署扩展。
- **MSP 的 node ID 是 endpoint 级，不是每个 agent 一个 ID。** 模组端默认会在 `node_id`
  后加 8 位随机后缀（`auto_suffix`），避免两个客户端抢同一个 presence/HELLO；
  endpoint 内部的 companion UUID 仍负责区分大肥鱼、克劳德、豆包、哈基米。
- **MSP 是“我们的统一协议”**，不是行业标准；它的价值是“两边可替换”。
- **Mineflayer 对模组支持不好**：这是选模组端的原因，不是 Mineflayer 的 bug。
- **安全**：MSP 默认只绑 `127.0.0.1`，无鉴权；不要暴露公网，建议开 claim token。

---

## 十一、术语表

| 词 | 含义 |
|---|---|
| Brain | 模型循环、记忆、计划、对话、多 agent 调度 |
| Hands | Minecraft 里的身体/客户端：Mineflayer bot 或 NeoForge 模组 |
| MSP | Brain 与 Hands 之间的统一协议：工具、任务、事件、状态 |
| Body facade | Brain 侧代表一个 Hands 的 worker |
| Agent | 一个有 persona/memory/skills 的角色，例如大肥鱼 |
| Team board | 多 agent 的任务/claim/协作板 |
| niq | Go 版 agent runtime；Buddy Brain 是它的 TS 精简实现 |
