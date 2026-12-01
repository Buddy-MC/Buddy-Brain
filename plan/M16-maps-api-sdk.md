# M16 — MAPS API SDK 与模组作者接入（已废弃）

> ⛔ **状态：废弃（2026-12-01）**  
> 本文关于 `maps-api` SDK、注册、发现与宿主 bridge 的设计不再作为依据。  
> 以 [`M18-machine-menu-events.md`](M18-machine-menu-events.md) 为准。  
> 本文只保留为历史记录，不要据此实现。
>
> 设计日期：2026-12-01  
> 原状态：设计记录，未实现  
> 原目标：让模组作者用少量语义化注册代码提供 Part II；不要求所有模组依赖 SDK。  
> 原范围：`maps-api` 的接口、注册、发现与宿主 bridge；不包含具体模组实现。

## 1. 定位

```text
MAPS 规范
  └── MAPS API（Part II 运行时契约）

MAPS API SDK
  └── 这个契约的可选参考实现 / 注册库

MAPS Host
  └── Buddy 这类读取和调用 MAPS 的宿主
```

三条边界：

- **Part I 不需要 SDK**：写 `agent/` 文件即可。
- **Part II 可选依赖 SDK**：不依赖也能自己实现协议。
- **SDK 不包含 AI、不替代宿主、不定义传输层。**

## 2. 模组作者的三种接入方式

### A. 只做 Part I

```text
agent/modcard.json
agent/playbook/...
agent/knowledge/...
```

无 Java 依赖。  
适合大多数不需要 Agent 精确操作的模组。

### B. 做 Part II，使用 SDK

```java
MapsApi.register("flavor_immersed_daily", reg -> {
    reg.state("pot", PotState::snapshot);

    reg.action("pot.start", PotActions::start)
       .argsSchema("pot.start.schema.json")
       .permission("owner")
       .idempotent(false);

    reg.action("pot.stop", PotActions::stop);
});
```

作者只写：

- 状态是什么；
- 有哪些语义动作；
- 参数 schema；
- 成功/失败；
- 权限要求。

不写：

- MSP 帧；
- JSON-RPC；
- 客户端/服务端包；
- 宿主适配。

### C. 做 Part II，但不依赖 SDK

作者自己实现同样的语义和 schema，宿主通过自己的适配器发现。  
规范是公共面，SDK 只是便利层。

## 3. 最小接口

```text
MapsStateProvider
  snapshot(MapsContext) -> Map<String,Object>

MapsAction
  id()
  argsSchema()
  run(MapsContext, JsonObject args) -> MapsResult

MapsResult
  ok / failureCode / message / data

MapsProgress
  actionId / current / total / stage
```

辅助接口：

```text
MapsCapability   这个模组支持哪些 state/action
MapsPermission   谁能调用
MapsAudit        谁在什么时候调用了什么
```

### 动作命名

动作必须是**语义动作**，不是 GUI 坐标：

```text
pot.start
pot.stop
choppingboard.put
choppingboard.cut
meatmincer.cover
wok.stir
```

宿主负责把语义动作映射到服务端逻辑；SDK 不暴露“点某个像素”。

## 4. 注册描述

每个动作建议包含：

```text
id
title
argsSchema
side: server | client | both
permission
idempotent
timeoutTicks
preconditions
```

示例：

```json
{
  "id": "pot.start",
  "title": "开始烹饪",
  "side": "server",
  "permission": "owner",
  "idempotent": false,
  "timeoutTicks": 200,
  "argsSchema": {
    "type": "object",
    "properties": {},
    "additionalProperties": false
  }
}
```

## 5. 宿主发现

宿主：

```text
扫描 modcard
  → 看有没有 agent/api/manifest.json
  → 找 maps-api capability
  → 读取 state/action 注册表
  → 暴露给 Agent
```

没有 SDK / 没有 API：

```text
仍然读取 Part I
Agent 用 GUI、scan、state、Lua 玩
```

`agent/api/manifest.json` 可以声明：

```json
{
  "schema": 1,
  "mod": "flavor_immersed_daily",
  "api_version": "0.1",
  "states": ["pot", "choppingboard", "meatmincer"],
  "actions": ["pot.start", "pot.stop"],
  "transport": ["maps-api"]
}
```

## 6. 包结构

```text
maps-api-common
  ├── 接口
  ├── action/state schema
  ├── 校验
  └── 测试夹具

maps-api-neoforge
  └── NeoForge 注册/发现

maps-api-forge
  └── Forge 注册/发现

maps-api-test
  └── 一致性测试
```

宿主 bridge 可以放在：

```text
Buddy-Mod  → MSP tools
Buddy-Brain → Agent local tools
```

但 SDK 本身不依赖 Buddy。

## 7. 依赖策略

推荐：

```text
Part I      无依赖
Part II     compileOnly + 运行时可选 maps-api
```

如果 `maps-api` 缺失：

- 模组仍能加载；
- Part I 仍可读；
- Part II capability 不出现；
- 宿主回退到 GUI/玩家动作。

不要把 `maps-api` 做成硬前置。

## 8. 线程、权限与安全

- 动作默认在服务端线程执行；
- 客户端请求不能直接改服务端状态；
- 权限/同意由一个统一入口检查；
- 动作必须返回类型化失败，不静默；
- 破坏性动作要有审计；
- 超时/取消由宿主处理，SDK 只声明 `timeoutTicks`。

## 9. 示例：一台最小机器

```text
state:
  idle / working / done / blocked

actions:
  start
  stop

failures:
  no_input
  output_blocked
  no_heat
  missing_container
```

验收：

```text
host: maps_state("machine") → idle
host: maps_action("machine.start") → working
host: maps_state("machine") → done
host: maps_action("machine.start") → FAILED no_input
```

## 10. 实施顺序

### P0 — 设计与样例

- 冻结最小接口；
- 写一个 example provider；
- 不接 Buddy，先用测试夹具验证。

### P1 — common + NeoForge

- `maps-api-common` 注册表；
- `maps-api-neoforge` 发现；
- `agent/api/manifest.json` 读取；
- 一个真实方块接入。

### P2 — 宿主 bridge

- Buddy-Mod 把 capability 暴露成 MSP；
- Brain 暴露成 Agent 工具；
- 失败码/进度进入 runtime state。

### P3 — 多加载器与测试

- Forge 适配；
- 一致性测试；
- 版本兼容策略。

## 11. 验收

- 作者只写一个注册入口即可提供 state/action；
- 没有 `maps-api` 时 Part I 不受影响；
- 宿主能发现 capability；
- 动作返回合法成功/失败；
- 失败码可读；
- 线程/权限明确；
- 不要求作者实现 MSP；
- 不要求所有模组都做 Part II。

## 12. 非目标

- 不内置 AI；
- 不替代宿主；
- 不把 GUI 点击包装成 API；
- 不强制所有模组依赖；
- 不在本轮做 Part III / 规划 DSL。
