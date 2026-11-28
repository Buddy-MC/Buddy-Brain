# 建筑组合过程示例（composition traces）

> 这些不是最终蓝图，而是**组合过程**的教学样例：为什么选这个部件、接口怎么对、缺的缝用什么适配件、
> 哪些方案被否掉、校验怎么过。模型读 1–2 个就能理解“组合”的语义；组合器/校验器负责执行。

## 文件

- [`snowy-cottage-9x7.md`](snowy-cottage-9x7.md) — 雪原单层小屋：勒脚/陡坡/小窗/烟囱收边。
- [`plains-farmhouse-l-2f.md`](plains-farmhouse-l-2f.md) — 平原 L 形两层农舍：楼层带/门廊/L 形天沟。
- [`counterexample-window-bay-mismatch.md`](counterexample-window-bay-mismatch.md) — 反例：窗与 bay 不匹配、
  宽厅大双坡、烟囱/门廊接缝。

同一份文件也放在:

- 活技能：`~/.buddy/skills/building_design/references/examples/`（Architect 通过 `skill` 工具读取）；
- 模组源：`buddy/common/src/main/resources/buddy/skills/buddy/building_design/references/examples/`。

## 格式

每个 trace：

1. 场景（群系/场地/主人/预算）；
2. Spec（footprint/层数/部件/参数/材质）；
3. 组合过程（骨架 → bay → 门窗 → 楼层 → 檐 → 屋顶 → 烟囱/门廊 → 适配件）；
4. 接口/适配件实际用法（表格）；
5. 校验（支撑/可走/屋顶闭合/材料/保护区）；
6. 被否掉的方案与原因；
7. 经验（可写入 experience）。

## 模型怎么用

- 先读 `building_design` 的 “Worked composition traces” 索引，按场地/风格选 1 个；
- `skill("building_design", "references/examples/...")` 读取全文；
- 产出 **spec**（不是逐格），由 composer 展开；失败按校验报告的“接口-原因”改 spec。

## Token / 许可

- 单篇 ≤ 4k 字符（工具结果裁剪上限），一次只读 1–2 篇；
- 内容为原创整理，不含 Mojang 素材；引用知识不需随包分发原版文件。
