# M14 — MAPS 解析器

> 2026-11-30 · 计划  
> 目标：让 Buddy 读取已加载模组的 MAPS 数据，按需提供给 Agent；不要求模组改源码。
> 范围：Buddy-Mod 扫描/解析 + MSP 查询 + Brain 消费；不做动作 API。

## 1. 定位

MAPS 是**可读知识**，不是运行时 SDK。  
解析器只做：

```text
jar / data pack / config
  → 读取
  → 校验
  → 合并 overlay
  → 建索引
  → 按需查询
```

不做：

- 执行 Lua/Java；
- 改模组状态；
- 自动把全部知识塞进上下文；
- 要求所有模组实现 MAPS-2/3。

## 2. 两种 overlay，优先简洁

### 2.1 Drop-in（默认）

玩家/整合包把与模组 jar 内 `agent/` 相同的结构放进 overlay 目录，**不改格式、不写操作**：

```text
data/<pack_namespace>/agent/<modid>/
├── modcard.json
└── playbook/
    ├── manifest.json
    ├── sections/
    ├── procedures/
    └── ...
```

用户本地：

```text
config/buddy/maps/<modid>/
├── modcard.json
└── playbook/...
```

规则：

- 同路径文件：高优先级层**整文件替换**；
- `manifest.json`：按 `id` 合并 entries，高优先级层的新条目加入，同 id 覆盖；
- `registry.json` / `facts.json` / `occurrence.json`：数组按 `id`/`subject` 合并；
- 高优先级层出现新文件但 manifest 未列：解析器 SHOULD 自动发现并加入索引；
- 缺失文件不报错，按 canonical 回退。

### 2.2 Patch（可选）

复杂修改才用：

```text
data/<pack_namespace>/agent/overrides/<modid>/
```

支持 `add` / `replace` / `merge` / `disable`，按 id 操作。  
详细格式见 MAPS `spec/overlay.md`。

简单优先：**能放同格式文件，就不要写 patch。**

## 3. 优先级

默认可配置，初始顺序：

```text
1. jar canonical              最低
2. modpack data pack
3. world/server data pack
4. user config overlay
5. Agent package overlay      最高
```

同层多文件按加载顺序，后者覆盖前者。  
每条有效节点保留 `sources[]` 与 `confidence`，Agent 能看到来源。

> 服务器世界事实可以由宿主设成高于用户本地；默认先按上面的顺序。

## 4. 解析流水线

```text
Discovery
  → Card
  → Manifest
  → Nodes (sections/procedures/...)
  → Registry / Methods
  → Overlay merge
  → CatalogSnapshot
  → MSP query
  → Brain tool
```

### 4.1 Discovery

- 用加载器 API 枚举已加载 mod；
- 每个 mod 先找 `agent/modcard.json`；
- 回退 `assets/<modid>/agent/modcard.json`；
- 不猜 `mods/` 目录；
- 不执行 mod 代码。

### 4.2 Card

- 解析 JSON；
- 校验 `schema/id/version/environment/minecraft/loaders/agent`；
- 与加载器元数据对账；
- 不合法只记诊断，不崩。

### 4.3 Manifest + Nodes

- 读取 `agent/playbook/manifest.json`；
- entries 的 path 相对 `agent/playbook/`；
- 允许 `../knowledge/...`，但 MUST 不逃出 `agent/`；
- 解析 Markdown 头部（当前 `key: value` + 缩进 + `notes: |`）；
- 建立 NodeRef：`id/kind/path/priority/stage/title/source/confidence/covered_by`；
- 正文懒加载，不全部驻留。

### 4.4 Registry / Methods

- `knowledge/registry.json`、`knowledge/methods.json` 只建索引；
- 不把 484 个 item 全变成上下文；
- 查询时按 id/name 返回单条。

### 4.5 Overlay merge

- 扫描 drop-in 目录；
- 扫描 patch 目录；
- 按优先级覆盖；
- 记录 provenance/conflict/disabled；
- 结果原子替换。

## 5. 查询接口

MSP 工具：

```text
maps_catalog
  → mods、counts、priorities、generation

maps_search
  → { mod, kind, priority, stage, query, limit }
  → 摘要 + id

maps_get
  → { id, body? }
  → 单条正文 + provenance

maps_coverage
  → section 覆盖、deep dive、缺失 occurrence

maps_reload
  → 调试/管理员，重扫 overlay
```

Brain 只按需取摘要/单条，不拉全量。

## 6. 缓存与重载

- CatalogSnapshot 内存缓存；
- 正文 LRU；
- key = `modId + version + overlay generation`；
- 监听数据包 reload；
- 原子替换，失败保留旧 snapshot；
- 发 `maps.catalog.changed` 事件。

## 7. 安全

- 只读 JSON/Markdown；
- 单文件大小限制；
- 路径规范化，禁止 `..` 逃逸；
- 不执行脚本、不打开 URL；
- overlay 不能改代码/API/权限；
- 不包含密钥/玩家数据；
- 坏文件只诊断，不能拖垮游戏。

## 8. 分期

| 阶段 | 内容 | 预估 |
|---|---|---|
| P0 | 扫自身 jar、card/manifest、sections/procedures 索引、`maps_catalog/get/search` | 1 批 |
| P1 | registry/methods、coverage、priority/stage 统计 | 1 批 |
| P2 | drop-in overlay（data pack/config） | 1 批 |
| P3 | patch overlay、provenance/conflict | 1 批 |
| P4 | reload/cache/LRU | 1 批 |
| P5 | Brain 消费、上下文预算、对比实验 | 1 批 |

先做 P0/P1；drop-in 是 P2，但设计从一开始就按它来。

## 9. 验收

- 扫到 `flavor_immersed_daily_argo`；
- 返回 56 sections、484 items、62 blocks、60 entities、11 menus；
- 按 P0 农牧业优先；
- `maps_get("proc:watering-can")` 返回单条；
- 不把 registry 全量塞进上下文；
- 坏 JSON 不崩；
- 同路径 drop-in 文件覆盖 canonical；
- 新 section 文件能被自动发现；
- reload 后 generation 增加。

## 10. 代码位置

```text
Buddy-Mod/buddy-api/common/src/main/java/com/buddymc/buddy/api/maps/
├── MapsCatalog
├── MapsCard
├── MapsNode
├── MapsManifest
├── MapsMarkdown
├── MapsRegistry
├── MapsOverlay
├── MapsValidator
├── MapsQuery
├── MapsCache
└── MapsDiagnostics
```

Loader 适配：

```text
buddy-api/neoforge/.../NeoForgeMapsScanner
```

MSP 工具：

```text
buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspTools.java
```

Brain 消费（后续）：

```text
Buddy-Brain/packages/mc/src/maps.ts
```
