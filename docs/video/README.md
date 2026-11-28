# Brain / Hands 动画

浅色主题 Brain 风格的动画分镜，素材全部是本地 HTML/CSS/JS，无外部素材。

| 文件 | 内容 |
|---|---|
| `brain-hands-25s.mp4` | **25 秒配音版**，1920×1080，30fps，H.264 + AAC |
| `brain-hands-25s.html` | 25 秒双 panel 可编辑动画；`?t=秒&capture=1` 可定格 |
| `voice-25s.mp3` / `voice-25s.txt` | 中文配音与文本（Edge TTS，Yunxi，+15%） |
| `brain-hands-15s.mp4` | 15 秒无配音版，1920×1080，30fps |
| `brain-hands-15s.html` | 15 秒双 panel 可编辑动画 |
| `brain-hands-15s-single.html` | 旧的 5 单镜版本（备用） |
| `brain-hands-light.html` | 42 秒长版动画源（可再渲染） |
| `render-video.mjs` | Edge headless + CDP 抓帧 + ffmpeg 编码 |

25 秒结构（3 页，每页两个 panel）：

```text
0–9.3s   左：四个 AI 进服 / Mineflayer；右：MSP → Buddy Brain
8.3–18s  左：手脑分离 / 模组端；右：Brain 可换（niq / DeepSeek + MSP）
16.7–25s 左：Mineflayer + Brain 演示；右：标题 + “Hands 一次只开一个 link”
```

重新渲染：

```bash
cd docs/video
FPS=30 DURATION=15 \
HTML="$PWD/brain-hands-15s.html" \
OUT="$PWD/brain-hands-15s.mp4" \
FRAMES="$PWD/frames15" \
node render-video.mjs
```

需要 Edge 与 `ffmpeg` 在 PATH 中。
