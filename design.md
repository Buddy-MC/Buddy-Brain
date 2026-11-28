# Buddy UI Design — 像素化 / Minecraft 风格

> 适用范围：`apps/desktop`（Tauri 2 + React 19）以及所有面向用户的 CLI/通知。
> 核心：**像素化、方块感、像 MC，但不复制 Minecraft 的素材。**

## 0. 一句话

**像在一个方块世界的控制台里操作：默认深色，也可以切到日光的羊皮纸主题；像素、硬边、分段条、物品栏；但所有图标、纹理、字体、Logo 都是原创或开放许可，不使用 Mojang 资产。**

## 1. 原则

1. **Pixel-first**：所有边框、图标、进度条、光标都按像素网格绘制；不用模糊阴影和大圆角。
2. **Blocky**：面板像方块/石板；按钮像石/木按钮；分区像物品栏。
3. **Readable first**：像素风不等于小字；正文至少 13px，数据用等宽字体。
4. **Data dense**：这是控制台，不是游戏画面；信息密度高，但用网格和留白分区。
5. **No Mojang assets**：不使用 Minecraft 纹理、字体、图标、Logo、音效；不把 UI 做成 MC 原版界面的复刻。
6. **Original icons**：16×16/32×32 原创像素图标；可以用 CSS 方块/符号，不抄物品贴图。
7. **Optional sound**：8-bit 点击/提示音默认关闭；开启后也只用自己的音效。

## 2. 色板

两套主题共用同一组语义 token：默认「深井」深色，以及可切换的「日光」浅色。
顶栏按钮在 `亮色 / 深色` 之间切换；选择写入 `localStorage["buddy.theme"]`，
首次启动跟随系统 `prefers-color-scheme`。

### 2.1 深色（默认）

| Token | Hex | 用途 |
|---|---|---|
| `--bg-deep` | `#0B1110` | 窗口/画布背景 |
| `--bg-panel` | `#0F1C17` | 面板/抽屉 |
| `--bg-card` | `#12211B` | 卡片/输入框 |
| `--bg-elevated` | `#162A23` | hover/选中 |
| `--bg-head` | `#0C1813` | 面板标题/输入区 |
| `--bg-sunken` | `#08110D` | 终端/日志/思考凹槽 |
| `--border` | `#2A4A3D` | 常规边框 |
| `--border-strong` | `#315A49` | 分区/焦点 |
| `--text` | `#DCEBE1` | 主文字 |
| `--text-muted` | `#8FB3A3` | 次要文字 |
| `--text-dim` | `#5F7A6D` | 禁用/占位 |
| `--text-error` | `#F0B6B4` | 错误文字 |
| `--moss` | `#5FD08A` | 主强调/在线/成功 |
| `--moss-dark` | `#3D8F68` | 主按钮 hover |
| `--copper` | `#D6A35C` | 任务/工具/进行中 |
| `--torch` | `#F2C14E` | 提醒/警告 |
| `--redstone` | `#D9534F` | 错误/危险/停止 |
| `--diamond` | `#5BC0DE` | 信息/链接 |
| `--lapis` | `#4A6FA5` | 次要标签 |
| `--bone` | `#E8E1D0` | 高亮文字/标题 |
| `--bubble-owner` | `#10241A` | 主人消息气泡 |

### 2.2 浅色（日光 / 羊皮纸）

| Token | Hex | 用途 |
|---|---|---|
| `--bg-deep` | `#E9E2D0` | 窗口/画布背景（暖羊皮纸） |
| `--bg-panel` | `#F6F1E3` | 面板/抽屉 |
| `--bg-card` | `#FCF8EC` | 卡片/输入框 |
| `--bg-elevated` | `#EDE4CE` | hover/选中 |
| `--bg-head` | `#EFE7D3` | 面板标题/输入区 |
| `--bg-sunken` | `#E0D6C0` | 终端/日志/思考凹槽 |
| `--border` | `#C6B99C` | 常规边框 |
| `--border-strong` | `#9A8A69` | 分区/焦点 |
| `--text` | `#26261D` | 主文字（墨色） |
| `--text-muted` | `#4C4938` | 次要文字 |
| `--text-dim` | `#615B47` | 禁用/占位 |
| `--text-error` | `#8F2B27` | 错误文字 |
| `--moss` | `#256640` | 主强调/在线/成功 |
| `--moss-dark` | `#1A4E30` | 主按钮 hover |
| `--copper` | `#874D12` | 任务/工具/进行中 |
| `--torch` | `#7A5600` | 提醒/警告 |
| `--redstone` | `#A1332F` | 错误/危险/停止 |
| `--diamond` | `#175B73` | 信息/链接 |
| `--lapis` | `#3C5B99` | 次要标签 |
| `--bone` | `#1E1E16` | 高亮文字/标题 |
| `--bubble-owner` | `#E4F0DE` | 主人消息气泡 |
| `--shadow-*` | `#B3A37F` | 浅色主题的硬阴影 |

规则：

- 深色是默认；浅色是「白天的控制台」，不是纯白极简 SaaS：画布是暖羊皮纸，字是墨色。
- 两套主题共用 token 名；组件里不要写死 hex，新增颜色先加 token。
- 浅色主题必须把强调色加深，保证在 `--bg-panel / --bg-card / --bg-sunken` 上对比度 ≥ 4.5:1。
- 绿色是主强调；琥珀是任务；红色只给错误/危险/停止。
- 状态不能只靠颜色：配图标/文字/纹理。
- 扫描线/网格用 `--scan-a`、`--scan-b`、`--grid-line`；浅色下透明度略高，避免纹理消失。

## 3. 字体

| 用途 | 建议 | 许可 |
|---|---|---|
| 标题/品牌 | 像素字体（如 Silkscreen、Press Start 2P） | SIL OFL / CC0，自托管 |
| 中文像素 | Fusion Pixel 12px 或同类开源中文像素字体 | 按其许可证自托管 |
| 正文 | `IBM Plex Mono` / `Cascadia Code` / `Noto Sans SC` | OFL |
| 数据/坐标/代码 | `Cascadia Code` / `JetBrains Mono` | OFL |

规则：

- 不用 Mojang 的 Minecraft 字体。
- 像素字体只用于标题/短标签；正文用等宽/无衬线，保证中文可读。
- 字号：正文 13–14px；小字 11–12px；标题 18–28px；行高 1.4–1.5。
- 数字（HP/坐标/token/耗时）用等宽；不要用像素字体显示长数字。

## 4. 网格与形状

- 基础网格 **4px**；间距用 4/8/12/16/24。
- 面板圆角 **0–2px**；不要 12px 大圆角。
- 边框 **2px** 实线；内部再用 1px 深色描边制造“石块”层次。
- 阴影用 **硬阴影**（深色 `4px 4px 0 #000` / 浅色 `4px 4px 0 #B3A37F`）或内阴影，不用高斯模糊。
- 分割线用 2px 虚线/点线，像地图/终端。
- 背景可用 8×8 或 16×16 的 CSS dither 图案；不要铺满高对比噪点。

## 5. 组件

### 按钮

- 形状：矩形，2px 边框，硬阴影；按下时整体偏移 1px，阴影消失。
- 变体：`primary`（moss）、`secondary`（panel+border）、`danger`（redstone）、`ghost`。
- 禁用：降低对比度，不响应 hover。
- 图标按钮：32×32，原创像素图标。

### 标签页

- 像物品栏的 tab：上缘凸起，选中 tab 与面板同色。
- 用于：Chat / Plans / Tools / Body / Tasks / Events / Settings。

### 主题切换

- 顶栏右侧一个普通按钮：像素太阳/月亮图标 + 2 字标签。
- 标签写「目标主题」：深色时显示 `亮色`，浅色时显示 `深色`；`aria-label` 写完整动作。
- 立即切换，不做渐变；选择持久化，首次启动跟随系统。
- 图标用 SVG 方块/圆弧 + `shape-rendering: crispEdges`，不引入 emoji 字体。
- 切换时同步 `<meta name="theme-color">`，WebView/浏览器边框跟着变。

### 分段条

- HP/饥饿/氧气：10 段方块；每段 8×8，段间 1px 空隙。
- 任务进度/XP：20 段或连续条，用 copper/moss。
- 不要用平滑渐变的圆角进度条。

### 物品栏

- 9×3 或 9×4 槽位；每格 40×40，2px 边框。
- 物品图标原创 16×16 像素；数量在右下角，等宽小字。
- hover 显示 tooltip（方块卡片，无大圆角）。
- 只读时降低饱和度；不要伪装成可拖拽。

### 对话

- 像聊天栏：主人行、同伴行、系统行用不同前缀色。
- 流式文本：等宽光标 `▌` 闪烁；不做平滑淡入。
- thinking 折叠：默认收起，展开后是暗色终端块。
- 工具调用：一张“物品 tooltip”卡片，显示工具名、耗时、状态、stderr 摘要；展开看完整回执。

### 任务/计划

- `todo` 清单：像素复选框 `[ ] [>] [x] [-]`；进行中用 copper。
- 任务卡：task_id、tool、state、elapsed；状态用文字+色块。
- 取消按钮：红色，二次确认。

### 事件/日志

- 终端风：等宽、暗底、逐行；时间戳用 dim。
- urgent 事件：红色左边条 + 图标，不用全屏闪烁。
- 原始 MSP 日志放 Debug 抽屉，默认关闭。

### 征询（consent）

- 只通知，不提供“同意”按钮（MSP 无代答）。
- 样式像游戏内对话框/羊皮纸：骨白文字、copper 边框；明确写“请在游戏内回答”。

### 设置

- 分区：Connection / Provider / Model / Safety / Storage / Logs。
- 输入框：2px 边框，focus 用 moss 外描边；不要圆角胶囊。
- API key：默认掩码；显示/隐藏按钮；永不写入日志。

## 6. 布局

```
┌──────────────────────────────────────────────────────────────┐
│ 顶栏：连接状态 · MSP endpoint · 模型 · token/$ · [停止]       │
├──────────┬───────────────────────────────┬───────────────────┤
│ 同伴名册  │ 对话 / 计划 / 工具             │ 身体 / 物品栏      │
│ 32×32头像 │ 聊天流 + 工具卡片 + 计划清单   │ HP/饥饿/坐标/附近  │
│ 状态/任务 │                               │ 背包网格           │
├──────────┴───────────────────────────────┴───────────────────┤
│ 底部抽屉：Tasks · Events · MSP log（可切换/折叠）              │
└──────────────────────────────────────────────────────────────┘
```

- 左栏 260–300px；右栏 300–340px；中间自适应。
- 窗口最小 1100×720；Tauri 默认 1440×900。
- 底栏可折叠；Debug 只给开发者模式。
- 窄屏（<1000px）：右栏变抽屉，左栏可折叠。

## 7. 动效与声音

- 动效用 `steps()` 或 80–120ms 的短切换；不要 300ms 平滑缓动。
- 光标闪烁 1s；任务进度按真实事件更新，不假装平滑。
- 加载：方块跳动/像素点，不用旋转 spinner。
- 声音：默认关闭；开启后只有点击/警告/完成三种，原创 8-bit。
- 尊重 `prefers-reduced-motion`：关闭闪烁/跳动，只保留状态文字。

## 8. 可访问性

- 正文对比度 ≥ 4.5:1；muted 文字只用于次要信息。
- 焦点环：2px moss + 1px 黑，不能只靠颜色。
- 所有图标按钮有 `aria-label`；任务状态有文字。
- 键盘可达：Tab/Shift+Tab、Enter/Space、Esc 关闭抽屉。
- 中英文切换；像素字体需要覆盖中文，否则回退到系统字体。
- 不只靠颜色区分状态；色盲友好。

## 9. CSS tokens（示例）

```css
:root {
  color-scheme: dark;
  --bg-deep: #0b1110;
  --bg-panel: #0f1c17;
  --bg-card: #12211b;
  --bg-elevated: #162a23;
  --bg-head: #0c1813;
  --bg-sunken: #08110d;
  --border: #2a4a3d;
  --border-strong: #315a49;
  --text: #dcebe1;
  --text-muted: #8fb3a3;
  --text-dim: #5f7a6d;
  --text-error: #f0b6b4;
  --moss: #5fd08a;
  --moss-dark: #3d8f68;
  --copper: #d6a35c;
  --torch: #f2c14e;
  --redstone: #d9534f;
  --diamond: #5bc0de;
  --lapis: #4a6fa5;
  --bone: #e8e1d0;
  --bubble-owner: #10241a;
  --ring-ink: #000;
  --font-pixel: "Silkscreen", "Fusion Pixel 12px", monospace;
  --font-body: "IBM Plex Mono", "Noto Sans SC", monospace;
  --shadow-hard: 4px 4px 0 #000;
  --shadow-soft: 2px 2px 0 #000;
  --radius: 2px;
}

/* Light: same token names, warm paper, deepened accents. */
:root[data-theme="light"] {
  color-scheme: light;
  --bg-deep: #e9e2d0;
  --bg-panel: #f6f1e3;
  --bg-card: #fcf8ec;
  --bg-elevated: #ede4ce;
  --bg-head: #efe7d3;
  --bg-sunken: #e0d6c0;
  --border: #c6b99c;
  --border-strong: #9a8a69;
  --text: #26261d;
  --text-muted: #4c4938;
  --text-dim: #615b47;
  --text-error: #8f2b27;
  --moss: #256640;
  --moss-dark: #1a4e30;
  --copper: #874d12;
  --torch: #7a5600;
  --redstone: #a1332f;
  --diamond: #175b73;
  --lapis: #3c5b99;
  --bone: #1e1e16;
  --bubble-owner: #e4f0de;
  --ring-ink: rgba(38, 38, 29, 0.35);
  --shadow-hard: 4px 4px 0 #b3a37f;
  --shadow-soft: 2px 2px 0 #b3a37f;
}

.panel {
  background: var(--bg-panel);
  border: 2px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-hard);
}

.btn {
  border: 2px solid var(--border-strong);
  background: var(--bg-card);
  box-shadow: var(--shadow-soft);
  padding: 6px 10px;
  font-family: var(--font-body);
}
.btn:active { transform: translate(1px, 1px); box-shadow: none; }
.btn-primary { border-color: var(--moss); color: var(--moss); }

.pixel-bar {
  display: grid;
  grid-template-columns: repeat(10, 1fr);
  gap: 1px;
  height: 10px;
}
.pixel-bar > i { background: var(--redstone); }
.pixel-bar > i.on { background: var(--moss); }
```

## 10. 素材与许可

- 不使用 Minecraft/Mojang 的纹理、字体、图标、Logo、音效。
- 所有图标原创，或使用 MIT/CC0/OFL 的像素素材，并在 `ATTRIBUTION.md` 记录。
- 不使用 “Minecraft” 作为产品名/Logo；可以说“Minecraft 同伴控制台”作为描述。
- 字体自托管，不走第三方 CDN；打包时带许可证。
- 游戏内截图/地图如出现，需确认服务器/玩家授权；UI 本身不需要游戏素材。

## 11. 反模式

- 大圆角、毛玻璃、霓虹渐变、发光阴影。
- 用 Mojang 原版物品图标冒充自己的图标。
- 满屏 8-bit 字体导致中文不可读。
- 把像素风做成“复古游戏启动器”，信息密度过低。
- 用动画掩盖真实任务进度。

## 12. 预览

当前实现（真实 New World3 + DeepSeek V4.1-Flash）：

![Buddy UI preview](docs/ui-preview.png)

浅色「日光」主题（demo runtime；顶栏切换后立即生效并持久化）：

![Buddy UI light preview](docs/ui-preview-light.png)

- 主题切换：顶栏右侧 `深色 / 亮色` 按钮；首次启动跟随系统，之后记住选择。
- 更多截图：[`docs/gallery/index.html`](docs/gallery/index.html)
- 代码：`apps/desktop`（React 19 + Tauri 2）、`apps/runtime`（HTTP + SSE）。
- 图标：`apps/desktop/src-tauri/icons/`，原创像素图，无 Mojang 资产。

## 13. 多 Bot 切换与聊天页路由

- 左栏是 **session 名册**：每只 Buddy 一个 session（`sessionId = bodyId:companionId`），显示名字、状态、当前任务、未读。
- 点谁切谁：切换只改「active session」，**不重建连接、不丢流**；后台 session 继续收 `thinking/response/task`，标记未读。
- 每只 Buddy 的 `reason` worker 有唯一 `source`；`reason.*` 的 payload 额外带 `session_id` 和 `companion_id`。
  - `source` 是权威身份（reason worker id）；
  - `session_id` 是 UI 路由键；
  - `companion_id` 用于和游戏名/UUID 对账。
- UI 状态用 `Map<sessionId, ChatState>`，每个 session 独立维护：
  - `thinking` 缓冲、`streaming` 文本、`messages`、`unread`、`status`、`bodyState`、`tasks`。
- 事件路由：
  - `reason.thinking_delta` / `reason.text_delta` → 追加到该 session 的缓冲；
  - `reason.response` → finalize 该 session 的 assistant 消息；
  - `reason.end` → 该 session 回到 idle；
  - `ui.task` / `ui.state` → 该 session 的任务/身体面板（`ui.task` payload 同样带 `session_id` / `companion_id`）；
  - 不能用一个全局 `printed` 标志（CLI 单 Bot 才这么写）。
- 多 Bot 时不要为每个 session 开一条独立 SSE；一条流带 ID，UI 自己路由。若 session 很多，再考虑服务端按 active session 过滤。
- 切换时保留滚动位置/草稿/未读；不把其他 session 的流式文本混进当前聊天页。

图：[`docs/workers/multi-bot-ui.mmd`](docs/workers/multi-bot-ui.mmd) / `.svg` / `.png`。

## 13. 与架构的对应

- 顶栏/左侧/右侧/底部对应 `iface` worker 的 UI 事件：`reason.*`、`ui.task`、`ui.state`、`ui.plan`、`ui.memory`、`ui.consent`。
- UI 只连 runtime 的 HTTP/SSE，不直连 MSP。
- Debug 抽屉展示 `signals.md` 里的事件流，方便逐条核对。
- 所有“用户在 UI 里创建”的动作（Add Body / Summon / Session / Worker）走 `worker-control-plane` 的 API，不在前端直接建 worker。
