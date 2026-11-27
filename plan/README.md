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
- ✅ 测试全绿：msp 19 + FakeBuddy 1 + doctor 2（含 CLI 子进程入口）。
- ⏳ **真 Buddy 验收**：当前 8766 未监听；启动 `mc-demo/launch-buddy-final.bat` 后跑
  `node apps/cli/src/main.ts doctor --endpoint 127.0.0.1:8766`。
- ✅ **M1 图先行**：`docs/workers/reason.*`（主流程 + 时序）与 `docs/workers/iface.*`（主流程 + 时序）已出图。
- ⏳ **等 review `reason` / `iface` 图**；确认后写 reason worker + body facade + DeepSeek + CLI chat。
- ⏳ **真 Buddy 验收**：启动 `mc-demo/launch-buddy-final.bat` 后跑 doctor。

## 评审规则

1. 图 + `docs/workers/signals.md` 是信号契约的 source of truth。
2. 代码里的信号名必须与图/矩阵一致；改信号时图和矩阵一起改。
3. 每个 worker 的图确认前，不写该 worker 的实现代码。
4. 实现完成后补“实际实现 vs 图”的差异，差异回到图里。
