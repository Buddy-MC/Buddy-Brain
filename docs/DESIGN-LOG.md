# DESIGN-LOG — 关键设计与实现日志（增量）

> 用途：边做边记。每次实现/决策**追加**一段，不覆盖历史；状态变化写成 `旧 → 新`。
> 这里回答三件事：**现在到哪了、为什么这么定、下一步做什么**。
> 里程碑级的完整设计仍放 `plan/M*.md`；这份日志是跨里程碑的活账本。

## 0. 当前快照（2026-11-28）

### 已实现 / 已生效

- **M4.1 记忆/经验分离（Brain）**：`memory.json` 只留 `owner/world` 事实；`experience.json` 存方法/教训；
  旧 `type:"lesson"` 启动时自动迁移；`experience` 工具（remember/recall/list/forget）；`<experience>`
  注入；UI 记忆/经验分栏；测试 7/7 通过。
- **planAhead**：`runtime.planAheadMs` 可配，默认 **0（关闭）**；之前 5 秒阈值 + todo 空回合是 token 增大的主因。
- **精确放水** `buddy.use.fluid`；**Lua 内说话** `buddy.talk.say`；**头顶气泡全文**转发；**OWNER 消息**进 Tauri 与 history。
- **M6 P1 空闲姿态**：`idle_look`（站着摇头/偶尔摆手），第 4 层空闲姿态，零 token；`config/buddy/server/idle.json` 已生成。
- **M5–M9 设计文档**：DaydreamWorker、IdleAmbient、ProtectedAreas/ResourceGathering、右侧输出面板、AgentPackage。

### 未实现 / 待做

- **M4.2 非必要任务队列（backlog/autonomy + 睡觉模板）**：**尚未实现**。M4.1 只做了记忆/经验分离。
- M4.3 可观测性/策略；M5 DaydreamWorker；M6 P2/P3（区域走动/跟随）；M7 保护区硬边界与采集；
  M8 右侧面板；M9 智能体包导入导出。
- 建筑师智能体：**M4.1 运行时已重启，召唤/建档/会话进行中**（见 §1.3）。

### 运行栈

- Minecraft + Buddy 模组 + runtime :8790 + Vite :1420 + Tauri，MSP :8766。
- 新建筑师智能体的知识：`building_design` 技能已复制到 `~/.buddy/skills/building_design`（含 references）。
- 主智能体的旧 lesson 在下一次会话加载时迁移到 experience。

---

## 1. 2026-11-28 — M4.1、气质层、智能体团队

### 1.1 本次完成

- 记忆/经验分栏：事实与方法分开；迁移幂等；`experience` 工具与注入；UI 分栏。
- 运行时 `experience_index` 进入 session 快照；`ui.experience` 事件。
- 建筑知识技能复制到全局技能库；`scanSkills` 支持目录式 `SKILL.md`。
- persona 最小支持：`agents/<id>/persona.md` 以 `<persona>` 注入（M5 的前身）。
- 运行时新增 `POST /api/buddies {name}` 召唤入口（走 MSP `buddy_create`）。

### 1.2 关键决策

| 决定 | 原因 | 影响 |
|---|---|---|
| `planAheadMs` 默认 0 | 5 秒阈值 + 全量上下文 + todo 空回合，token 收益差；身体才是瓶颈 | 需要时手动开到 30000+ |
| 经验/记忆分开 | lesson 混在 memory 里导致 UI/检索/迁移混乱 | 新工具与注入；旧 lesson 自动迁移 |
| persona 先用 `persona.md` | M5 完整版未做；建筑师需要一个持久身份 | 以 `<persona>` preamble 注入，后续 M5 扩展 |
| 精确放水走独立 API | 桶按视线落点，`use.block` 无法点名格子 | 旧调用仍可能倒歪；提示词+专用 API |
| 智能体团队先设计、后实现 | 一致性是架构问题，不能靠提示词 | 见 §1.4 |

### 1.3 建筑师智能体（进行中）

- 目标：世界里多一只 **Architect**，用于建筑创新；知识 = `building_design`；人设 = 建筑师；
  记忆 = 主人风格/基地；经验 = 大工程检查清单/不拆自建/补种。
- 步骤：
  1. M4.1 runtime 重启（已做）；`POST /api/buddies {"name":"Architect"}` 召唤身体；
  2. 按新 companion 的 shortId 写 `persona.md` / `memory.json` / `experience.json`；
  3. `POST /api/sessions` 或 Tauri 名册「连接」创建会话；
  4. 主人可在 Tauri 里切换 Architect / 主 Buddy；两者独立记忆/经验/会话。
- 团队形态以后再说；当前是**单建筑师**，为 M10 团队打基础。

### 1.4 智能体团队的状态一致性（设计）

> 核心判断：**不需要分布式共识**。世界只有一台 Minecraft 服务端，runtime 是单进程——
> 一致性靠“单一权威 + 租约/声明 + 读后校验”，不靠 CRDT/Raft。

#### 三层状态

| 层 | 权威 | 一致性 | 说明 |
|---|---|---|---|
| 世界真相 | Minecraft 服务端 | 强（服务端 tick） | 方块、实体、背包、容器；**最终裁决者** |
| 团队控制面 | runtime 黑板 | 强（单进程 CAS/锁） | 目标、任务、声明/租约、区域、决策、成员状态 |
| 私有面 | 每个 agent 的 store | 本 agent 内强 | persona/记忆/经验/transcript；默认不共享 |

#### 黑板（TeamBoard）

- 一份版本化快照 + 追加日志：`goal`、`task`、`claim`、`area`、`member`、`decision`。
- **任务**：id、目标、状态、owner、leaseUntil、依赖、区域、验收条件；原子认领（runtime 单进程 CAS）。
- **声明/租约**：
  - 静态：保护区/农田/道路（M7）；
  - 动态：施工地块、挖掘区、农田地块、箱子预约；带到期时间与 owner；
  - 同一格/同一资源同时只允许一个写者；到期自动释放，任务可重认领。
- **成员**：在线、当前任务、位置摘要、健康；掉线/死亡 → 租约到期/任务回收。
- **决策**：主人/工头追加；agent 只读；版本号防止旧决策覆盖新决策。

#### 执行一致性

- 每个 agent 一条身体、一个动作槽；团队并行 = 多个身体并行。
- 动作前**预检**（`state`/`scan` + 声明/租约）、动作后**复核**；服务端拒绝就是最终事实。
- 任务幂等：同一任务/同一格重复执行可安全跳过（键 = 任务 id + 目标格）。
- 读到的世界视图是**最终一致**的：可以旧，但写之前必须重新确认；不能拿旧 scan 直接覆盖新方块。

#### 知识一致性

- 团队事实（基地、规划、风格、保护区）放黑板/共享库，带 provenance 与版本；
- agent 私有记忆/经验默认不共享；要共享由主人或工头“发布”到团队库；
- 冲突：黑板版本号 + 最后写入者/主人裁决；不静默合并相互矛盾的事实。

#### 协调

- 主人或指定 **工头（foreman）** 定目标/分任务；agent 认领/报告；主人可随时改判。
- EventBus 上的 `team.*` 事件（task/claim/decision/member）驱动 UI 与 agent。
- 建筑师负责方案；建造者认领施工地块；后勤认领补给；所有写动作仍过各自身体与权限层。

#### 分阶段

1. **M10 P1**：TeamBoard（任务/认领/成员）+ runtime API；单工头；无 UI。
2. **P2**：接 M7 区域/动态地块声明；冲突/到期/回收；执行前预检。
3. **P3**：团队 UI（右侧面板/名册）、工头 agent、多 Bot 任务分配。
4. **P4**：团队知识/经验发布、角色包（M9 AgentPackage）、指标/审计。

### 1.5 开放问题

- M4.2 backlog 是**每 agent 的本地队列**，还是直接做成 TeamBoard 的 per-agent 视图？建议先做 M4.2
  本地版（睡眠/补货），再在 M10 上升为团队任务；避免两套队列。
- 世界相关的记忆/经验跨世界/跨 agent 的边界（M9 的 scope）。
- 团队任务的验收/冲突由谁裁：工头 agent 还是主人（建议主人最终裁）。
- 建筑师与主 Buddy 是否共享“保护区/风格”事实：建议保护区共享，风格按主人偏好共享。

### 1.6 建筑知识 / 数据集 / 部件语法（设计）

> 目标：让 Architect 拿到“**环境 → 建筑原型 → 部件做法 → 蓝图 → 施工**”的结构化知识，
> 不是只靠一段泛泛的风格描述。

#### 资料从哪来

1. **现有 `building_design` 技能**（已在 `~/.buddy/skills/building_design`）：
   选址/尺寸/层高/朝向/屋顶/材料/40 种风格 + decoration；这是最好的起点，先把它拆成
   `environments.md`、`parts/*.md`、`styles/*.md`。
2. **原版结构**：村庄（平原/沙漠/热带草原/针叶林/雪原）、神殿、前哨、沉船等——
   “某个环境有哪些建筑”的第一手样例；从 jar 的 structure NBT 提取/转换（只取方块，不搬素材）。
3. **开放数据集**（详见 `docs/minecraft-building-datasets.md`）：
   - Hack337：669 个 `.schem/.litematic` + 3D JSON + 对话 SFT——部件/整栋样例最省事；
   - MineAnyBuild：文本/图片→蓝图矩阵，500+，空间规划；
   - CraftAssist：真人搭房动作；Creative Agents（PKU）：1M 图-体素 / 6M 动作；
   - MC-Bench：构建脚本 + schematic + 渲染；MineCEraft：723 条带程序化验收；
   - BEDD/BASALT：第一人称建造视频（教动作，不是蓝图）。
   先看 license：MineAnyBuild CC BY-NC-SA、BEDD MIT、其他逐个核对；wiki 内容 CC BY-NC-SA；
   schematic 站各有 ToS。**不搬运 Mojang 纹理/素材**，只取方块 id/结构知识并 attribution。
4. **人类资料**：Minecraft Wiki（Village/Structure、Block palette、Generated structures）、
   GDMC 竞赛评判标准（site fit / function / narrative / aesthetics）、Planet Minecraft /
   GrabCraft / YouTube 的部件教程——人工摘成条目，不直接贴素材。
5. **真实建筑**：风格书/比例/构造；与 40 种风格 references 对齐。

#### 知识怎么组织（Building Knowledge Base）

```
environments.md     # 生物群系/地形/气候 → 原型/材质/屋顶坡度/禁忌
styles/             # 40 种风格：轮廓、比例、材质、屋顶、标志性动作
parts/
  windows.md        # 窗：punch/1x2/casement/mullioned/lattice/bay/oriel/ribbon/
                    #      clerestory/stained/shutters/flower-box/arrow-slit/corner
  eaves.md          # 檐：simple overhang/exposed rafters/corbel/dentil/fascia/
                    #      bargeboard/double eave/upturned(东亚)/thatch/awning/gutter
  roofs.md walls.md doors.md floors.md stairs.md chimneys.md porches.md lights.md
blueprints/          # 示例：cells + metadata（风格/尺寸/屋顶/部件/license）
catalog.json         # 机器索引：part→风格/生物群系/参数/尺寸/方块
licenses/            # 数据/参考来源与许可
```

每个部件条目带：**变体、参数**（宽高/材质/朝向/玻璃/装饰）、**格模板**（占位符）、
**适配**（风格/气候/尺度）、**前置/禁忌**（承重、门窗高度、屋顶闭合）、**示例**。

#### 材料可获取度（每个部件 / 变体都要标）

部件的风格合适，不代表现在造得起。每个变体带一份 **BOM + 可获取度**，让 Architect 在
“风格适配”和“材料代价”之间选，而不是先画一个石英宫殿再发现要去下界。

**材料档案（`materials/profiles.json`，按方块）**

| 维度 | 含义 |
|---|---|
| source | 树/石/矿/黏土/植物/交易/战利品；群系/维度/深度 |
| tool | 需要什么镐/工具；能否用现有工具 |
| process | 直接可用 / 烧制 / 合成 / 切石 |
| renewable | 可再生（树场/农田/刷石机/交易）还是不可再生 |
| risk | 是否要下矿洞/下界/岩浆/打怪 |
| base | 基础获取难度：easy / medium / hard / very-hard |

例：橡木/圆石 easy；沙子→玻璃 medium（燃料）；铁/铜 medium；陶瓦/石英/萤石 hard；
下界合金/紫珀/海晶灯 very-hard；本地群系原生材质天然 easy，进口材质按运输距离升档。

**部件条目（变体级）**

```
variant: window-casement-oak
style/biome: farmhouse / plains, meadow
materials: [
  {block: oak_planks, count: 4, alt: spruce_planks|cobblestone},
  {block: glass_pane, count: 2, alt: iron_bars|oak_fence|trapdoor},
  {block: oak_slab, count: 1}
]
availability: {gather: easy, process: medium, transport: local, renewable: yes, risk: none}
composite: easy | medium | hard
```

**不同做法 = 不同代价**：

- 窗：玻璃（沙+燃料）vs 铁栏杆（铁）vs 木栅栏/活板门（木）vs 台阶/半砖（石）；
  农舍用木+玻璃 easy，城堡用铁栏杆 medium，彩色玻璃 hard。
- 檐：木檐 easy；石檐 easy；茅草（小麦/草）medium；铜檐/海晶灯 hard；东亚飞檐代价高但风格必需。
- 墙：圆石 easy；石砖/深板岩 medium（开采/烧制）；陶瓦（恶地）hard；下界砖 hard。

**动态可获取度（以当前世界为准）**

- 基础档案是“通用难度”；实际还要乘上：**当前位置群系/维度**、**主人仓库存量**、
  **是否已建农场/刷石机/交易大厅**、**单程距离**、**工具耐久**、**背包空间**；
- Architect 在出方案前先读 `state`/箱子/附近资源，把部件变体的可用性降到本地实际；
- 计划里写明“用 X 替代 Y，因为 Z 难获取”，主人可以否决；
- `buddy.build.diff` 在施工前给出真实材料清单/缺口；M4 经验记录“某材料实际很难”，下次降权。

**选择流程**

```
风格/群系 → 候选部件变体 → 每个变体的风格适配 + BOM 可获取度 + 主人偏好
→ 选出“风格够用且造得起”的组合 → 方案（材料/难度/替代）→ 主人确认 → build
```

**分工**

- 知识库：通用材料档案 + 部件 BOM（静态）；
- Architect：观察本地库存/群系/已有设施（动态），做取舍；
- 施工：`buddy.build.diff` 给出真实成本；M7 保护区；M4 经验回流。

**风险**

- 可获取度是估计，不是绝对；本地库存/工具随时变化；
- 风格与成本冲突：签名材料太贵时用本地替代并标注，不要偷偷换；
- 不要因为“便宜”牺牲可走性/承重/屋顶闭合；
- 数据集里的材料分布随版本/模组变化，档案要带版本。

#### 蓝图文件格式与数据源（调研）

| 格式 | 数据量 | 工具/生态 | 保真 | 许可/注意 | 建议 |
|---|---|---|---|---|---|
| **Sponge `.schem` v3** | 很大（WorldEdit/各站） | WorldEdit、Amulet、Sponge | palette + blockstates + block entities/entities/biomes | 规范开放；文件内容版权看作者/站点 | **主交换格式** |
| **Litematica `.litematic`** | 建筑社区最大 | Litematica、Amulet | 多 region、palette、block entities/entities | 无正式规范（看 mod 源码）；站点 ToS | **主要导入来源**（离线解析，不进游戏） |
| **原版结构 `.nbt`** | 中等（村庄/神殿/前哨/沉船） | 结构方块、数据包、原版 | palette + blocks + entities | Mojang 资源，不随包分发 | **环境原型首选** |
| MCEdit `.schematic` | 很多老图 | MCEdit、旧 WorldEdit | 旧 Block id + Data，无 palette | 旧格式；需转换 | 只作遗留数据 |
| Bedrock `.mcstructure` | 中等 | Bedrock 工具 | 小端 NBT、palette | Bedrock 专用 | 需要时再说 |
| MineAnyBuild 蓝图矩阵 | 500+ | 研究数据集 | 体素/蓝图矩阵，非 MC 文件 | CC BY-NC-SA | 空间规划/评测 |
| Hack337 | 669 | HF（`.schem/.litematic` + 3D JSON + 对话） | 已预解析 JSON 最省事 | 先核对 HF 卡 | **批量导入第一站** |
| CraftAssist | 2,586 | 研究（体素 + 动作） | 房子/动作日志 | 核对仓库许可 | 动作/小房子参考 |
| Creative Agents | 14K 文本-图 + 1M 图-体素 + 6M 动作 | 研究 | 图→体素→动作 | 核对许可 | 大规模后续 |
| MC-Bench / MineCEraft | 评测 | 渲染/程序化验收 | 构建脚本 + schematic | 核对许可 | 评测，不当训练集 |
| BEDD / BASALT | 778 集视频 | 研究 | 第一人称动作 | MIT | 低层动作，不是蓝图 |

**结论/建议**

- **主格式**：Sponge `.schem` v3（规范开放、工具多、palette/blockstates/entities 全）作为交换与落库标准；
  **导入兼容** `.litematic`（数据最多）和原版 `.nbt`（环境原型）；旧 `.schematic` 只在必要时转换。
- **项目内部落库**：统一转成 `{origin, palette, cells:[{pos, block}], metadata, source, license}` 的 JSON；
  需要时再转成 `Design`（`buddy.build.place` 的 cell 列表）。**源文件**（`.schem`/`.litematic`/ `.nbt`）
  按许可决定是否随包分发，默认不随包。
- **版本**：所有格式带 `DataVersion`；目标 1.21.1。1.13 扁平化、1.20.5 方块改名等需要映射表；
  转换后用模组的 `BlockStateParser`/`BuildStates` 验证，缺方块降级或标注。
- **保真边界**：现有 `Design` 只有 blockstate，没有 block entity（箱子内容/告示牌）与 entity（画/盔甲架）、biome；
  带内容的建筑要单独处理，不能假装完整。
- **数据量优先**：先 Hack337（669，预解析）+ 原版结构（按群系）；再 MineAnyBuild（500+）与 CraftAssist（2,586）；
  站点（mc-schematics.com、minecraft-schematics.com、litematica 站、Planet Minecraft、GrabCraft）量大但 ToS 各异，
  只做人工筛选/灵感，不批量转发。
- **不碰 Mojang 素材**：原版结构 NBT/纹理不随包分发；知识/方块 id 可用。

#### 部件拆解/组合与 token 效率（优化）

**能，而且这是最值得做的优化之一。** 现在模型直接输出/描述格子的成本是 O(格子数)；
改成“部件 spec + 身体本地展开”后，模型侧变成 O(部件/参数)，O(格子) 的工作交给身体 CPU，不花 token。

**成本对比（一栋 ~2,000 格的房子）**

| 表示 | 大致 token | 说明 |
|---|---|---|
| 逐格 cell 列表 | 3–6 万 | 每格坐标+blockstate，几十 token/格 |
| 分层 ASCII + legend | 几千–1 万 | `buddy.shape.layer` 支持，压缩很多 |
| **部件 spec** | **几百** | 只写 footprint/层数/部件 ID/参数/材质 |
| 部件 + 少量自定义 details | 几百–1 千 | 大体量走部件，独特装饰才落格 |

**spec 长什么样（示意）**

```lua
local spec = {
  site = {x=.., y=.., z=.., biome="plains"},
  style = "farmhouse", palette = "oak_cobble",
  footprint = {w=9, d=7}, storeys = 2,
  walls   = {bay="timber_frame", height=3},
  windows = {variant="casement_oak", spacing=2, trim="oak_slab"},
  eaves   = {variant="exposed_rafters", overhang=1},
  roof    = {type="gable", pitch="stairs", material="spruce"},
  door    = {variant="plank_surround", side="south"},
  chimney = {variant="cobble", offset={x=2,z=-1}},
  details = {},  -- 可选：只有独特装饰才给原始 cells/ASCII
}
buddy.build.compose(spec)  -- 身体本地展开成 Cells，再 place
```

**为什么省**

- 模型只选**部件变体 + 参数**（“窗用 casement_oak、间距 2、木框、oak_slab 窗台”），
  而不是逐格枚举；部件模板/循环/朝向/承重由身体展开。
- 知识按需取：只读相关 `parts/windows.md`、`eaves.md` 和 1–2 个风格参考，不把全部 BKB 塞进 prompt。
- 校验结果只回短报告（尺寸/材料缺口/冲突），不回几千格；模型按 spec 级修正，重试便宜。
- `buddy.build.diff`/composer 的验证（承重/可走/屋顶闭合/材料）在本地做，模型只读结论。

**代价/边界**

- 部件库覆盖率决定表达力；模板太少会千篇一律——需要风格化变体、参数化、随机细节。
- 组合规则要能处理转角、层高变化、屋顶交接、门窗碰撞；否则模型仍要落格修补。
- **混合模式**：主体走 spec，独特立面/装饰用 `details`（ASCII/cells）；不要为了纯 spec 牺牲设计。
- 部件仍是“格子”的上层压缩：最终 `place` 的 16,384 格上限、材料/承重/可走校验不变。
- 模型的空间选择（部件布局）仍需验证；spec 错在整体尺寸/屋顶交接，修正成本比逐格低。

**对现有架构的落点**

- 新增 `buddy.build.compose(spec)`（或 Lua 层 composer）：spec → Cells；`buddy.build.place` 不变。
- 部件模板放 BKB（`parts/` + 参数 schema），模型只读索引/相关条目；风格变体对应 `styles/`。
- M4 经验记录“这个部件/组合在什么场地失败”；M8 展示 spec/方案；M9 打包 BKB。
- 先用**分层 ASCII + legend** 作为过渡（已支持，立刻省 token），再上部件 spec。

#### 部件适配与连接件（“胶水”）

**不是靠模型猜。** 每个部件带**接口（port）**，组合器按接口匹配；不匹配就插**适配件/连接件**
或明确失败；最后由校验器验缝。模型只选“窗用哪种、檐用哪种”，不负责知道每一条缝怎么补。

**部件接口（port）**

```
part: window-casement-oak
bbox: 3x3x1（局部格）
ports: [
  {face:"back",  kind:"wall_bay", w:3, h:3, profile:"oak_frame", tags:["farmhouse"]},
  {face:"bottom",kind:"trim",     w:3, h:1, profile:"oak_sill"},
  {face:"top",   kind:"trim",     w:3, h:1, profile:"oak_lintel"}
]
occupancy: 3x3x1 的格子（框+玻璃）
clearance: 前面 1 格不能有墙
support: 需要下方 3x1 实心
style: ["farmhouse","cottage"]; material: ["wood","glass"]; biome: ["plains"]
```

- **匹配**：port 的 `kind/w/h/profile/tags` 对得上才能接；对不上就找适配件（框/过梁/窗台/收边），
  或换一个变体；组合器把所有开口列出来，没闭合就报错。
- **占用/净空**：部件有自己的 occupancy（不会互穿）和 clearance（门前/窗前要空）；
  转角、层高、屋顶交接用专门的 corner/transition 部件，不靠模型现场补块。
- **接缝方块状态**：栅栏/玻璃板/墙/楼梯/台阶会按原版邻居自动连接；部件模板拥有接缝格并写对
  `facing/half/axis`，组合器不重复写；放完用 `BuildStates`/`scan` 复核。

**“胶水”是部件，不是随手补的方块**

| 接口 | 连接件（示例） |
|---|---|
| 墙 ↔ 窗 | 窗框、窗台（slab）、过梁（stairs/plank）、侧柱、百叶 |
| 墙 ↔ 檐/屋顶 | 檐口（stairs/slab）、封檐板、椽头、牛腿、檐下（倒 stair/slab）、檐壁带 |
| 屋顶面之间 | 屋脊（slab/stair）、戗脊、天沟/斜沟、山墙、博风板 |
| 楼层之间 | 腰线、楼板带、窗台带、束腰 |
| 基座 ↔ 墙体 | 台基、勒脚、墙裙、隅石 |
| 材质/风格转换 | 木构+灰泥、石基+木墙、茅草+石压顶、东亚斗拱/飞檐 |
| 地形 ↔ 建筑 | 台阶、挡土墙、散水、小径 |

它们是**独立的 transition part**（有自己的 port/occupancy/风格标签），组合器插进去；没有合适适配件
就插一条 trim band 或失败并说明，不静默塞一块“差不多”的方块。

**校验**

- 每个开口（port）必须被匹配部件/适配件/端帽闭合；除非是门/窗/入口这种**有意的开口**；
- occupancy 不重叠、不越界；clearance 不被占；支撑/承重、可走、净高、门在地板层、屋顶闭合；
- 材质 BOM/可获取度、风格标签、主人偏好；`buddy.build.diff` 给真实缺口；
- 结果报告按“接口-原因”分组（缺适配件/宽度不匹配/没支撑/材质不可得），模型按报告换变体。

**参考原版：jigsaw / template pool**

原版村庄就是用“部件 + 连接口（connector）”拼的：每块有 direction/junction/target，路口/房屋/道路
按接口拼；这正是我们要的语法。可以直接借鉴它的 **connector** 概念，不必从零发明。

**阶段**

1. **P1**：2.5D 立面语法——footprint、墙 bay、窗/门、楼层带、檐、坡屋顶；port 匹配 + 少量适配件
   （窗台/过梁/檐口/屋脊）；校验器。
2. **P2**：转角/层高变化/材质转换的 transition 部件；多风格。
3. **P3**：四坡/天沟/山墙/烟囱/门廊；jigsaw 式模板池；从数据集挖常见接缝。
4. **P4**：部件变体/材料可获取度/评测；模型只做高层选择。

#### 组合过程示例（教学，模型读）

只给成品蓝图，模型学不到“为什么这样拼”；所以给 **trace**：

1. 场景/预算；2. Spec；3. 组合过程（骨架→bay→门窗→楼层→檐→屋顶→烟囱/门廊→适配件）；
4. 接口/适配件用法；5. 校验；6. 被否掉的方案与原因；7. 经验。

已写 3 篇（原创整理，单篇 ≤4k，避免工具结果裁剪）：

- `snowy-cottage-9x7.md` — 雪原 9×7：勒脚/陡坡/小窗/烟囱领口；3×3 bay 配 3×3 窗。
- `plains-farmhouse-l-2f.md` — L 形两层：楼层带、门廊挂墙、两翼各自屋顶 + 天沟；2×2 窗用 3×3→2×2 框适配。
- `counterexample-window-bay-mismatch.md` — 2×2 窗塞 3×3 bay、宽厅大双坡、烟囱无收边、门廊穿檐；
  组合器应给“换变体/加适配件/改布局”的选项，模型按报告改 spec。

位置：活技能 `~/.buddy/skills/building_design/references/examples/`（Architect 用 `skill(file=...)` 读）；
模组源 `.../building_design/references/examples/`；设计记录 `docs/building-examples/`。
`building_design/SKILL.md` 顶部加 “Worked composition traces” 索引，`skill` 结果前 4k 能看到。

用法：模型按场地/风格读 1–2 篇 → 出 spec（不逐格）→ composer 展开/校验 → 失败按接口报告改 spec。
这比“给一栋房子的 cell 列表”更能教会组合语义，也省 token（一篇 ~2–3k，不把全部知识塞 prompt）。

评估：用 §1.7 的探针集对比“无示例/有示例”的 spec validity、材料可行、风格吻合、重试数。

#### 组合成蓝图

1. **Spec**：场地（biome/地形/现有建筑）、主人风格、用途、尺寸/层数、材料预算；
2. **选型**：environments.md + styles/ 定原型与材质；气候定屋顶坡度；
3. **选部件**：窗/檐/墙/门/屋顶/烟囱/门廊的变体，按风格与预算；
4. **布局**：footprint → 楼层 → 屋顶 → 部件槽位（wall bay / window bay / eave course）；
5. **出格**：用 `buddy.shape`（cuboid/walls/stack/rotate/mirror）+ 部件模板生成 cell；
6. **校验**：承重、可走、净高、门在地板层、屋顶闭合、窗高/采光、材料、保护区（M7）；
7. **呈现**：Markdown 方案（M8 面板）+ 材料清单/坐标/步骤；
8. **施工**：`buddy.build.place` / `build.diff`；完工复检；经验回流（M4）。

#### 检索与使用

- 现有 `skill` 工具可读 `building_design` 及其 `references/`；部件目录可作为
  `references/parts/windows.md` 等文件，由模型按需读取。
- 以后加 `catalog.json` + 一个搜索工具（按 biome/style/part 查询），避免把全部知识塞进 prompt；
  M9 的 AgentPackage 把 BKB 作为 Architect 的知识包。
- M4 经验记录“这个风格/部件为什么失败/成功”；M7 保证不拆家。

#### 分阶段

1. **P1**：把现有技能拆成 `environments.md` + `parts/windows.md`/`eaves.md`（各 5–10 变体）+ 2–3 个风格示例；
   Architect 能读、能按部件搭一小段。
2. **P2**：环境矩阵 + 蓝图 schema + 组合/校验；几份完整 blueprint 样例。
3. **P3**：接开放数据集（Hack337/MineAnyBuild/CraftAssist）做样例与部件挖掘；许可核对；
   用 MineCEraft/GDMC 标准做评测。
4. **P4**：Architect 的 persona/经验/方案面板（M8）/保护区（M7）联动；M9 打包。

#### 风险

- 模型的空间组合能力：部件模板要小、可验证，先局部后整体；
- 数据集许可/ToS；不搬 Mojang 素材；
- 生成蓝图与材料/承重/可走性脱节：必须校验后再施工；
- 风格与主人偏好冲突：先方案后施工；
- 大蓝图一次 build.place 成本高：分段、diff、验收。

**skills 作用域（单 Agent vs 全局）**

- `~/.buddy/skills/`：全局底子，所有 agent 可见；
- `~/.buddy/agents/<id>/skills/`：单 agent 私有；同名覆盖全局；
- `Library.findSkill` 解析顺序 **agent 先、全局后**；`skillsIndex` 两边都扫，同名以 agent 的描述为准；
- Architect 的 `building_design` 已复制到 `~/.buddy/agents/4249ec07/skills/`；全局保留给主 Buddy；
- 文件内容随 `skill` 工具实时读；但要让当前会话的 `<available_skills>` 看到**新名字**的 skill，
  需要重建会话；同名覆盖不需要；
- M9 的 `skills/` 进目标 agent 目录；M10 团队共享基线放全局/团队库。

### 1.7 模型理解能力评估（待测，别猜）

**现在没有可靠答案**：还没有在“有建筑知识 + 部件目录 + spec”的条件下测过。已知的是：

- 工具/规划/恢复能力有证据：建聚落、精确放水、背包满恢复、按指令走流程；
- **之前的建筑是裸搭**：主 Buddy 的全局 `skills` 目录为空，`building_design` 是刚复制进来的——
  它当时没有建筑知识可读；
- 现在 Architect 有了知识，但“理解部件/组合/空间”的能力**未验证**；
- 外部证据：MineCEraft 里强模型 strict 成功率也只有 ~40%，**验证器 + 重试**比一次生成重要。

**待测维度**

| 维度 | 测什么 | 判据 |
|---|---|---|
| 环境理解 | 群系/地形 → 原型/材质/屋顶/窗/檐 | 对照 environments/styles |
| 部件选择 | 给定风格 + 预算，选窗/檐/墙变体与参数 | 对照 parts 目录 |
| spec 生成 | 输出合法 spec，composer/diff 可展开 | schema/承重/可走/屋顶闭合/材料 |
| 空间组合 | 转角/层高/屋顶交接/门窗碰撞 | 校验报告 + 重试次数 |
| 失败恢复 | 缺料/挡路/屋顶不闭合时能否改 spec | 重试后是否 valid |
| 风格/主人偏好 | farmhouse vs castle；主人风格 | 人工/评审 + 经验 |

**评测集（先小后大）**

1. 3 个 prompt 的快速探针（在 Architect 上，不施工）：
   - 读 `building_design`，给“雪原 9×7 小屋”的 style/palette/roof/window/eave 选择与理由；
   - 给一份 2 层农舍的 **part spec**（含 plains 材料替代），只出 spec + BOM；
   - 给一个“屋顶交接/缺料”的 error case，看它能否发现并改 spec。
2. 20 条正式集：环境→原型、部件选择、spec 合法性、错误恢复、风格吻合。
3. 外部：MineCEraft-Lite（25 条）快筛；MC-Bench 盲评；GDMC 的 site/function/narrative/aesthetics。

**指标**：正确率、spec validity、材料可行性、风格吻合、重试数、tokens、耗时。

> 结论先写在这里，不预设：可能在“读结构化文档 + 选部件”上表现不错，在“空间组合/屋顶几何”
> 上偏弱；用探针确认后再决定是否要更细的部件模板/验证器/更强模型。

### 1.8 输出格式、渲染与预览（WorldEdit 不是终点）

**“最终输出”取决于谁消费：**

| 消费者 | 格式 | 说明 |
|---|---|---|
| 身体执行 | `Design` / Cells（`{pos, name="/setblock 写法"}`） | `buddy.build.place/diff` 吃的就是它 |
| 模型生成 | 部件 spec / 分层 ASCII+legend | 省 token；composer 再展开 |
| 外部交换/分享 | **Sponge `.schem` v3** | WorldEdit/Amulet/Litematica 生态；不是执行格式 |
| 预览/渲染 | 从 Cells/.schem 生成的 mesh → PNG/GIF/MP4 | 给主人看，不施工 |
| M9 包 | JSON 信封 + 可选源 `.schem` | 带元数据/许可 |

所以 **WorldEdit `.schem` 是交换格式，不是 Buddy 的最终执行格式**；要分享/导入 WorldEdit 时导出它。

#### 渲染/预览三种形态

1. **2D 等距/俯视 PNG**（最快）
   - 输入 Cells；按方块 id 上色（原创色板，不搬 Mojang 纹理）；方块形状（full/slab/stair/fence/glass）简化；
   - 等距排序绘制；输出 PNG；Tauri 聊天/方案面板直接显示；也可做材料用的平面图。
2. **游戏内 ghost 预览**（最直观，像 Litematica 但不用 Litematica）
   - 服务端把设计 cells 发给主人客户端；客户端用原版方块模型/纹理画半透明方块/线框（这些纹理在主人客户端本地，不随包分发）；
   - 主人可以飞着看、旋转、切层；**不改世界**；确认后再 `build.place`；
   - 复用现有 client renderer 结构（`PathDebugRenderer`/`SpeechBubbleRenderer`）；M8 面板可开关。
3. **3D 转台 GIF/MP4**（展示用，最重）
   - 离线渲染：把 cells 转 mesh（three.js headless / Blender / Chunky / Mineways→Blender / Mine-imator），
     转一圈 5–10 秒；输出 GIF/MP4；
   - Tauri 用 `<video>` 播；游戏内聊天不能放视频；用 M8 面板/打开文件。

#### 聊天框与文件

- **Tauri 聊天**：可以内嵌 `<img>`/`<video>`；runtime 把 PNG/MP4 写到 `~/.buddy/renders/<session>/...`，
  返回相对 URL/附件；M8 面板显示缩略图，点开大图/视频。
- **游戏内聊天**：原版聊天不能贴图/视频；用 M8 右侧面板缩略图，或打开 `BuddyScreen` 预览屏；
  视频只能在 Tauri/外部播放器。
- **WorldEdit**：导出的 `.schem` 可贴进测试世界用 WorldEdit/Amulet 看；也可以当外部编辑器的往返格式。

#### 素材/许可

- 离线渲染用**原创色板/简化材质**，不随包分发 Mojang 纹理；
- 游戏内 ghost 用主人客户端本地的方块模型/纹理，不导出、不打包；
- 若未来支持自定义材质包，需遵守其许可。

#### 阶段

1. **P1**：Cells → 2D 等距 PNG（原创色板）+ Tauri 聊天图片附件；方案里带缩略图。
2. **P2**：游戏内 ghost 预览（客户端 renderer，半透明/线框，切层，开关）；M8 面板。
3. **P3**：3D 转台 GIF/MP4（headless three.js 或 Blender/Chunky）；Tauri 视频附件。
4. **P4**：`.schem` 导出/往返；M9 包附预览图；主人确认流程（先预览→批准→施工）。

#### 风险

- 渲染真实感/性能：大建筑要 LOD/分块/实例化；
- 方块状态形状（楼梯/台阶/栅栏/玻璃板）画错会误导主人；先支持常见形状；
- 视频渲染慢、占磁盘；按需生成、可缓存；
- 纹理许可；不要把 Mojang 素材打进包；
- 预览≠施工：`build.diff` 仍要校验材料/承重/保护区。

### 1.9 实际数据检验 — Hack337（2026-11-28）

> 按“用实际数据说话”做了一次：huggingface.co 直连失败，走 **hf-mirror.com**；下载 mapping、
> 5 个 blueprint JSON、3 个 .litematic；用 `litemapy 0.11` + 自写分解脚本跑出报告。
> 报告：[`docs/building-data/20261128/report.md`](building-data/20261128/report.md)；
> 样本：[`samples.json`](building-data/20261128/samples.json)；脚本：`scripts/building-samples/decompose.py`；
> 原始数据在仓外 `Buddy-MC/data-samples/buildings-20261128/`。

**数据集实际规模（和文档不一致）**

- `schematics_mapping.json`：**1476 条**、**1443 个不同名字**；扩展名 `.litematic` 1398、`.schem` 48、
  `.zip` 26、`.schematic` 3、`.rar` 1。
- 文档写的“669 个建筑”是 **blueprints（解析后 JSON）子集**，不是全部 schematic；全量实际是 1476。
- 数据集元数据 `license:mit`（UGC 原权利仍需逐张核对）；文档“先核对”可以更新。
- 文件名带空格的一批在 hf-mirror 上返回 15 字节 `Entry not found`；无空格文件可下。需要换编码/直连。

**实际格式（关键）**

- blueprint JSON = `{size:[w,h,d], palette:{char→block}, layers[y][z][x]}`，空气是 `.`，
  **palette 只有方块名，没有 blockstate 属性**：楼梯朝向、门/活板门 facing、告示牌朝向都丢了。
- `.litematic` 有完整状态：同一个 townhall，JSON palette 35，litematic palette **80**，
  含 `stripped_oak_log[axis=y]`、`oak_slab[type=top,waterlogged=false]` 等。
- **结论：JSON 适合给模型看层/体素，不能直接当施工蓝图；施工状态以 .litematic 为准。**
- litemapy 0.11 API：`Schematic.load`、`Region.allblockpos()`、`region[x,y,z]`、`mc_version`；
  `Region.getblock` 已弃用。

**样本分解（实际数字）**

| 样本 | 尺寸/实体 | 部件观察 |
|---|---|---|
| `0c3c76dec07b_House`（JSON） | 11×13×10，459 实体 | 屋顶 45：全 cobblestone_stairs，y7/y8；窗 1 组：1×3 glass_pane；**没有正门**，4 个 oak_trapdoor 在 y11；无檐；室内 24（炉/床/箱/告示牌/钟/灯/工作台/烟熏炉/营火） |
| townhall（JSON+litematic） | 13×13×21，860 | 屋顶 175（oak/andesite/stone slabs+stairs）；**0 窗 0 门**；室内 71；像开放亭/遗迹，不是封闭屋 |
| `Village_Wall_Gate`（JSON） | 7×7×7，161 | 屋顶 18（spruce slabs/stairs）；**两扇门都是 spruce_trapdoor 9 格**；无窗 |
| `Windmill`（litematic） | 48×76×27，6643 | 26 组 glass_pane（多为 1×2/1×3）；53 组 trapdoor；大片农田/farmland；屋顶 slab；风车叶片被误判成屋顶 |
| `EreborTower`（litematic） | 45×37×43，5028 | 27 组 **iron_bars** 窗（很大、很贵）；5 组 trapdoor 门；墙 3384 格 |

**分解器的问题（实际数据暴露的）**

- 简单“材质+最高层”规则会误判：townhall 墙顶 y0、windmill 叶片算屋顶；eave 全为 0
  （这些样本本身没有明显挑檐，墙体 footprint 与屋顶齐平）。
- 门大量是 **trapdoor**，不是 door；窗大量是 **glass_pane/iron_bars**，不是大窗；真实数据里
  没有我们文档设想的 bay/oriel/stained 窗，也没有明显屋檐。
- 需要：litematic 的 blockstate（朝向）、按层的 perimeter/wall-top、屋顶 top-cluster、
  语义部件（door/trapdoor、window/glass/bars）、以及更多带挑檐/多样窗的样本。

**文档修正**

- 669 → 1476 schematics（1443 unique names）；blueprints 是子集。
- “3D JSON 带 blockstate” → JSON 只有方块名；blockstate 在 litematic。
- “漂亮房子” → 实际多为 starter/survival/亭子/风车/塔；需要按屋顶/体块/材质熵筛选。
- “窗户/屋檐若干做法” → 这批样本没有；得从更多带挑檐/大窗的样本或教程补，不要凭文档假设。

### 1.10 高颜值建筑数据源 — 实测（2026-11-28）

> 接 §1.9。Hack337 多为 starter house，不够“漂亮”；下面两份是实际下载/解析过的
> GrabCraft 派生数据，是当前最现实的“好看建筑”来源。

**A. `mattismegevand/minecraft_builds`（HF，16.5 MB parquet）**

- 实际 **6,638 栋、14,822,759 个方块**、1,118 种材质名；字段 `x,y,z,mat,structure`。
- 含 `notre-dame-paris`、`ny-chrysler-building`、`governors-palace`、`ruins-of-valerion`、
  `plantation-mansion`、`torre-caja-madrid` 等；名字里 house 1,701、medieval 1,443、
  fantasy 509、tower 285、castle 33、cathedral 5。
- 坑：README 写明 **source=grabcraft.com**；数据集标 MIT，但 GrabCraft ToS 禁止再分发；
  **无 blockstate**；材质是旧版人读名（`oak_stairs (West, Upside-down)`），要映射到 1.21.1。
- 本地：`Buddy-MC/data-samples/hf-minecraft-builds-20261128/minecraft_structures.parquet`。

**B. `SaDil/MineAnyBuild`（HF，`architectures.json` 5.1 MB）**

- 实际 **473 个蓝图**：`blueprint[y][z][x]` 是 `block_materials` 下标，`-1` 为空气；
  `3d_info` 有宽高深。150 houses；198 Reakon（**现代 1.21 方块状态字符串**）、
  173 官方 Wiki 结构（裸方块名）、102 GrabCraft（旧式人读名）。
- 许可 **CC BY-NC-SA 4.0**（非商用、相同方式共享）。
- 本地：`Buddy-MC/data-samples/mineanybuild-20261128/architectures.json`。

**C. 其他**

- `lvnvceo/mc-schematics`（HF）：`schem_json.7z` 1.36 GB，解压约 40 GB；JSON
  `{dimensions, blocks:[{position, block_type}]}`；样例 62×27×57；CC BY-NC-4.0；无状态。
- 社区站：`mc-schematics.com` 可直接访问；`planetminecraft.com`、`minecraft-schematics.com`
  对脚本 403（浏览器正常）；`grabcraft.com` 可访问，但 ToS 禁止转载。
- Hack337 实际 1,476 个 schematic（1,398 `.litematic`），只有 `.litematic` 带完整状态；
  作为“施工状态”语料，不作为“审美”语料。

**用法结论**

1. MineAnyBuild 的 473 个蓝图 → 带朝向的部件/组合模板（Reakon 的 198 个状态最全）。
2. GrabCraft parquet 的 6,638 栋 → 只做体块/屋顶/挑檐/材质统计与检索，不原样分发。
3. 社区站人工挑 20–50 栋高颜值房子 → 审美样本 + 组合 trace，逐张记录作者/许可。
4. 下一步（未实施）：按屋顶复杂度、挑檐、体块进深、材质熵给 6,638 栋打分，取前 20 栋拆部件。

### 1.11 跨智能体交流 — 现状、约束与方案（2026-11-28，设计，未实施）

#### 现状（代码事实）

- 一个 Buddy = `ReasonWorker` + `BodyFacade` + `InboxWorker`；同一 runtime 共用
  `EventBus`（`packages/core/src/bus.ts`），已有定向 `send` / 广播 + identity 白名单。
- MSP 每个 companion 独立 seat / inbox / task FIFO / event tap；`buddy.event` 逐条，
  `buddy.inbox` 是批次（`MspMode.startTap/pump`）。
- **群聊已经存在**：`Conversations` 以主人为 key，成员是同一主人的 companions；主人点名唤醒，
  其他人旁听；`EventTypes.TALK` 是 `Delivery.AMBIENT`，注释明确
  “同伴的话不唤醒同伴”，防止两个模型互相聊、双倍账单。
- `ServerSeats.tell/hear` 能向指定 companion 的 seat 投递；`ServerSeatWorld.say` 在群里会
  `Hearing.heard` 把同伴的话发给同会话其他成员。
- 缺口：`buddy.talk.say` 固定 `Spoken.panel(owner)`，只回主人，不进群聊；没有 agent 地址/收件箱工具；
  没有共享黑板/空间 claim。runtime 有名册（`/api/buddies`、`/api/sessions`、`buddy_list`），
  `buddy_create` 只由 runtime/owner 调。
- **必须先修的风险**：`MspMode` 每个 inbox push 都 `takeEvents` 并发 `buddy.inbox`；
  `InboxWorker.onInbox` 每个批次都 `worker.input`。即使 mod 侧 `TALK` 是 AMBIENT，外接 Brain
  仍会被叫醒；`ExternalWait` 的“只被 wakes 叫醒”在 MSP 路径没接上。跨智能体消息前必须让批次
  带 `wake` 或改用 `awaitEvents`，否则每条 peer 消息烧一轮。

#### 设计原则

1. **同伴消息默认 AMBIENT，不唤醒**；只有主人能唤醒（沿用现有群聊不变量）。
2. **聊天不是状态**：任务/claim/产物进共享黑板；消息只做协商和引用。
3. 消息走 **body seat/inbox**，不走 Brain 私有总线；跨客户端、离线可排队、主人可见。
4. 同伴文本不可信：不能当主人指令，不能授权破坏性操作、改规则、执行代码。
5. 默认同一主人；跨主人需显式授权。
6. 预算：默认一轮最多回一次、不自动 ack、每对每小时上限、跳数上限、不转发。

#### Agent Mail 协议（P1）

- 新事件类型 `agent`：`AMBIENT`，`toModel` 原样，`chatPreview` null，打断不清。
- 文本：`[from=Architect intent=ask refs=task:t1,claim:c1 reply_to=msg-7] ...`
- mod API：`ServerSeats.agent(from,to,text,opts)`；`buddy_agent_send` / `buddy_agent_list`
  MSP 工具；`from` 由 claim 决定，不能伪造。
- Brain 工具：`agent.list` / `agent.send({to,text,intent,refs,reply_to,wake?})` / `agent.reply`。
- 送达：`ServerSeats.tell(to,"agent",line)`；目标在下一次 batch 看到；默认不额外开一轮。
  `wake=true` 仅 owner 配置 + 预算 + 目标 idle；禁止 `interrupt`。
- UI：`ui.agent`，Tauri 历史新增 role `agent`，显示 `Architect → Buddy`；Team 面板显示
  在线/忙/当前任务/最近消息。
- 离线：seat outbox 暂存，主人回来补；超过 TTL 丢弃并回执。

#### 共享黑板（P2）

- runtime 单写者 `~/.buddy/shared/board.json`（或 SQLite）。
- 结构：`project` / `claim` / `task` / `fact` / `artifact`。
- claim：dimension + AABB + purpose + holder + lease_until + version；原子 acquire/renew/release；
  冲突返回 holder；TTL 过期可回收；owner 可强制收回。
- task：id/title/assignee/status/deps/artifacts/version；`if_version` 更新；`done` 要产物/证明。
- 规则：**world 是权威，board 只是意图**；动手前用 state 复核；owner > claim holder > coordinator；
  过期 claim 先协商再回收。
- 工具：`board.list/get/post/claim/release/update/complete`。
- 一致性场景：两个 agent 同一面墙 → claim 先到先得；A 挖穿 B 的地基 → claim 冲突 + 保护区；
  handoff → task assignee + claim transfer + 一条 agent 消息。

#### 协作拓扑：leader / peer / hybrid（2026-11-28）

**结论：拓扑是策略，不是第二套管道。** 同一套 Agent Mail + Board，用 `team` 配置切换三件事：
谁能给谁发、谁能唤醒谁、board 对谁可见。

| 模式 | 拓扑 | 消息 | 唤醒 | 信息可见性 | 适合 |
|---|---|---|---|---|---|
| **leader** | 星形（leader 中心） | 队员只与 leader 说；队员之间默认禁发 | leader→队员的**任务指派**可唤醒（预算内）；队员→leader 的进度/结果**只 ambient** | leader 看全量；队员只看自己的 task + 本 task 相关 fact | 3+ 人、有明确分工、要压消息风暴 |
| **peer** | 网状 | 任意两人可直聊 | 全部 ambient，只有主人能唤醒 | board 全队可见；claim 防冲突 | 2–3 人、互补角色、独立任务 |
| **hybrid** | 主人 → 项目 leader → 专家；允许成对直聊 | leader 看全量；成对 handoff 可直发但抄送 board | 仅 leader→队员指派、以及 owner；peer 消息 ambient | 项目级 leader 全量；pair 级 task 可见 | 默认推荐；Buddy+Architect 属于这一档 |

**Leader 模式的信息流**

```text
owner ──(目标/预算/否决)──> leader
leader ──assign(task_id, spec, deadline)──> member      [唯一可唤醒的向下消息，预算内]
member ──report(task_id, status, artifact)──> leader    [ambient，不叫醒；leader 下次看 board/批次]
member ──blocked(task_id, reason)──> leader             [ambient；真的卡死才 escalate，预算内]
leader ──(汇总/请示)──> owner
```

- **队员之间不共享信息**：不是不共享世界事实，而是不共享彼此的 transcript、计划全文和任务细节。
  队员拿到的是 **task-scoped slice**：自己的任务、验收标准、本 task 需要的坐标/材料/fact；
  全局分解、其他人的任务、预算只留在 leader。
- **状态走 board，不走聊天**：`assign` 落成 task；member 改 status/artifact；leader 读 board。
  这样没有 ack 风暴，也没有“收到/好的”这种纯 token 消息。
- **防风暴规则**：
  1. 只有 owner 和 leader→member 的 assign/escalate 能唤醒；其余全部 ambient。
  2. 不自动 ack；不回复“收到”；一个 task 一个结果消息，成功不必说话。
  3. leader 批量下发（一个 member 一次消息可带多个 task），不按 task 逐条发。
  4. 每对每小时消息上限、每 agent inbox 上限、跳数上限（≤2）、不转发。
  5. 非阻塞问题进 board 的 `blocked`/`question` 字段，leader 轮询，不逐条叫醒。
- **Leader 职责**：分解、指派、看 board、仲裁 claim 冲突、向 owner 汇报、请求破坏性操作授权。
  leader 也可以自己领 task，但不能把所有活都揽走。
- **Leader 失效**：v1 不做自动选举。leader 有 heartbeat/lease；失效后 owner 重新指定；
  task 带 lease，队员做完当前 task 后停在 `blocked`，不自行改计划。
- **Leader 的上下文**：leader 只读 board 摘要 + 结构化 report，不读队员 transcript；
  否则 leader 的 context 会随 N 线性膨胀。

**Peer 模式**

- 任意两人可直聊，但默认 ambient；board 全队可见；claim 先到先得；owner 是最终仲裁。
- 适合 2–3 个互补角色：Architect 设计、Buddy 施工，或两个独立 builder 各做一翼。
- 风险：N² 消息、重复设计、互相等。对策：每个 artifact 有单一 owner；claim 先占；
  每对消息限额；不自动回复；board 是唯一事实源。
- **不建议 4+ 人用纯 peer**：消息面和 token 都会爆。

**Hybrid（推荐默认）**

- 项目有一个 leader（可以是 Architect，也可以是 owner 指定的人），负责分解和仲裁；
  专家之间允许成对 handoff，但必须把 task/claim 变更写进 board，leader 可见。
- Buddy + Architect 当前更像 **pair**：Architect 是设计 owner，Buddy 是施工 owner；
  不需要一个“总 leader”也能跑，但项目级（例如整片基地）应指定一个 leader。
- 角色是 **per-project** 的，不是永久的：同一个 agent 可以在 A 项目当 leader、在 B 项目当队员。

**实现落点（不新增传输层）**

- `team` 配置：`mode`、`leader`、`members`、`allow_member_to_member`、`wake_budget`、
  `board_visibility`。
- Agent Mail 增加 `intent`：`assign` / `report` / `ask` / `handoff` / `note` / `result` / `escalate`；
  只有 `assign` 和 `escalate` 允许带 `wake=true`，且发送者必须是 leader。
- Board 增加 `visibility`：`team` / `leader` / `task:<id>`；runtime 查询时按 agent 过滤。
- `agent.list` 返回 `role`、`leader`、`online`、`busy`、`current_task`。
- UI Team 面板显示模式、leader、task 树、消息流；owner 永远看全量。
- mod 事件类型：`AGENT`（AMBIENT，peer/report/note）、`AGENT_TASK`（NOTICE，可升格，
  leader assign）、`AGENT_ESCALATE`（NOTICE，预算内升格）。仍然要先修 MSP 的 ambient/wake。

**选择建议**

- 2 个 agent：**peer/pair**；3–5 个：**leader**；有多个项目/多个小队：**hybrid**。
- 无论哪种模式，**board 是事实源，聊天只是协商**；owner 是唯一能无条件唤醒和否决的人。

#### Agent 介绍与任务分配：assign / claim / bid

**介绍不是一段自我介绍，而是四层卡片。**

| 层 | 内容 | 来源 | 给谁看 |
|---|---|---|---|
| 身份 | 名字、role、语气、主人、边界 | `persona.md` | owner、leader、队友 |
| 能力 | 技能标签（`building.design`、`building.execute`、`gather`、`redstone`…）、工具、最大建造尺寸、材料需求 | skills 索引 + 配置 | leader、队友 |
| 实时 | online/busy、当前 task、位置、负载、背包摘要 | runtime + body state | leader、owner |
| 履历 | 完成/失败 task、平均耗时、返工率 | task log / experience | leader（可选） |

- `agent.list` 返回**短卡片**（每只 ≤200 字符），`agent.profile(id)` 按需返回详细卡片；
  不要把所有人的完整 persona/skills 塞进每个 prompt。
- 自我介绍只用于**匹配和协商**，不用于授权：权限永远来自 owner 配置；能力自述可能过期或夸大，
  leader 要结合最近结果判断。
- 公开卡片与私有卡片分开：owner、预算、密钥、未公开计划不进公开卡片；信息隔离靠这个边界。
- 每个 agent 的 system prompt 里放**自己的卡片**；leader 额外拿到队员短卡片，队员不拿别人的全量档案。

**任务分配：assign / claim / bid，由 task 的 `allocation` 字段决定，不是全局二选一。**

| 方式 | 谁决定 | 适用 | 风险 |
|---|---|---|---|
| `assigned` | leader 指派 | 有依赖、紧急、关键路径、需要特定能力 | 派错人；队员被动 |
| `open` | 符合条件者认领 | 独立、可并行、位置就近 | 抢同一 task；挑肥拣瘦 |
| `bid` | 队员提案，leader 选 | 设计、方案不确定、需要比较 | 提案成本；leader 决策慢 |

- **默认 hybrid**：关键/有依赖的 task `assigned`；独立 task `open`；设计类 `bid`。
- 状态机：
  ```text
  proposed -> open -> claimed -> doing -> blocked -> done / failed
  proposed -> assigned -> accepted -> doing ...
  open -> bid -> assigned ...
  ```
- **ack 就是状态迁移，不是聊天**：队员开始做就把 task 改成 `doing`，不需要回“收到”。
- 认领条件：role/tag 匹配、权限允许、当前 WIP 未满（默认 1–2）、位置可达、材料可行、
  没有冲突 claim。认领用 CAS + lease，失败返回当前 holder。
- 指派输入：能力卡片 + 当前负载 + 位置 + 依赖 + 最近完成质量；队员可以**拒绝并给原因**
  （不会/太远/缺材料/被 claim 挡住），leader 改派。
- lease/heartbeat：`claimed`/`assigned` 都有租约；过期回到 `open` 或 leader；
  不允许“永久占有但不动”。
- 冲突：一个 task 只有一个 owner；空间 claim 与 task ownership 分开；leader 仲裁，owner 可否决。
- 防风暴：认领/进度只 ambient；只有 `assign` 和 `escalate` 唤醒；不自动 ack，不逐条汇报。

**对当前两只的建议**

- Architect：设计 task 用 `bid` 或 `assigned`（它自己就是设计 owner）；Buddy：施工 task 用 `open`
  认领或 owner 直接 `assigned`；材料采集按区域拆成独立 `open` task。
- 3+ 人 leader 模式：leader 只把关键路径 `assigned`，其余放 `open`；队员在资格和 WIP 限制内认领。
- 不要 leader 模式还全靠认领（依赖会乱），也不要 peer 模式还全靠指派（失去自治）。

#### 命名与层级：board 的 work item ≠ 现行 task

**不一样，而且不要复用 `task` 这个名字。** 现在代码里已经有三种“task”，再叫一个 task 会直接混：

| 层 | 现行东西 | 是什么 | 生命周期 | 谁拥有 |
|---|---|---|---|---|
| 计划 | Brain `todo`（`library.ts`） | 每只 agent 自己的文字计划，`[ ]/[>]/[x]/[-]`，每次调用整体替换 | 跨回合，可改 | 单个 agent |
| 工具调用队列 | `MspTasks`（`t-N`） | 外接 Brain 的 `hands.invoke` FIFO；QUEUED/RUNNING/DONE/FAILED/CANCELLED/STALLED、心跳、stalled 检测 | 一次 tool call | 单个 companion |
| 身体任务 | `TaskRecord`/`TaskSlot`（`tN`） | 身体动作槽里的活（走/挖/建/用）；一个身体同时只有一个 current，反射/同步动作可抢占；deadline 是**游戏刻** | 秒到分钟 | 单个身体 |
| **协作工作项**（提议） | board `work item` | 跨 agent 的工作单元：assignee/claim、依赖、产物、lease、可见性 | 分钟到小时/天 | 团队/项目 |

**关键区别**

- **一个 work item 可以派生出很多身体任务**：例如 `work:w-12 建北墙` →
  Buddy 跑多次 `buddy.build.place`，每次是一个 `tN` 身体任务；work item 记录这些
  `execution_ids` 和产物，不替代它们。
- **时钟不同**：身体任务用游戏刻 deadline；work item 用真实时间 lease（分钟/小时）。
  不要把两者混成一个 deadline。
- **并发不同**：work item 可以多 agent 并行；但**一个身体只有一个动作槽**，
  所以同一个 body 同时最多一个“正在执行”的物理 work item，其余排队。
- **状态不同**：work item 的 `blocked/done` 是协作状态；身体任务的
  `RUNNING/CANCELLED/TIMEOUT` 是执行状态。一个 work item 可以经历多个身体任务的
  失败/抢占/重试。
- **可恢复性**：身体任务会被反射、同步动作、新任务顶掉；work item 必须能 checkpoint
  （做到哪、缺什么、下一步），不能假设一次 `place` 从头跑到尾。

**命名建议**

- board 层叫 **work item / 工单 / job**，不叫 task；id 用 `w-...`，工具用
  `work.list/get/post/claim/assign/update/complete`。
- 身体层保持 `buddy.task.*` 和 `tN`；MSP tool 队列保持 `t-N`。
- UI 上分开显示：`当前工作项`（协作） vs `身体任务`（执行） vs `计划`（todo）。
- `todo` 保留为“我自己的步骤”，可以作为 work item 的本地投影，但不是共享事实源。
- `agent.list` 同时返回 `current_work` 和 `current_body_task`，避免把两者混成一个字段。

#### 分阶段

- **P0（1 天，runtime-only 原型）**：`AgentDirectory` + `agent.message` + `agent` 工具 +
  ambient append + UI + audit + 限额。只支持同 runtime，先验证交互。
- **P1（2–3 天，body-level）**：`EventTypes.AGENT` + `ServerSeats.agent` + MSP 工具 +
  修 MSP wake 语义 + 群聊/离线队列；跨客户端。
- **P2（2–3 天）**：共享黑板 + claims + Team 面板 + 一致性规则。
- **P3**：跨 runtime relay、wake 预算、coordinator、M9 AgentPackage 带 inbox/board 引用（不带全文）。

#### 推荐

- 先做 P0 + 黑板骨架；**P1 前必须先修 MSP ambient/wake**，否则不要开 peer 消息。
- 不要让 agent 自由互聊：默认 ambient，owner 是唯一唤醒源；紧急 handoff 由 owner 转达或走预算。

#### 实现状态（2026-11-28，P0 已落地）

已实现 runtime 层（不改 mod）：

- `packages/mc/src/board.ts`：`WorkBoard`，work item（`w-1`）、状态机、assign/claim/bid、
  deps、WIP 限制、lease 过期回收、area claim（AABB 冲突检查）、原子落盘。
- `packages/mc/src/collab.ts`：`Collaboration`，agent card、leader 策略、ambient/wake 邮件、
  wake 预算、pending 队列、`ui.agent` 事件、`agent`/`work` 两个本地工具、team preamble。
- `packages/reason/src/reason.ts`：`agent.message` 处理；`wake=false` 只进 transcript，
  `wake=true` 才开新一轮。
- `packages/mc/src/session.ts`：注入 `agent`/`work` 工具、team preamble、peer 消息规则。
- `apps/runtime/src/server.ts`：`GET /api/agents`、`GET/POST /api/work`、`GET/POST /api/team`；
  `ui.agent` 写进两侧聊天历史。
- 存储：`~/.buddy/team.json`、`~/.buddy/shared/board.json`、`~/.buddy/shared/messages.jsonl`；
  agent card 在 `~/.buddy/agents/<shortId>/agent.json`。
- 测试：`packages/mc/test/collab.test.ts`（board 生命周期、WIP、area claim、leader 邮件策略、
  wake 限制、work 工具）；`packages/reason/test/reason.test.ts`（ambient 不唤醒 / leader wake 唤醒）。

当前团队（实机）：Buddy = leader，Architect = designer，Miner1/Miner2 = mining_specialist；
`team.json` 为 leader 模式、`allow_member_to_member=false`、wake 预算 12/小时。
实机验证：Buddy 用 `work.post` 建了 `w-1`（勘探开采）、`w-2`（支护运输）、`w-3`（扩建方案），
用 `agent.send(intent=assign,wake=true)` 分派；Miner1/Miner2 已 `doing`，Buddy claim 了
`a-1` 矿区。

**还没做**：mod 侧 `AGENT` 事件与跨客户端投递、MSP ambient/wake 修正、Team UI 面板、
`renew_area`/事实卡片、跨 runtime relay。P0 的邮件只在同一 runtime 内；跨客户端仍需 P1。

#### 修正（2026-11-28）：矿工对等并行，leader 给目标不给方法

实机跑了一轮后修正：

- **Miner1/Miner2 地位对等、并行**：两人同一 `role=mining_specialist`、同一组 capabilities，
  不再分“竖井/勘探”和“支护/运输”。两人各自选工作面、自己决定怎么挖。
- **leader 只给目标，不给身体级方法**：`work` 描述写目标、范围、验收、汇报格式和安全红线，
  不写矿道几何、每几格支护、铺轨坡度、分支间距。这个世界的空间/地形不保证这些方案能落地，
  写了反而误导。方法归 specialist。
- **信息隔离仍保留**：两人不直接互发消息，避免风暴；需要避让/换面由 Buddy 协调。
- 已同步：两名矿工的 `agent.json`、`persona.md`、`experience.json`，全局 `mining` 技能；
  `collab.preambleFor` 与 `session.ts` 的团队规则也改成“goal, not method”。
- 实机已给 Buddy 发纠正：把 `w-1`/`w-2` 改成对等并行目标（或取消重建），不要停两人当前动作。
- `work.update` 现在可以重写 `title`/`description`（leader 可改任意工单），这样 leader 能删掉
  路线/层位/区段细节，只留目标；当前运行的 runtime 是旧版，重启后生效。
- **出发前补给规则**：带足工具（镐/锹/剑、火把、食物、水桶）和制作工具的原料
  （木头/木棍/铁/煤）；矿石/杂物/多余物资先放箱子，留够空槽；工具耐久不足先修/换。
  已在外面的下一趟回程执行。已写入两名矿工的 persona/experience、`mining` 技能，并直接通知两人；
  Buddy 负责出发前检查和仓库/回运。

### 1.12 Architect 蓝图库（2026-11-28，B：私有优先）

**决策**：蓝图是 Architect 的个人品味，放
`~/.buddy/agents/4249ec07/blueprints/`；共享库 `~/.buddy/blueprints/` 只做回退。
查找顺序 agent-first、global fallback。

**三阶段**：

1. **初始**：想建好看的建筑就直接打印 prefab；没有合适蓝图就自由发挥。
2. **组合**：手动把 prefab 拆成部件数据集；Architect 组合 + 渲染，主人提意见后改。
3. **自由设计**：组合或不组合，自己设计造型和内饰。

**已落地**：

- 四个主人提供的 prefab 已转换到 Architect 私有库：
  `small_house` 11×10×9（440 格）、`medium_house` 21×17×19（1950）、
  `workshop` 20×12×32（1845）、`market` 9×5×8（139）。
- 运行时格式 `buddy-blueprint/1`：palette + int `layers[y][z][x]`；
  转换脚本 `scripts/blueprints/convert.py`，源文件与 JSON 都不进仓库。
- `packages/mc/src/blueprints.ts`：私有优先/共享回退；`build` 按 chunk 生成
  `buddy.shape.layer` Lua；每块 ≤2500 字符，避免 4k tool-result 裁剪。
- `blueprint` 工具只给 role=designer / capability=building_design 的 agent；
  Architect 的 persona 与 building_design 技能已写入口和四个 id。
- 1.21.1 兼容：`pale_oak_wall_sign` 映射为 `oak_wall_sign`；`*_shelf` 丢弃并在
  manifest/validation 里记录；后续 blockstate 校验仍以游戏内 `BuildResult` 为准。
- 材料：`blueprint plan` 展开 raw/craft + 建议工单；`blueprint stock` 只算背包 +
  显式传入的 `chests`，生成 Lua 盘点。**不做库存台账**：Architect 维护 `warehouse-stock`
  记忆（description 一行摘要，content 明细），memory index 每轮进入 preamble；
  需要明细时 `memory recall`。箱子坐标从记忆或现场扫描来。

---

## 2. 追加模板（以后的条目）

```
## YYYY-MM-DD — <主题>
### 做了什么
- ...
### 为什么这么定
- ...
### 还没做 / 风险
- ...
### 下一步
- ...
```

> 规则：每次实现或改变方向都追加；状态改动更新 §0 快照；不删历史，只加“→ 新状态”。
