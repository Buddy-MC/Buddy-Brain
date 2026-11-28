# 15 秒精选版：Brain / Hands 分离

> 目标：一条 15 秒、信息密度高、以图和动效为主的宣传片。  
> 核心一句话：**Brain 会想，Hands 会做；MSP 在中间，两边都能换。**  
> 成片：[`video/brain-hands-15s.mp4`](video/brain-hands-15s.mp4)  
> 可编辑动画：[`video/brain-hands-15s.html`](video/brain-hands-15s.html)  
> 渲染脚本：[`video/render-video.mjs`](video/render-video.mjs)  
> 静态分镜图：[`architecture-15s-storyboard.svg`](architecture-15s-storyboard.svg)

## 15 秒旁白（可直接给视频 AI）

```text
0–5.6s   四个 AI 同时进服；Mineflayer 把玩家接进来，MSP 接到 Buddy Brain。
5–10.8s  Brain 会想，Hands 会做；Mineflayer 走原版，模组端补模组；中间是 MSP。
10–15s   Brain 能换，Hands 也能换——但 Hands 一次只开一个 link。
```

## 分镜（3 页 · 每页两个 panel）

> 不是 5 个快速单镜；每页左右各一个 panel，信息停留更久，再用滑入/交叉淡出切页。

| 时间 | 左 panel | 右 panel |
|---|---|---|
| 0–5.6s | 服务器 + 大肥鱼/克劳德/豆包/哈基米进服；Mineflayer | MSP 总线 → Buddy Brain；Brain 驱动 Hands |
| 5.0–10.8s | 手脑分离：Brain ← MSP → Mineflayer / NeoForge Mod | Brain 可换：niq event loop + TypeScript；DeepSeek harness + MSP 插件 |
| 10–15s | Mineflayer + Buddy Brain 演示 | 标题 `BRAIN / HANDS`；**Hands 一次只开一个 link** |

## 画面风格

- 背景：当前浅色主题 Brain（`#e9e2d0` 底、moss/copper 强调、网格和硬阴影）。
- 两种主色：Brain 绿、Hands 棕；MSP 用绿色线连接。
- 每页双 panel；页面切换用左右滑入 + 交叉淡出，不抢节奏。
- 不需要真实游戏录屏也能成立；有 Mineflayer/模组录屏可替换 demo panel。

## 可选 6 秒切条

> 四个 AI 进服。Brain 会想，Hands 会做。MSP 在中间，两边都能换。  
> 标题：Brain / Hands 分离。

## 事实备注

- Mineflayer 端是计划/适配路线；模组端和 TS Brain 已实现。
- 片尾可加一行小字：`Mineflayer adapter: planned`。
- “第一个宣传”不建议写成“行业首创”；用“我们主推的架构”即可。
