# M11 — 微扩展（Micro Extensions）

> 2026-11-30 · 设计草案，未实现  
> 原则：核心不认识 QQ、Discord 或具体 Agent；它们都是挂在总线上的适配器。  
> 外部内容默认不可信；扩展只拿到被授予的能力。

## Context

QQ、其他 Agent、语音、记忆后端、星图观察器都不该写进 reason/body 核心。现在已有的基础是：

- **EventBus**：所有跨 worker 通信的总线；
- **Collaboration**：Agent 名册、邮件、WorkBoard；
- **MSP capability**：Hands 用来广告自己会什么；
- **MCP/HTTP**：外部工具和 Brain 的接口。

缺的是一层统一的 **微扩展契约**：manifest、能力声明、权限、隔离、生命周期和 UI。一个扩展应当小而窄：一个渠道、一个 peer 协议、一个 provider，而不是一个万能插件。

## 扩展类型

| 类型 | 例子 | 运行位置 |
|---|---|---|
| Channel | QQ、Discord、Telegram、微信桥 | Brain 侧，默认独立进程 |
| Peer | 其他 Agent、A2A、MCP、远程 Buddy | Brain 侧，默认独立进程 |
| Hand | 新游戏、Mineflayer、语音/皮肤 | Hands 侧，经 MSP 广告 capability |
| Provider | LLM、TTS、STT、记忆后端 | Brain 侧 |
| Observer | 星图、日志、录屏、指标 | 只读总线 |

## Scope

### P0 — 契约与宿主

- `extension.json` manifest：
  - `id`、`version`、`kind`、`entry`；
  - `provides` / `requires` capability；
  - `permissions`；
  - `configSchema`；
  - `events.subscribe` / `events.publish`；
  - `brain_api` 兼容范围。
- `ExtensionHost`：
  - 安装、配置、启用、禁用、重载；
  - 状态目录 `~/.buddy/extensions/<id>/`；
  - 默认独立进程，崩溃隔离、重启退避；
  - 健康状态、最后错误、消息计数。
- 能力权限：`channel.send`、`agent.message`、`work.read/write`、`memory.read/write`、`body.tool`、`llm.complete`、`schedule`。
- 默认全部关闭，逐项授权；危险能力需要主人确认。

### 事件契约

```text
channel.inbound / channel.outbound
peer.inbound    / peer.outbound
extension.health
extension.error
```

`channel.inbound` 至少带：

```text
channel, thread, sender, sender_trust,
text, attachments, reply_to, at
```

`text` 永远是数据。只有 `sender_trust = owner` 才可当作主人指令；群友/外部 Agent 的消息不能授权身体动作。

### P0 的两个例子

1. **channel.qq**
   - 私聊/群聊 → thread；
   - QQ 号 → sender；
   - 主人绑定用一次性验证码；
   - 群聊默认只响应 @ 或唤醒词；
   - 只发 `channel.*`，不进 body、不读完整记忆；
   - 出站限速、长度截断、敏感内容过滤。

2. **peer.mcp**
   - 远程 Agent 在 Collaboration 里是一张 remote card；
   - 能力、在线状态、信任等级可见；
   - 消息默认 ambient，不自动获得 body 工具；
   - hop 上限、去重、防自动回复循环。

### P1 — 权限与 UI

- 控制台 `EXTENSIONS` 区；
- 权限清单、配置表单、健康/日志；
- 启用/禁用/重载；
- 星图里用六边形节点区分扩展；
- 审计：谁在什么时候让扩展做了什么。

### P2 — 生态

- 扩展目录、版本兼容、签名/来源；
- 第三方 provider；
- 扩展之间通过 capability 组合，不直接互相引用。

## 非目标

- 不做万能插件，不把具体渠道写进核心；
- 不允许扩展直连 `ReasonWorker` / `BodyFacade`；
- 不默认授予文件系统、shell、任意网络；
- 不需要 marketplace 才能先跑两个内置扩展。

## 验收

- 加 QQ 和 MCP peer 不需要改 reason/body 核心；
- 禁用/杀掉一个扩展，Brain 和 Agent 继续工作；
- 外部群消息不能触发身体动作；
- 扩展只收到被授权的事件和字段；
- 重启 Brain 后扩展状态/配置可恢复；
- 星图能看到扩展节点和进出消息。

## 待定

- QQ 桥是每账号全局一个，还是每世界/每 Agent 一个？
- 远程 Agent 能否看 WorkBoard？看多少？
- 扩展的 memory scope 如何发 token？
- 扩展节点是否允许出现在 Agent 名册里，还是只作为 service？
- 是否允许 in-process 扩展？建议只有内置、签名的可以。
