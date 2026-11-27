# timer（M2：reason 内部 watchdog）

> 图：[`timer.mmd`](timer.mmd) · [`timer.svg`](timer.svg) · [`timer.png`](timer.png)  
> 信号矩阵：[`signals.md`](signals.md)

## M2 现状

M2 先在 **reason worker 内部**实现 round watchdog，不单独起 timer worker：

- 一次 `reason()` dispatch 了 bus 工具后，如果 `toolTimeoutMs > 0`，arm 一个计时器；
- 所有 pending 工具 resolved / abort / 新一轮 / stop → clear；
- 计时器触发 → 往 transcript 追加 `[system] tool call timeout`，`needReason=true`，唤醒下一轮；
- 不取消 body 任务；如果真实结果晚到，按 late result 处理。

默认 `toolTimeoutMs = 10 分钟`（`BuddySession` 设置；`ReasonWorker` 默认 0 关闭）。

## 为什么先不做独立 timer worker

- M2 只需要“别永久等”；reason 内部 watchdog 足够。
- 独立 timer worker 的价值是 **remind / interval / 跨重启定时器**，属于自主目标（M2.5/M3）。
- 将来抽 timer worker 时，reason 只保留 `timer.timeout` / `worker.input` 的事件契约，watchdog 实现移走。

## 图

- `timer.mmd`：reason dispatch → arm → fire/clear。

## 测试

- tool 不回 → watchdog 触发 → 下一轮 LLM 调用；
- 工具正常 resolved → timer 被 clear，不产生额外轮次；
- abort/stop → timer clear。

## Invariants

1. watchdog 不取消 body task，只唤醒 reason。
2. pending 全部 resolved 后必须 clear。
3. 新一轮开始时 clear（旧 timeout 不跨轮）。
4. 超时是一条 system 事件，不是工具失败。
