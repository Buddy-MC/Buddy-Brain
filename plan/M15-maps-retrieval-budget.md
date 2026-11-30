# M15 — MAPS 检索、正文预算与 registry 查询

> 设计日期：2026-12-01  
> 计划实施：2026-12-02  
> 范围：MAPS parser 查询接口 + Brain local tool 参数；不改 Hand 动作层。  
> 依据：2026-12-01 对 `MapsTester` world transcript、游戏日志和 runtime 输出的复盘。

## 1. 复盘结论

### 1.1 使用量

同一 world transcript 内：

```text
总工具调用        298
MAPS 工具调用      51  (17%)
  maps_search      23
  maps_get         24
  maps_catalog      2
  maps_coverage     2
唯一 MAPS 节点     22
MAPS 工具错误       0
```

同时：

```text
lua    187
state   38
```

结论：

- MAPS 是有效的**知识/索引层**；
- 动作仍由 Lua、state、GUI 和库存核验承担；
- MAPS 的价值是前置条件、ID、路线和“不知道”，不是执行。

### 1.2 哪些返回有效

`maps_get` 长度分布：

```text
最小       225 字符
中位数    1339 字符
P90       2494 字符
最大      4026 字符（被截断）
```

23/24 次正文在 4k 内，且内容被实际使用：

- `guide:pot-pressure` → `fidworkblock:dryer` 是有效热源；
- `proc:meatmincer` → 装盖/启动/领取顺序；
- `guide:wok-frying-steam` → 油、翻炒、调味；
- `guide:tableware` → 菜需要盛盘；
- `guide:farming` → 红尖椒/鉴定机路线；
- `proc:watering-can` → 连点 60 进度、10 tick 清零。

这些是**有效信息**。

### 1.3 哪些返回无效

出现一次：

```text
maps_get { id: "index:registry", body: true }
```

- 原始 tool text 约 **151,853 字符**；
- `ReasonWorker.clipToolResult` 直接截到 **4,000 字符**；
- 尾部为 `…[truncated 147827 chars]`；
- 结果是**半截 JSON**，无法可靠解析；
- 只有 counts 和开头几条 item 可用，不能当完整 registry。

这不是“MAPS 内容无效”，而是**把索引当正文返回**。

### 1.4 搜索问题

23 次 `maps_search`，**11 次返回空**（约 48%）。

典型：

```json
{"query":"浇水 拌土 湿润 耕地"}
```

当前实现是整串 `contains`，不是分词 OR。  
Agent 只能改用 `kind=procedure` 再 `maps_get`。

## 2. 决策

1. **不把全局 `maxToolResultChars` 从 4k 简单调大**。  
   151k 的 registry 调到 8k 仍然无效，只会增加上下文成本。

2. **索引查询化**。  
   registry / methods / item / block / menu 用 `maps_lookup` 查命中项，不返回全量。

3. **正文分页化**。  
   `maps_get` 默认摘要；需要正文时用 `offset` + `max_chars` 取一段。

4. **截断结构化**。  
   工具层返回合法 JSON，带 `truncated/total_chars/next_offset`，而不是靠字符串裁剪。

5. **大节点子节点化**。  
   超长 procedure 按 `##` 拆子节点；先做分页，子节点可作为 P1。

6. **搜索分词化**。  
   按空白/标点切 token，OR 匹配并排序；至少让“浇水 拌土”命中。

## 3. 接口设计

### 3.1 `maps_lookup`

```json
{
  "mod": "flavor_immersed_daily",
  "kind": "item",
  "query": "watering_can",
  "limit": 5
}
```

`kind`：

```text
item | block | menu | recipe_type | data_component
```

返回：

```json
{
  "matches": [
    {
      "id": "flavor_immersed_daily:watering_can",
      "name": "洒水壶",
      "kind": "item",
      "source": "guide:§1"
    }
  ],
  "total": 1,
  "truncated": false
}
```

规则：

- 只查 registry 数组，不生成全文；
- `query` 匹配 ID/name，大小写不敏感；
- 默认 limit 5，最大 50；
- 不命中时返回空数组，不返回整表。

### 3.2 `maps_get` 分页

```json
{
  "id": "proc:choppingboard",
  "body": true,
  "offset": 0,
  "max_chars": 2000
}
```

返回：

```json
{
  "ok": true,
  "id": "proc:choppingboard",
  "title": "砧板流程",
  "kind": "procedure",
  "body": "...",
  "offset": 0,
  "returned_chars": 2000,
  "total_chars": 6500,
  "truncated": true,
  "next_offset": 2000
}
```

默认：

```text
body = false
offset = 0
max_chars = 2000
```

规则：

- 没有 `body:true` 时只返回摘要；
- `max_chars` 上限 4000，超过按 4000；
- `offset` 越界返回空 body + `next_offset:null`；
- 永远返回合法 JSON；
- `index:*` / `kind:index` **禁止** `body:true`，返回：

```json
{
  "ok": true,
  "id": "index:registry",
  "body_omitted": true,
  "body_chars": 151853,
  "hint": "use maps_lookup with kind=item|block|menu"
}
```

### 3.3 搜索

```json
{
  "mod": "...",
  "query": "浇水 拌土 湿润 耕地",
  "kind": "procedure",
  "priority": "P0",
  "limit": 10
}
```

实现：

- 按空白/标点拆 token；
- 任一 token 命中 id/title/body 即候选；
- 多个 token 命中加权排序；
- 保留现有的 `mod/kind/priority/stage/limit` 过滤；
- `kind` 支持 `item/block/menu` 时转向 registry 查询，而不是只查 playbook 节点。

## 4. 实现位置

### MAPS parser（Buddy-Mod）

```text
MapsCatalog
├── get(id, body, offset, maxChars)
├── lookup(kind, query, limit)
└── search(query, tokenized)
MspTools
├── maps_get
├── maps_lookup
└── maps_search
```

### Brain

```text
packages/mc/src/session.ts
├── maps_get 透传 offset/max_chars
├── maps_lookup 新 local tool
└── system prompt：优先 lookup，不请求整表
```

`ReasonWorker.maxToolResultChars` 保留作为最后兜底；正常路径不应触发裸截断。

## 5. 明天实施顺序

### P0（先做，保证不再返回半截 JSON）

1. `MapsCatalog.get` 增加 `offset/maxChars`，返回结构化分页字段。
2. `kind:index` / `index:*` 禁止 `body:true`。
3. `MapsCatalog.lookup` + MSP `maps_lookup`。
4. Brain local tool 接入 `maps_lookup`，`maps_get` 透传分页参数。
5. 测试 151k registry：结果必须是合法 JSON、<4k、带 `body_omitted`/`hint`。

### P1（检索质量）

6. 搜索 token 化 + OR + 加权。
7. `kind=item/block/menu` 搜索转向 registry。
8. 测试“浇水 拌土”“绞肉 盖”“调味料”等中文多词查询。

### P2（大节点拆分）

9. 对 >4k 的 procedure 按 `##` 拆 `#section` 子节点。
10. `maps_get` 支持子节点；父节点保留索引。
11. 更新 manifest/schema 与示例。

## 6. 验收

- `maps_get("index:registry", body=true)` 返回合法 JSON，不含 151k 正文；
- `maps_lookup` 能按 `watering_can`、`meatmincer`、`plate` 命中；
- `maps_get` 分页可完整拼回原文；
- 多词中文查询不再因为整串匹配而空；
- Flavor 父包/Argo 包的 counts 回归测试不变；
- MAPS 工具调用仍无 4k 裸截断；
- Agent prompt 仍优先“catalog → lookup/search → get 一段”。

## 7. 非目标

- 不把全局工具结果上限调大；
- 不把 registry 全量注入上下文；
- 不把 MAPS 变成动作 API；
- 不要求 Part II；
- 不在本轮做 embedding/向量检索。
