# Plan 索引

本目录存放已批准的计划、评审记录和阶段决策；架构图仍在 `../docs/` 与 `../docs/workers/`。

| 文件 | 内容 | 状态 |
|---|---|---|
| [`M0-M1.md`](M0-M1.md) | M0（MSP/doctor/FakeBuddy）+ M1（reason worker/body facade/CLI）实施计划 | 已批准 |
| [`M2.md`](M2.md) | inbox/library/watchdog/reconnect/recovery/usage/logging | 完成 |
| [`M3.md`](M3.md) | Tauri 2 + React 19 多 Bot 控制台、runtime HTTP/SSE | 骨架完成，打包/持久化待补 |
| [`M4.md`](M4.md) | 非必要任务队列（sleep 等）+ 经验/记忆分离 | 设计完成，待实现 |
| [`M5.md`](M5.md) | DaydreamWorker：空闲时按人设想事、产出可确认/可 auto 的 idea | 设计完成，待实现；完整版依赖 M4.1/M4.2，MVP 可先走主 reason |
| [`M6.md`](M6.md) | IdleAmbient：零 token 的空闲姿态（站着看/区域走动/跟随） | 设计完成；P1（站着看）在 Buddy-Mod 实现 |
| [`M7.md`](M7.md) | ProtectedAreas + ResourceGathering：保护区硬边界、采集不去拆房子/农田 | 设计完成，未实现 |
| [`M8.md`](M8.md) | 右侧输出面板：Markdown/通知/确认，多 Buddy active + 全局待办 | 设计完成，未实现 |
| [`M9.md`](M9.md) | AgentPackage：智能体导入/导出（人设/知识/记忆/经验/建议权限） | 设计完成，未实现；P1 可先手工包+CLI，P2 依赖 M4/M5 |
| [`M10-blueprints.md`](M10-blueprints.md) | Architect 私有蓝图库、BOM/材料预检、组合与自由设计 | 设计完成，部分工具已实现 |
| [`M11-micro-extensions.md`](M11-micro-extensions.md) | 微扩展：QQ/远程 Agent/provider 的统一 manifest、权限、隔离与总线事件 | 设计草案，未实现 |
| [`M12-star-map.md`](M12-star-map.md) | Worker 星图：中央总线、悬挂 worker、信封式消息动画 | 设计草案，未实现 |
| [`M13-settings.md`](M13-settings.md) | 设置页：主题、模型/上下文、Runtime 信息、API Key 状态 | 首版已实现 |
| [`M14-maps-parser.md`](M14-maps-parser.md) | MAPS 解析器：扫描、drop-in overlay、索引、MSP 查询 | 设计完成，P0 开工 |
| [`M15-maps-retrieval-budget.md`](M15-maps-retrieval-budget.md) | MAPS 检索：lookup、正文分页、结构化截断、搜索分词 | 2026-12-02 实施 |
| [`M16-maps-api-sdk.md`](M16-maps-api-sdk.md) | MAPS API SDK：可选 Part II 注册库、宿主发现、线程/权限边界 | ⛔ 已废弃，以 M18 为准 |
| [`M17-native-client-hand.md`](M17-native-client-hand.md) | Native Client Hand：独立带模组客户端、隐藏窗口、GUI/截图 | 设计记录，未实现 |
| [`M18-machine-menu-events.md`](M18-machine-menu-events.md) | 机器 Menu / 世界状态 / Lua-LLM 事件订阅两层设计 | 讨论稿，未实现 |
| [`M19-swim-execution-quality.md`](M19-swim-execution-quality.md) | 游泳执行质量：浅水/深水抖动、岸线出水、低顶板 | 已知问题，未修 |
| [`M20-maps-api-ab-test.md`](M20-maps-api-ab-test.md) | MAPS API A/B 实测：同世界、旧/新 Buddy、maps-api、测试机器、事件/Lua、Token | 计划，待实施 |
| [`M21-sidekick-mode.md`](M21-sidekick-mode.md) | 小跟班模式：跟随/捡取/递交/护卫、Daydream 互斥、验收测试 | 设计完成，待实现 |

工作日记：[`docs/journal/2026-11-27.md`](../docs/journal/2026-11-27.md)。

## 当前进度

- ✅ **M0**：pnpm workspace、vendored `packages/msp`、`FakeBuddy`、`buddy doctor`；真机 list/claim/state/say 已验收。
- ✅ **M1**：EventBus / RequestTracker / ReasonWorker / BodyFacade / DeepSeek / CLI chat；真实 DeepSeek 文本轮与状态读取已验收。
- ✅ **M2**：inbox、library self-extension、round watchdog、reconnect/re-claim、transcript+tracker 恢复、`reason.usage`。
  - 断线时未决 task → `request.failed` + UI `lost`；reason 重启后 pending → parked(restart)。
- ✅ **M3 骨架**：`apps/runtime`（HTTP+SSE、多 session、history、kill）与 `apps/desktop`（React 19 + Tauri 2、多 Bot 路由、像素 UI）。
  - 预览：[`docs/ui-preview.png`](../docs/ui-preview.png)。
- ✅ **日志/token 分析**：`~/.buddy/logs/usage.jsonl` + `events.jsonl`，`usage-report.ts` 汇总；见 [`docs/LOGS.md`](../docs/LOGS.md)。
- ✅ 测试：49 个通过（core 8、llm 4、msp 19、reason 6、body 2、mc 6、testing 1、runtime 1、cli 2），`pnpm -r typecheck` 全绿；Tauri shell `cargo check` 通过。
- ⏳ **M4**：非必要任务队列 + 经验/记忆分离，设计见 [`M4.md`](M4.md)。
- ⏳ **M5**：DaydreamWorker（空闲思考/人设提议/auto），设计见 [`M5.md`](M5.md)；完整版接 M4 的 backlog/经验。
- ⏳ **M6**：IdleAmbient（零 token 空闲姿态），设计见 [`M6.md`](M6.md)；P1 站着看在 Buddy-Mod。
- ⏳ **M7**：ProtectedAreas + ResourceGathering（保护区硬边界/采集不拆家），设计见 [`M7.md`](M7.md)，未实现。
- ⏳ **M8**：右侧输出面板（Markdown/通知/确认、多 Buddy active + 全局待办），设计见 [`M8.md`](M8.md)，未实现。
- ⏳ **M9**：AgentPackage（智能体导入/导出：人设/知识/记忆/经验/建议权限），设计见 [`M9.md`](M9.md)，未实现。
- ⏳ **M10**：Architect 蓝图库（私有优先 + 共享回退），设计见 [`M10-blueprints.md`](M10-blueprints.md)。
- ⏳ **M11**：微扩展（QQ / 远程 Agent / provider），设计见 [`M11-micro-extensions.md`](M11-micro-extensions.md)，未实现。
- ⏳ **M12**：Worker 星图（总线 + 节点 + 信封动画），设计见 [`M12-star-map.md`](M12-star-map.md)，未实现。
- 🚧 **M14**：MAPS 解析器（扫描 / drop-in overlay / 索引 / MSP 查询），设计见 [`M14-maps-parser.md`](M14-maps-parser.md)，P0 开工。
- 🚧 **M15**：MAPS 检索与正文预算（lookup / 分页 / 结构化截断 / 搜索分词），设计见 [`M15-maps-retrieval-budget.md`](M15-maps-retrieval-budget.md)，2026-12-02 实施。
- ⛔ **M16**：MAPS API SDK（可选 Part II 注册库 / 宿主发现 / 权限审计），设计见 [`M16-maps-api-sdk.md`](M16-maps-api-sdk.md)，**已废弃，以 M18 为准**。
- ⏳ **M17**：Native Client Hand（独立带模组客户端 / 隐藏窗口 / GUI / 截图），设计见 [`M17-native-client-hand.md`](M17-native-client-hand.md)，未实现。
- 💬 **M18**：机器 Menu / 世界状态 / 事件订阅（Menu View、World Observation、Events；Lua/LLM 投递优先级），讨论见 [`M18-machine-menu-events.md`](M18-machine-menu-events.md)，未实现。
- 🐞 **M19**：游泳执行质量（浅水/深水抖动、岸线出水、低顶板），记录见 [`M19-swim-execution-quality.md`](M19-swim-execution-quality.md)，已知问题，未修。
- 🧪 **M20**：MAPS API A/B 实测（同世界、旧/新 Buddy、maps-api、测试机器、事件/Lua、Token），计划见 [`M20-maps-api-ab-test.md`](M20-maps-api-ab-test.md)，待实施。
- 🧑‍🤝‍🧑 **M21**：小跟班模式（跟随/捡取/递交/护卫，Daydream 互斥），设计见 [`M21-sidekick-mode.md`](M21-sidekick-mode.md)，待实现。
- ⏳ **M2 尾巴**：context compaction、跨 session kill 的全部策略、独立 timer worker。
- ⏳ **M3 尾巴**：Tauri sidecar、history 重启恢复、设置页、身体/背包面板、打包签名。
- ⏳ **策略 worker**：ownerOnly/预算/危险动作/审计/consent。

## 评审规则

1. 图 + `docs/workers/signals.md` 是信号契约的 source of truth。
2. 代码里的信号名必须与图/矩阵一致；改信号时图和矩阵一起改。
3. 每个 worker 的图确认前，不写该 worker 的实现代码。
4. 实现完成后补“实际实现 vs 图”的差异，差异回到图里。
- [M22 — 白日梦游戏内卡片 / Y 键批准](M22-daydream-in-game-card.md)
