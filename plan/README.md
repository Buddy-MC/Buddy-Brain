# Plan 索引

本目录存放已批准的计划、评审记录和阶段决策；架构图仍在 `../docs/` 与 `../docs/workers/`。

| 文件 | 内容 | 状态 |
|---|---|---|
| [`M0-M1.md`](M0-M1.md) | M0（MSP/doctor/FakeBuddy）+ M1（reason worker/body facade/CLI）实施计划 | 已批准 |

## 当前进度

- ✅ `docs/workers/body.*`、`session-registry.*`、`worker-control-plane.*`（主流程 + 时序）已出图。
- ✅ `docs/workers/signals.md` 全局信号矩阵已建。
- ✅ **M0 代码已完成**：
  - pnpm workspace + `tsconfig.base.json` + 根脚本；
  - `packages/msp`（vendor msp-ts，MIT，`README.vendor.md`，本地 peerId / discovery 补丁）；
  - `packages/testing` 的 `FakeBuddy`（15 个控制工具、`buddy.*` 信号、claim、FIFO task 状态机、手动 complete/fail）；
  - `apps/cli` 的 `buddy doctor`（连接/claim/guide/state/tools/say、`--json`）。
- ✅ **M1 代码已完成**：
  - `packages/core`：EventBus（定向/广播/ACL/undelivered）+ RequestTracker + Worker/Supervisor + JSONL store；
  - `packages/llm`：FakeProvider + OpenAI-compatible/DeepSeek 流式适配器；
  - `packages/reason`：`watch` / `tryReason` / 一次 `reason()` / input modes / park / late result / abort / snapshot；
  - `packages/body`：MspLink + BodyFacade（claim、task 表、progress、cancel、owner 校验）；
  - `packages/mc`：BuddySession + SessionRegistry；
  - `apps/cli`：`buddy doctor` + `buddy chat`（DeepSeek + 同机 MSP）。
  - `reason.*` 广播 payload 已带 `session_id` / `companion_id`；`source` 仍是 reason worker id。
- ✅ 测试：37 个通过（core 8、llm 3、msp 19、reason 2、body 1、mc 1、testing 1、cli 2），`pnpm -r typecheck` 全绿。
- ⏳ **真 Buddy 验收**：当前 8766 未监听；启动 `mc-demo/launch-buddy-final.bat` 后跑
  `node apps/cli/src/main.ts doctor --endpoint 127.0.0.1:8766`。
- ⏳ **真实 `buddy chat`**：需要 `DEEPSEEK_API_KEY` 和在线 Buddy；启动客户端后跑
  `node apps/cli/src/main.ts chat --companion <name>`。
- ⏳ **M2**：inbox/library/timer、Tauri UI（多 Bot 聊天页切换）、动态 Session 创建/模板、reconnect/snapshot 完整化。

## 评审规则

1. 图 + `docs/workers/signals.md` 是信号契约的 source of truth。
2. 代码里的信号名必须与图/矩阵一致；改信号时图和矩阵一起改。
3. 每个 worker 的图确认前，不写该 worker 的实现代码。
4. 实现完成后补“实际实现 vs 图”的差异，差异回到图里。
