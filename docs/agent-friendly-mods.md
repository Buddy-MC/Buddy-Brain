# 让 Agent 玩得动模组（已迁移）

这套规范现在叫 **MAPS — Mod Agent Playability Specification（模组智能体可玩性规范）**，正文、schema 与设计笔记都已移到 `Buddy-MC` 组织下：

```
F:\ScientificAndTechnological\ApplicationDesign\Project\Artifical-Intelligence-Associated-Project\Buddy-MC\MAPS\
├── README.md                     ← 定位、模型、符合级别
├── spec/
│   ├── mod-card.md               ← MAPS-0：Mod Card
│   └── playability.md            ← MAPS-1/2/3：知识、状态、动作、反馈
├── schema/modcard.schema.json    ← 名片 JSON Schema
├── examples/                     ← create / farmers-delight 示例
└── docs/agent-friendly-mods.md   ← 设计笔记（原本文）
```

参考实现仍是 [`Buddy-mod`](../../../Buddy-MC/Buddy-mod/)；本文不再在这里维护。
