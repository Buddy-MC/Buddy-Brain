# Minecraft 建筑数据集调研

> 目标：让 Buddy 的外部大脑学会搭“像房子”的建筑，而不只是火柴盒。
> 调研日期：2026-11-27。链接、规模与许可会变化，使用前请复核。

## 结论

“漂亮房子”的现成数据是有的，但**没有一份同时满足“好看 + 带朝向 + 许可干净”**：

- **体量最大、最好看**：GrabCraft 派生的 `mattismegevand/minecraft_builds`（HF）——
  6,638 栋、1,482 万方块，含 Notre-Dame、Chrysler Building 等；只有方块名+坐标，
  **没有 blockstate**，且底层素材来自 GrabCraft（ToS 限制再分发）。
- **精选、带朝向**：`SaDil/MineAnyBuild`（HF）473 个蓝图，150 栋 houses；`block_materials`
  里 Reakon 的 198 个是现代 1.21 方块状态字符串，Wiki 的 173 个只有方块名，GrabCraft 的 102 个是
  旧式人读名（`oak_stairs (West, Upside-down)`）；CC BY-NC-SA。
- **施工状态最全**：Hack337 的 1,476 个 schematic（1,398 个 `.litematic`），但多为 starter house，
  实测“漂亮”的很少（见 `docs/building-data/20261128/report.md`）。

所以按用途拼：**GrabCraft 派生数据学体块/屋顶/比例；MineAnyBuild + litematic 学状态与施工；
社区站补 20–50 栋真正高颜值的样本（逐张核许可）**。

对 Buddy 这种“外部大脑出方案、身体执行”的架构，数据只需要转成**带 blockstate
的格子序列**，就能直接走 `buddy.build.place`，不需要重新引入 Litematica。

---

## 1. 现成数据集

| 数据集 | 内容 | 规模 / 格式 | 适合 |
|---|---|---|---|
| **CraftAssist Houses**（Meta, 2019） | 真人 30 分钟内搭的房子，体素 + 逐动作日志 | 2,586 栋，GitHub | 经典基线；房子偏小、偏简单 |
| **Hack337/Minecraft-Schematics**（HF） | 实测 1,476 个 schematic（1,398 `.litematic`、48 `.schem`、26 `.zip`、3 `.schematic`、1 `.rar`；1,443 个不同名）+ 解析好的 3D JSON + 对话 SFT | 旧文档写的 669 只是解析子集；JSON 无 blockstate | **最省事**，但多为 starter house |
| **MineAnyBuild**（NeurIPS 2025） | 文本/图片 → 3D“蓝图矩阵”，500+ 建筑、22 类 | ~4,000 任务；HF `SaDil/MineAnyBuild`；CC BY-NC-SA | 空间规划、摆脱火柴盒 |
| **Creative Agents**（UAI 2025, PKU） | 14K 文本-图、1M 图-体素、6M 建造动作 | Zenodo 31.2 GB | 图 → 体素 → 动作序列 |
| **BEDD / BASALT BuildHouse** | 真人第一人称搭村屋的视频 + 键鼠动作 | 778 集 / 146 GB；MIT | 低层控制器，不是蓝图 |
| **MineCEraft**（EMNLP 2026 Findings） | 723 条专家建造指令，17 类，程序化验收 | 评测集 | 测“会不会按约束盖” |
| **MC-Bench**（mc-bench.ai 后端） | 模型写代码盖房，导出 schematic + 构建脚本 + 渲染 | 无静态训练集 | 评测 / 挖 prompt |

### 1.1 实测可下的“好看”数据（2026-11-28）

以下数字来自实际下载/解析，不是 dataset card 抄的：

| 来源 | 实际内容 | 许可/坑 |
|---|---|---|
| **`mattismegevand/minecraft_builds`**（HF，16.5 MB parquet） | **6,638 栋**、**14,822,759 个方块**、1,118 种材质名；`x,y,z,mat,structure`；含 `notre-dame-paris`、`ny-chrysler-building`、`governors-palace`、`ruins-of-valerion` 等；名字里 house 1,701、medieval 1,443、fantasy 509、tower 285、castle 33、cathedral 5 | 标 MIT，但 README 写明 source=grabcraft.com；**GrabCraft ToS 禁止再分发**；无 blockstate；材质是旧版人读名，需要映射到 1.21.1 |
| **`SaDil/MineAnyBuild`**（HF，`architectures.json` 5.1 MB） | **473 个蓝图**：`blueprint[y][z][x]` 是 `block_materials` 下标，`-1` 为空气；150 houses、198 Reakon 装饰、173 官方 Wiki 结构、102 GrabCraft；`3d_info` 有宽高深 | CC BY-NC-SA 4.0；Reakon 的 198 个是 1.21 状态字符串，Wiki 的是裸方块名，GrabCraft 的是旧式人读名 |
| **Hack337/Minecraft-Schematics** | 1,476 个 schematic；`.litematic` 有完整状态，blueprint JSON 只有方块名 | 数据集卡 `license:mit`；UGC 原权利逐张核 |
| **`lvnvceo/mc-schematics`**（HF） | `schem_json.7z` 1.36 GB，解压约 40 GB；JSON 是 `{dimensions, blocks:[{position, block_type}]}`，样例 62×27×57 | CC BY-NC-4.0；无 blockstate |
| **社区站** | `mc-schematics.com` 可直接访问；`planetminecraft.com`、`minecraft-schematics.com` 对脚本返回 403（浏览器正常）；`grabcraft.com` 可访问 | 每张图/存档各自许可，站点 ToS 常禁批量抓取 |

**实用排序**：先用 MineAnyBuild 的 473 个蓝图做“带朝向的部件/组合”模板；用 GrabCraft
parquet 的 6,638 栋算屋顶/挑檐/体块/材质统计（量大、好看，但只能当统计与检索，不能原样分发）；
再从社区站人工挑 20–50 栋高颜值房子补“审美样本”。

### 按“希望模型输出什么”选

- **输出建造程序（Lua/脚本）** → Hack337 的 SFT + CraftAssist 动作日志 + MC-Bench 的构建脚本最对路。
- **输出 3D 蓝图** → MineAnyBuild 的 blueprint matrix 是现成格式。
- **输出像素级操作** → 只有 BEDD，但它教不了审美，别当主数据。

### 只做评测、不要当训练集

- **MineCEraft**：723 条专家指令，17 类任务，带形状/尺寸/材料/物理合理性/结构稳定性的程序化验收；另有 25 条的 MineCEraft-Lite 适合快筛。
- **MC-Bench**：没有官方静态训练集，但后端开源，能产出 schematic + build script + 多角度渲染；适合做盲评 Elo 和 prompt 挖掘。
- **MineAnyBuild** 本身也是 benchmark，但它的 500+ 建筑资产可以当数据用（注意许可）。

> HF 访问不稳时，可用 `hf-mirror.com` 镜像（第三方，自行确认可信度）。

---

## 2. 原始 schematic 站（量大，但要洗）

- `mc-schematics.com` — 免费 `.litematic` / `.schem`，带 3D 预览。
- `minecraft-schematics.com` — 约 1.3 万张 `.schem`。
- `litematica.9minecraft.net` — 约 2,500 张 `.litematic/.schem/.nbt`。
- **Planet Minecraft** — 世界存档而非 schematic，质量高，需要 WorldEdit/Amulet 转。
- **GrabCraft** — 只有分步蓝图，没有 schematic；MineAnyBuild 用过它；ToS 禁止转载，社区有 scraper + 转 litematica 工具（有损）。
- **CurseForge / Modrinth** — 建筑存档/整合包。

清洗重点：这些站大部分是“starter house”，也就是高级火柴盒。入库前按
**屋顶复杂度、体块进深、材质熵**筛一遍。

---

## 3. 原版结构（容易忽略）

客户端 jar 的 `data/minecraft/structures/` 里有：

- 村庄房屋（plains/savanna/taiga/snowy/desert）
- 掠夺者前哨、远古城市、试炼密室、废弃传送门等
- `template_pool` 的模块化组合语法

它们是“非火柴盒”的现成范例，体积小、风格统一，适合学**模块化建筑语法**。
缺点是 Mojang 资产不能随 jar 再分发，训练/评测要单独评估许可。

---

## 4. 接进 Buddy

### 身体侧已有能力

| 能力 | 位置 | 说明 |
|---|---|---|
| `buddy.build.place(cells)` | `buddy/common/src/main/java/com/buddymc/buddy/tools/work/BuildApi.java` | 吃 `{name = "oak_stairs[facing=east]", pos = {x,y,z}}`；单次上限 16,384 格（`LuaCodecs.MAX_CELLS`）；回执按 `unplaced` 原因分组 |
| `buddy.build.diff(cells)` | 同上 | 只读；算还差多少、缺什么材料 |
| `buddy.shape` | `buddy/common/src/main/java/com/buddymc/buddy/tools/shape/ShapeApi.java` | WorldEdit 风格：cuboid/line/layer/pattern/rotate/paste |
| `buddy.shape.layer(origin, rows, legend)` | Lua 模块 | 直接吃 ASCII 分层图 + legend |
| `/setblock` 写法解析 | `buddy/common/src/main/java/com/buddymc/buddy/build/BuildStates.java` | 用原版解析器校验方块状态 |

所以数据转换的目标格式就是 **Cells**：`{ pos = {x,y,z}, name = "</setblock 写法>" }`。

### 推荐中间表示（按 token 效率）

1. **分层 ASCII + legend** —— `buddy.shape.layer` 原生支持，最省 token，适合 LLM 生成。
2. **palette + 3D int array** —— MineAnyBuild 的 blueprint matrix 格式，适合训练/评测。
3. **逐格坐标** —— 只适合最终 `place`。

### 转换链

```text
.litematic / .schem
  → litemapy / nbtlib 读取
  → 方块名与状态映射到 1.21.1
  → 调色板化（palette + int grid）
  → 分层 / 分块（单次 >16,384 格拆开）
  → 生成 buddy.shape / buddy.build.place 调用
```

工具：

- `litemapy` —— 读写 `.litematic`
- `mcschematic` —— 生成 `.schem`
- `nbtlib` / `nbtschematic` —— 低层 NBT
- Amulet —— 世界 ↔ schematic
- WorldEdit / FAWE —— `.schem` 编辑

注意：

- **版本映射**是最大的坑。1.20.5+ 物品组件化，老 schematic 的 NBT 可能不合法；
  统一走 `/setblock` 写法，让 `BuildStates` 的原版解析器暴露问题。
- `buddy.build.place` 单次 16,384 格；一栋大房子按层或按区块拆成多次 `place`。
- 放置顺序由身体处理（低层优先、同层近处优先），不需要数据里排序。

---

## 5. 数据筛选与标注

“不只是火柴盒”主要不是模型大小的问题，是数据和标注：

### 筛选指标（可从体素自动算）

- 足迹非矩形度（凸包 / 包围盒比例）
- 屋顶高度、挑檐宽度、屋脊数量
- palette 熵（材质多样性）
- 对称破缺程度
- 层数（单层大概率是火柴盒）
- 门窗/烟囱/门廊等构件是否存在

### 标注属性

- **屋顶**：双坡 / 四坡 / 单坡 / 悬山 / 平顶 / 塔顶
- **体块**：矩形 / L 形 / T 形 / 凹字 / 凸窗 / 门廊 / 阳台 / 烟囱 / 塔楼
- **材质分层**：基座 / 墙体 / 木构 / 屋顶 / 装饰
- **环境**：台基 / 小径 / 院子 / 树木 / 地形咬合

### 课程

```text
8×8 小屋 → L 形 → 带屋顶/门廊 → 多层 → 地形嵌入 → 风格化
```

只喂 starter house 只会强化火柴盒。

### 验证器

用 `buddy.build.diff` + 悬空/连通性/材料预算检查做 reward，比纯模仿稳。
结构稳定性（不能悬空、承重合理）建议单独做规则检查，不要指望模型从数据里学会。

---

## 6. 三条落地路线

### 路线 A：检索 + 放置（最快，不改模型）

1. 文本 embedding 检索 3k 栋建筑。
2. `buddy.shape` 旋转/镜像/缩放。
3. `buddy.build.place`。
4. 用 `diff` 回执做失败重试。

适合先做 demo，一周内能出效果。

### 路线 B：程序合成（MC-Bench / MineCEraft 路线）

外部大脑写 Lua 程序，身体执行，`diff` 回执闭环。
Buddy 现在的架构天然适合；MineCEraft 显示即使强模型 strict 成功率也只有 ~40%，
所以验证器和重试比“一次生成”更重要。

### 路线 C：微调（最贵）

- Hack337 的 1,338 条 SFT + MineAnyBuild plan 数据做 LoRA。
- 2–3k 栋够学“风格/构图”，但结构稳定性仍要靠验证器。
- 输出目标建议是分层 ASCII 或 blueprint matrix，不是逐格坐标。

### 评测顺序

1. MineCEraft-Lite（25 条）快筛。
2. MineAnyBuild 测空间规划。
3. MC-Bench 式盲评 Elo 测好看。

---

## 7. 许可

| 来源 | 许可 / 风险 |
|---|---|
| MineAnyBuild | **CC BY-NC-SA 4.0**，商用不行；底层素材来自 GrabCraft/Wiki UGC，权利链不干净 |
| GrabCraft | ToS 禁止转载/再分发 |
| 用户上传的 schematic | 每张各自许可；站点 ToS 常禁止批量抓取 |
| CraftAssist | 搜到的资料没写清许可，去 repo 确认 |
| BEDD | MIT |
| Hack337 | 看 dataset card |
| 原版结构 | Minecraft EULA，不能随 jar 再分发 |
| Buddy 代码 | LGPL-3.0-only；与训练数据许可无关，别混 |

---

## 8. 建议的第一步

1. 拉 `SaDil/MineAnyBuild`（格式最规整）+ `Hack337/Minecraft-Schematics`（自带 SFT）。
2. 写一个 `.schem → Cells` 转换器，统一输出 `/setblock` 写法。
3. 用 `buddy.build.diff` 验证 20 栋，确认版本映射和分块没问题。
4. 再决定走检索（A）还是微调（C）。

---

## 参考

- [Hack337/Minecraft-Schematics · Hugging Face](https://huggingface.co/datasets/Hack337/Minecraft-Schematics)
- [SaDil/MineAnyBuild · Hugging Face](https://huggingface.co/datasets/SaDil/MineAnyBuild)
- [MineAnyBuild project page](https://mineanybuild.github.io/) · [arXiv 2505.20148](https://arxiv.org/abs/2505.20148)
- [Creative Agents (PKU-RL)](https://github.com/PKU-RL/Creative-Agents) · [Datasets on Zenodo](https://zenodo.org/records/10261325)
- [BEDD: MineRL BASALT Evaluation and Demonstrations Dataset](https://arxiv.org/html/2312.02405) · [BC baseline + download script](https://github.com/minerllabs/basalt-2022-behavioural-cloning-baseline)
- [facebookresearch/craftassist](https://github.com/facebookresearch/craftassist)
- [MineCEraft (EMNLP 2026 Findings)](https://aclanthology.org/2026.findings-emnlp.130/) · [arXiv 2608.28884](https://arxiv.org/abs/2608.28884)
- [mc-bench/mc-bench-backend](https://github.com/mc-bench/mc-bench-backend) · [MC-Bench backend architecture](https://deepwiki.com/mc-bench/mc-bench-backend/4.2-structure-building)
- [mc-schematics.com](https://mc-schematics.com/) · [GrabCraft](https://www.grabcraft.com/)
- [litemapy](https://github.com/SmylerMC/litemapy) · [mcschematic](https://github.com/Sloimayyy/mcschematic)
