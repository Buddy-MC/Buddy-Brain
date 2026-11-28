# M10 — Architect 的建造蓝图库

> 2026-11-28。放置决策：**B — Architect 私有优先 + 共享回退**。
> 蓝图是 Architect 的个人品味，必须放在他自己的目录：
> `~/.buddy/agents/4249ec07/blueprints/`；共享库 `~/.buddy/blueprints/` 只作为回退。

## 三阶段（主人定，按这个顺序）

1. **初始阶段：直接打印蓝图。**
   Architect 想建好看的建筑，就从自己的 prefab 库里挑一个直接打印/搭；
   如果没有合适的蓝图，就自由发挥，不强行套 prefab。
2. **第二阶段：组合蓝图。**
   手动把 prefab 拆成部件数据集；Architect 可以组合部件并渲染预览，
   主人提意见，再改组合/部件。
3. **最终阶段：自由设计。**
   可以组合、也可以不组合；Architect 自己设计造型和内饰，蓝图库变成参考而不是模板。

## 主人提供的四个素材（已转换）

| id | 名称 | 尺寸 (w×h×d) | 实体格 | 源格式 | 备注 |
|---|---|---|---|---|---|
| `small_house` | 小屋 | 11×10×9 | 440 | `.litematic` | 1 个 `spruce_shelf` 被丢弃（1.21.1 没有） |
| `medium_house` | 中屋 | 21×17×19 | 1950 | `.litematic` | 纯 vanilla |
| `workshop` | 工坊 | 20×12×32 | 1845 | `.litematic` | 纯 vanilla，长条 |
| `market` | 集市 | 9×5×8 | 139 | `.schem` | 1 个 pale_oak 告示牌→oak；4 个 shelf 丢弃 |

- 原始素材和 `blueprint.json` 都在 `~/.buddy/agents/4249ec07/blueprints/<id>/`；
  不把用户素材提交进仓库。
- 转换脚本：`scripts/blueprints/convert.py`；格式 `buddy-blueprint/1`（palette + int layers）。
- `blueprint` 工具：`list` / `info` / `build`；`build` 按 chunk 返回 Lua，用 `lua` 执行。
- 分块数：小屋 6、集市 3、中屋 16、工坊 16（每块 <2500 字符，避免 tool-result 裁剪）。

## 材料准备（当前能力 + 建议流程）

**已有工具**：

- `blueprint info <id>`：精确 BOM（`materials`，按最终方块计数）。
- `buddy.inv.items()` / `buddy.inv.count(item)`：背包。
- `buddy.scan.block(chest).details.storage.inventories[].items`：**不开箱**读仓库内容。
- `buddy.container.take/put`：从仓库取/放。
- `buddy.inv.craftable/craft`、`buddy.inv.smelt`、`buddy.stonecutter.cut`：合成/熔炼/切石。
- `buddy.build.diff(cells)`：`materials`（还差的全部料）、`short_of`（背包不够的）、
  `left/ready/dig/liquid`。这是开工前的权威预检。

**建议流程**：

1. **BOM**：Architect 选蓝图后先 `blueprint info`，拿到最终方块清单。
2. **盘点**：`buddy.inv.items()` + 仓库箱子的 `scan.block`；Architect 记忆里的
   `settlement-stock` 只能当线索，必须现场复核。
3. **展开原料**：planks/log、stairs/slabs、glass/sand、stone bricks/stone、
   bookshelf/books 等按配方展开；再算燃料（煤/木炭）。
4. **缺口工单**：Buddy 建 `work`：
   - `采集`（矿工）→ 原木/石头/砂/羊毛/矿；
   - `合成`（Architect/Buddy）→ 木板/楼梯/半砖/玻璃/石砖；
   - `运输`（矿工）→ 送到工地箱；
   - 依赖：采集 → 合成 → 运输 → 建造。
5. **预留**：工地箱/材料 claim，避免两个工程抢同一批料。
6. **预检**：`buddy.build.diff` 的 `short_of` 为空再开第一块；否则先补料。
7. **施工**：按 `blueprint build` 的 chunk 顺序；`place` 的 `short_of_material`
   就是缺料回执，回到第 4 步。

**实际 BOM 例子**（最终方块，未展开原料）：

- `medium_house`：505 spruce_planks、215 spruce_stairs、285 stone_bricks、
  179 spruce_log、112 spruce_trapdoor、73 fence_gate、63 slab、53 bookshelf。
- `workshop`：345 spruce_planks、199 spruce_stairs、116 slab、102 stone_bricks、
  95 stone_brick_stairs、62 glass_pane、416 grass_block（含地形）。
- `small_house`：65 spruce_stairs、55 stripped_spruce_wood、19 planks、17 stone_bricks。
- `market`：16 red_wool、12 fence_gate、12 mangrove_slab、10 banner、9 quartz_slab。

**已接上**：

- `blueprint plan <id>`：`raw`（原料）、`craft`（中间件）、`suggested_work`
  （gather/craft/haul/build 四条建议），BOM→原料展开已自动。
- `blueprint stock <id> chests`：生成一段 Lua，盘点背包 + 指定箱子，
  返回 `short`（还缺的最终方块）和 `have`；用 `lua` 执行。
- 仍需手工：把 `suggested_work` 变成 `work` 工单、材料预留/claim；下一步再做。

**简化记录（不做库存台账）**：

- Architect 自己维护两条记忆：
  - `warehouse-sites`：稳定坐标（主仓箱、熔炉、工作台、工地箱、前哨），
    `description` 放短别名 + 关键坐标，`content` 放完整坐标/维度；
  - `warehouse-stock`：库存快照，`description` 放缺料摘要 + 盘点时间，`content` 放明细。
- memory index 每轮进入 preamble；精确坐标/明细用 `memory recall`。
- `blueprint stock` 只算背包 + **显式传入的 `chests`**，不自动发现全地图箱子；
  箱子坐标从 `warehouse-sites` 或现场 `scan.blocks("chest","barrel")` 来。
- 每次盘点后更新 `warehouse-stock`；箱子搬了/没了更新 `warehouse-sites`。
  不写 `stock.json`，不做自动全箱扫描。

## 原始调研（保留）

> 先解决两个未知：**蓝图格式**和**现成蓝图来源**。以下是调研结论。

## 0. 已确认的格式事实（实际下载/解析）

| 格式 | 实际结构 | blockstate | 适合 |
|---|---|---|---|
| `.litematic` | NBT，region 尺寸 + palette + block states；`litemapy` 可读 | **完整** | 施工蓝图的**首选源** |
| `.schem`（Sponge v3） | `Schematic{Width,Height,Length,Palette,Data,BlockEntities}`；`nbtlib` 可读 | **完整** | 备选源；注意版本/调色板 |
| Hack337 blueprint JSON | `{size, palette, layers[y][z][x]}`，`.` 为空气 | **只有方块名，无属性** | 给模型看体块，不能直接施工 |
| MineAnyBuild | `blueprint[y][z][x]` 是 `block_materials` 下标；`-1` 空气 | Wiki 源只有方块名；Reakon 源有完整状态 | 紧凑网格参考；房屋缺朝向 |
| GrabCraft parquet | `x,y,z,mat,structure` | **无** | 只做体块/比例统计 |

结论：**存储用带完整 blockstate 的 palette + int layers；读取源优先 `.litematic`**。
Hack337 的 JSON / MineAnyBuild 的 Wiki 房屋 / GrabCraft parquet 都不能直接当施工源。

## 1. 实际候选（已下载并解析尺寸）

目录：`Buddy-MC/data-samples/blueprint-candidates-20261128/`。

| 类型 | 候选 | 尺寸 (w×h×d) | 实体格 | palette | mc_version | 备注 |
|---|---|---|---|---|---|---|
| 小屋 | `0c3c76dec07b_House.litematic` | 11×13×10 | 459 | 48 | 4671 | 纯 vanilla；含少量地形 |
| 小屋备选 | `5ebbad122529_Small_Wooden_Survival_House` | 13×11×13 | 647 | 74 | 4556 | 纯 vanilla；含地形 |
| 中屋 | `d6215d9421a0_House.litematic` | 16×23×15 | 1278 | 34 | 4671 | 16×15 footprint，23 高，需确认是否塔楼 |
| 中屋备选 | `748d4b800b73_Simple_Starter_House` | 19×7×14 | 549 | 41 | 4671 | 单层，含院子/地形 |
| 中屋备选 | `f324a3375a43_House_No_Interior_11` | 30×23×19 | 3345 | 303 | 3953 | 偏大，需裁 |
| 储物间 | `L4hBQrQKn4-shop.litematic` | 13×9×15 | 767 | 43 | 2975 | “Shop/Storage Room”，旧版本，需映射 |
| 储物间备选 | `ebfb6a645de6_Warehouse` | 34×18×41 | 7073 | 92 | 4556 | 自动仓库，太大 |
| 工坊 | `f560aec7daa6_Wooden Barn (Forge House)` | 24×13×23 | 1499 | 75 | 4440 | 纯 vanilla，forge/barn，需裁 |
| 喷泉 | `HE1QLCHzHW-Fountain.litematic` | 17×14×17 | 760 | 24 | 3955 | 纯 vanilla；含地形/装饰，需裁 |
| 喷泉备选 | MineAnyBuild `plains_fountain_01` | 9×4×9 | — | 6 种材料 | — | 紧凑，但无 blockstate |
| 亭子 | `11cf8557c3c5_cherry_gazebo_df.schem` | 28×37×27 | — | 213 | — | 含樱花树，需裁出 gazebo |
| 中屋（拒绝） | `Cozy-Wooden-House_dfbb2a` | 26×20×17 | 2669 | 255 | 4671 | **BiomesOPlenty / diagonalfences 模组方块**，不可直接用 |
| 大屋（拒绝） | `4df8abc160f6_NWO_HOUSE` | 65×23×49 | 8165 | 218 | 4556 | 两栋 + 大量地形 |

**发现**：数据集里大量“漂亮房子”带地形/树/模组方块；必须先裁切、过滤、版本映射。
“现成”不等于“可直接放进 Buddy”。

## 2. 建议的运行时格式 `buddy-blueprint/1`

```json
{
  "format": "buddy-blueprint/1",
  "id": "small_house_oak",
  "name": "Small Oak House",
  "size": [11, 12, 10],
  "origin": "min_corner_ground",
  "front": "+z",
  "palette": ["minecraft:air", "minecraft:cobblestone", "minecraft:oak_planks"],
  "layers": [[[0, 1, 1], [0, 1, 1]]],
  "anchors": { "door": [5, 1, 9] },
  "materials": { "minecraft:oak_planks": 120 },
  "provenance": {
    "source": "Hack337/Minecraft-Schematics",
    "file": "0c3c76dec07b_House.litematic",
    "license": "dataset card: MIT; original UGC rights need a per-file check",
    "mc_version": "1.21.1",
    "converted_at": "2026-11-28"
  },
  "validation": {
    "solid": 459,
    "unknown_blocks": [],
    "blockstates_ok": true,
    "max_cells": 459
  }
}
```

- `layers`：`[y][z][x]`，int 是 `palette` 下标；`palette[0]` 固定 `minecraft:air`。
- 完整 blockstate 字符串放在 palette（楼梯朝向、门上下半、告示牌等都在）。
- **wire format**：给身体时转成 `rows`（每层 z 行、x 字）+ legend，
  走 `buddy.shape.layer`；比逐格 `{pos,name}` 省 token，也不受 4k tool 结果限制。
- 位置：默认 `Buddy-Brain/blueprints/<id>/blueprint.json`；用户覆盖放
  `~/.buddy/blueprints/<id>/blueprint.json`。

## 3. 转换链（P1）

```text
.litematic / .schem
  → 读 region/palette（litemapy / nbtlib）
  → 裁切：去掉地形、树、实体、区块外的装饰；保留主建筑 + 必要地基
  → 版本映射到 1.21.1（未知方块列出，不静默替换）
  → 归一化 palette + int layers
  → 校验：blockstate 能被 BuildStates 解析；尺寸 ≤ 16,384 格；门/楼梯完整
  → buddy-blueprint/1
  → 生成 layer+legend Lua；在游戏里试放一次
```

第一栋建议用 `0c3c76dec07b_House`（459 格、11×13×10、纯 vanilla）做端到端验证；
它同时有 JSON 和 litematic，能对照“无状态 JSON”和“有状态 litematic”的差异。

## 4. Architect 的接口（P2）

```text
blueprint list                 # 6 个目录：id/name/size/materials
blueprint info <id>            # 尺寸、材料、锚点、放置注意事项
blueprint build <id> x y z     # 返回可直接交给 lua 的 layer+legend 程序
```

- 工具结果控制在 4k 字符内；大蓝图按层/分块。
- 只给 Architect（role=designer / capability=building_design），不是所有 agent。
- 旋转/镜像先不做；需要时用 `buddy.shape.rotate/mirror`，但门/楼梯朝向要重算。

## 5. 分阶段

- **P0（现在）**：确认格式 + 6 个候选 + 裁切规则；不写代码。
- **P1**：转换器 + 校验器；只转 `0c3c` 小屋；游戏内试放。
- **P2**：转 6 个；裁地形/树；加 `blueprint` 工具；Architect 验证。
- **P3**：旋转/镜像、预览图、社区蓝图导入、许可清单。

## 6. 需要先定的事

1. **6 个是否接受裁切**（去地形/树/院子），还是要保留完整场景？
2. **中屋选哪个**：`d621`（16×23×15，可能塔楼）还是 `f324`（30×23×19，需裁）？
3. **储物间/亭子没有完美的紧凑现成件**：接受“从 Warehouse / Cherry Gazebo 裁”，
   还是允许我手工做一个 7×5 储物间 / 5×5 亭子？
4. **许可**：Hack337 数据集卡是 MIT，但每张 UGC 原权利不同；如果蓝图要随仓库分发，
   需要逐张记录来源/作者/许可。
5. **风格**：6 个固定 prefab，还是每个 prefab 再带 2–3 个材质变体（橡木/云杉/石砖）？
