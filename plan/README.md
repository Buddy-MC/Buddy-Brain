# Plan 索引

本目录存放已批准的计划、评审记录和阶段决策；架构图仍在 `../docs/` 与 `../docs/workers/`。

| 文件 | 内容 | 状态 |
|---|---|---|
| [`M0-M1.md`](M0-M1.md) | M0（MSP/doctor/FakeBuddy）+ M1（reason worker/body facade/CLI）实施计划 | 已批准 |
| [`M2.md`](M2.md) | inbox/library/watchdog/reconnect/recovery/usage/logging | 完成 |
| [`M3.md`](M3.md) | Tauri 2 + React 19 多 Bot 控制台、runtime HTTP/SSE | 骨架完成，打包/持久化待补 |
| [`M4.md`](M4.md) | 非必要任务队列（sleep 等）+ 经验/记忆分离 | 设计完成，待实现 |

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
- ⏳ **M2 尾巴**：context compaction、跨 session kill 的全部策略、独立 timer worker。
- ⏳ **M3 尾巴**：Tauri sidecar、history 重启恢复、设置页、身体/背包面板、打包签名。
- ⏳ **策略 worker**：ownerOnly/预算/危险动作/审计/consent。

## 评审规则

1. 图 + `docs/workers/signals.md` 是信号契约的 source of truth。
2. 代码里的信号名必须与图/矩阵一致；改信号时图和矩阵一起改。
3. 每个 worker 的图确认前，不写该 worker 的实现代码。
4. 实现完成后补“实际实现 vs 图”的差异，差异回到图里。
