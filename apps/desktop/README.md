# @buddy/desktop

Tauri 2 + React 19 的多 Bot 控制台。UI 只和同机 runtime 的 HTTP/SSE 通信。

## 开发

先起 runtime（二选一）：

```bash
pnpm --filter @buddy/runtime dev:demo   # FakeBuddy + DemoProvider
# 或
DEEPSEEK_API_KEY=... pnpm --filter @buddy/runtime start
```

再起 UI：

```bash
pnpm --filter @buddy/desktop dev        # 浏览器 http://localhost:1420
# 或 Tauri 窗口（需要 Rust + WebView2）
pnpm --filter @buddy/desktop tauri dev
```

默认 API base 是 `http://127.0.0.1:8790`；可用 `VITE_API_BASE` 覆盖。

## 结构

- `src/App.tsx`：连接 runtime、SSE、session 操作。
- `src/state.ts`：`Map<sessionId, ChatState>`；一条 SSE 流按 `session_id`
  路由 thinking / response / task；切换 active session 不重建连接。
- `src/components/`：名册、聊天、身体侧栏、任务/事件抽屉。
- `src-tauri/`：Tauri 2 shell；`bundle.active=false`，开发/本地运行不需要安装包。
  Windows GNU 工具链下 lib 只建 `rlib`（不建 `cdylib`），否则链接 DLL 会报
  `export ordinal too large`；MSVC 工具链不受影响。
- `src/styles.css`：按 `design.md` 的像素/MC 风格实现；无 Mojang 素材。

## 当前能力

- 名册列出在线 Buddy；点「连接」claim 并创建 session。
- 多 session 并行：每只 Buddy 独立聊天页、thinking、任务、token、未读。
- 刷新 UI 会从 runtime `/history` 恢复聊天记录。
- 身体状态读取、计划、记忆索引、任务/事件抽屉。
- 全部停止：`POST /api/kill`。

## 下一步

- Tauri sidecar / 一键启动 runtime。
- runtime 重启后的 history 持久化（从 transcript 重建）。
- 设置页（endpoint / provider / model / safety）、背包与坐标面板。
- 打包图标与签名（当前 `icons/` 是原创像素图，见 `src-tauri/icons/README.md`）。
