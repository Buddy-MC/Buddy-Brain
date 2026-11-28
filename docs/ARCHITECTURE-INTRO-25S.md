# 25 秒配音版：Brain / Hands 分离

> 成片：[`video/brain-hands-25s.mp4`](video/brain-hands-25s.mp4)  
> 可编辑动画：[`video/brain-hands-25s.html`](video/brain-hands-25s.html)  
> 配音：[`video/voice-25s.mp3`](video/voice-25s.mp3) · 文本：[`video/voice-25s.txt`](video/voice-25s.txt)  
> 渲染脚本：[`video/render-video.mjs`](video/render-video.mjs)

## 结构（3 页，每页两个 panel）

| 时间 | 左 panel | 右 panel |
|---|---|---|
| 0–9.3s | 服务器 + 大肥鱼/克劳德/豆包/哈基米进服；Mineflayer | MSP 总线 → Buddy Brain |
| 8.3–18s | 手脑分离：Brain ↔ Mineflayer / NeoForge Mod | Brain 可换：niq + TypeScript；DeepSeek + MSP |
| 16.7–25s | Mineflayer + Buddy Brain 演示 | 标题 + “Hands 一次只开一个 link” |

## 配音文本

```text
Mineflayer 把玩家送进服务器。
一条 MSP 总线，接到 Buddy Brain。
Brain 会想，Hands 会做。
Mineflayer 走原版，模组端补模组。
Brain 基于 niq 的事件驱动，用 TypeScript 精简实现。
换成 niq 原版，或带 MSP 插件的 DeepSeek，也能用。
这就是 Brain / Hands 分离。
记住：Hands 一次只开一个 link。
```

## 配音参数

- 引擎：Edge TTS
- 音色：`zh-CN-YunxiNeural`
- 语速：`+15%`
- 实测：24.48s；视频 25s，尾部留白
- 命令：

```bash
edge-tts --voice zh-CN-YunxiNeural --rate=+15% \
  --text "$(cat docs/video/voice-25s.txt)" \
  --write-media docs/video/voice-25s.mp3
```

## 备注

- 画面不是实机录屏，是浅色 Brain 主题的 HTML 动画；Mineflayer 端为方案演示。
- 片尾明确提醒：**Hands 一次只开一个 link**。
