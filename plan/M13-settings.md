# M13 — 设置页（Settings）

> 2026-11-30 · 设计 + 首版实现  
> 目标：把散落在 CLI / config.json / localStorage 里的偏好收进一个可发现的设置页。  
> 原则：按作用域分组；标清“立即 / 新 session / 重启 Brain”；密钥不回到前端。

## 页面结构

顶部齿轮打开全屏 overlay，左侧导航：

```text
SETTINGS
├─ General        主题、减少动画
├─ Model          Provider、模型、上下文
├─ Runtime        MSP、端口、路径、配置
└─ About          版本、仓库、许可
```

后续再加 Voice / Buddies / Worlds / Memory / Team / Extensions。

## General

- 主题：亮色 / 深色（与顶栏切换共用同一状态）
- 减少动画：关闭扫描线、脉冲、过渡动画
- 存储：`localStorage`，立即生效

## Model

- Provider 类型、Base URL、API Key 状态（只显示“已配置/未配置”）
- 模型名（可改，新 session 生效）
- 上下文压缩阈值 `compactAtTokens`（新 session 生效）
- 保留最近消息数 `keepRecentMessages`（新 session 生效）
- 工具结果截断 `maxToolResultChars`（新 session 生效）
- 长任务中途规划 `planAheadMs`（新 session 生效）

保存写入 `~/.buddy/config.json` 的 `provider` / `runtime` 段，不覆盖未知字段。

## Runtime

只读展示：

- MSP endpoint
- HTTP/SSE 端口
- body id
- store root
- nodes dir
- 配置文件路径
- API Key 是否配置
- 当前模型 / provider 状态

修改 endpoint / 端口 / 路径 / Base URL / API Key 需要重启 Brain；首版只读，避免“改了但没生效”的误解。

## About

- Brain / UI 版本与 commit（后续）
- 仓库链接
- 许可

## 作用域与生效方式

| 作用域 | 例子 | 生效 |
|---|---|---|
| UI 本地 | 主题、减少动画 | 立即 |
| Runtime 配置 | 模型、上下文 | 新 session |
| 进程级 | endpoint、端口、路径 | 重启 Brain |
| 密钥 | API Key | 不返回明文 |

设置页只改配置，不执行生命周期操作。进入/退出世界、删除 Buddy、清空记忆仍走各自入口。

## 首版验收

- 齿轮能打开/关闭设置页，Esc 可关；
- General 的主题和减少动画立即生效并持久化；
- Model 能读取当前值、保存合法数字/模型名，非法值被拒绝；
- 保存后配置文件更新，未知字段保留；
- Runtime 页能读到 endpoint/路径/配置状态；
- runtime 离线时设置页仍能打开，General 可用，Model/Runtime 显示离线提示；
- 不把 API Key 明文送回 UI。
