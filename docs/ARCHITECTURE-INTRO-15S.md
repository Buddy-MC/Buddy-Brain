# 15 秒精选版：Brain / Hands 分离

> 目标：一条 15 秒、信息密度高、以图和动效为主的宣传片。  
> 核心一句话：**Brain 会想，Hands 会做；MSP 在中间，两边都能换。**  
> 成片：[`video/brain-hands-15s.mp4`](video/brain-hands-15s.mp4)  
> 可编辑动画：[`video/brain-hands-15s.html`](video/brain-hands-15s.html)  
> 渲染脚本：[`video/render-video.mjs`](video/render-video.mjs)  
> 静态分镜图：[`architecture-15s-storyboard.svg`](architecture-15s-storyboard.svg)

## 15 秒旁白（可直接给视频 AI）

```text
0–3s   四个 AI 同时进服。
3–7s   Brain 会想，Hands 会做。
7–11s  Mineflayer 进原版，模组端补模组；中间是 MSP。
11–15s Brain 能换，Hands 也能换——但 Hands 一次只开一个 link。
```

## 分镜（4 镜）

| 时间 | 画面 | 字幕 |
|---|---|---|
| 0–3s | 四个角色同时出生：大肥鱼、克劳德、豆包、哈基米 | 四个 AI，一起进服？ |
| 3–7s | 动画：一个 Brain 节点分出四条线，左边 Mineflayer，右边 NeoForge 模组 | Brain 会想，Hands 会做 |
| 7–11s | 中间 MSP 脉冲；两侧芯片互换：DeepSeek harness / niq | MSP 在中间，Brain / Hands 都能换 |
| 11–15s | 四个角色分工：挖矿、建造、采集、跟随；叠标题 | Brain / Hands 分离 |

## 旁白（约 15 秒）

> 四个 AI 同时进服。  
> Brain 会想，Hands 会做。  
> Mineflayer 进原版，模组端补模组。  
> 中间是 MSP——Brain 能换，Hands 也能换。

## 动图/图怎么画

1. **Hook**：四个像素头像从四个角弹进画面，脚下是同一个服务器出生点。
2. **Split**：左侧一个发光的“Brain”圆环，右侧四个“Hands”方块；四条线同时亮起，其中两条标 `Mineflayer`，两条标 `Mod`。
3. **Swap**：中间一条 `MSP` 光带；左右各有一个芯片插槽，芯片滑出再插入 `DeepSeek harness` / `niq`。
4. **Payoff**：四个角色做不同动作；画面压暗，标题 `BRAIN / HANDS` 和副标题 `MSP between`。

## 画面风格

- 背景：深色，少量网格，像服务器/终端。
- 三种主色：Brain 青、Hands 橙、MSP 白/绿。
- 少文字、大图标；字幕一行，最多 12 字。
- 不需要真实游戏录屏也能成立；有 Mineflayer/模组录屏就插 1 秒实机。

## 可选 6 秒切条

> 四个 AI 进服。Brain 会想，Hands 会做。MSP 在中间，两边都能换。  
> 标题：Brain / Hands 分离。

## 事实备注

- Mineflayer 端是计划/适配路线；模组端和 TS Brain 已实现。
- 片尾可加一行小字：`Mineflayer adapter: planned`。
- “第一个宣传”不建议写成“行业首创”；用“我们主推的架构”即可。
