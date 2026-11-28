#!/usr/bin/env python3
"""Actual-data probe: decompose Minecraft building samples into parts.

Reads the downloaded Hack337 blueprint JSON and .litematic files, normalizes
them to cells, and reports parts (foundation, walls, roof, eaves, windows,
doors, interior), plus per-part bounding boxes and window/eave patterns.

Data lives in a separate directory; run with -I and pass paths:
  python -I decompose.py --data <dir> --out <dir>
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, deque
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "libs"))

import litemapy  # noqa: E402


ROOF_SUFFIX = ("_stairs", "_slab")
WINDOW = {"glass", "glass_pane", "iron_bars", "tinted_glass"}
DOOR = {"_door", "_trapdoor", "_fence_gate"}
FURNITURE = {
    "bed", "chest", "furnace", "smoker", "crafting_table", "campfire",
    "lantern", "wall_torch", "torch", "sign", "wall_sign", "barrel",
    "bookshelf", "flower_pot", "anvil", "brewing_stand", "cauldron",
    "enchanting_table", "grindstone", "loom", "stonecutter", "bell",
    "redstone_wire", "lever", "button", "trapdoor",
}


def bname(state: str) -> str:
    return state.split("[", 1)[0]


def short(state: str) -> str:
    name = bname(state)
    return name.split(":", 1)[-1]


def air(state: str) -> bool:
    return state in ("", "minecraft:air", "minecraft:cave_air", "minecraft:void_air")


def is_roof(state: str) -> bool:
    n = short(state)
    return n.endswith(ROOF_SUFFIX) or n in ("oak_stairs", "spruce_stairs", "birch_stairs",
                                            "cobblestone_stairs", "stone_brick_stairs")


def is_window(state: str) -> bool:
    return short(state) in WINDOW


def is_door(state: str) -> bool:
    n = short(state)
    return any(n.endswith(s) for s in DOOR)


def is_furniture(state: str) -> bool:
    n = short(state)
    return any(n == f or n.endswith("_" + f) for f in FURNITURE)


def is_ground(state: str) -> bool:
    n = short(state)
    return n in {"grass_block", "dirt", "coarse_dirt", "stone", "cobblestone",
                 "gravel", "sand", "snow_block", "podzol", "moss_block"}


def load_blueprint(path: Path):
    doc = json.loads(path.read_text(encoding="utf-8"))
    w, h, d = doc["size"]
    pal = doc["palette"]
    cells = {}
    for y, layer in enumerate(doc["layers"]):
        for z, row in enumerate(layer):
            for x, ch in enumerate(row):
                block = pal.get(ch)
                if block:
                    cells[(x, y, z)] = block
    return cells, (w, h, d), {"format": "blueprint-json", "palette": len(pal), "air": "."}


def load_litematic(path: Path):
    schem = litemapy.Schematic.load(str(path))
    cells = {}
    dims = (0, 0, 0)
    palette = 0
    for region in schem.regions.values():
        dims = (abs(region.width), abs(region.height), abs(region.length))
        palette = max(palette, len(region.palette))
        for pos in region.allblockpos():
            state = str(region[pos])
            if not air(state):
                cells[pos] = state
    return cells, dims, {
        "format": "litematic",
        "palette": palette,
        "minecraft_data_version": str(schem.mc_version),
    }


def components(points):
    """3D connected components over a set of (x,y,z)."""
    left = set(points)
    out = []
    while left:
        seed = left.pop()
        comp = {seed}
        q = deque([seed])
        while q:
            x, y, z = q.popleft()
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for dz in (-1, 0, 1):
                        if dx == dy == dz == 0:
                            continue
                        p = (x + dx, y + dy, z + dz)
                        if p in left:
                            left.remove(p)
                            comp.add(p)
                            q.append(p)
        out.append(comp)
    return out


def bbox(points):
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    zs = [p[2] for p in points]
    return [min(xs), min(ys), min(zs), max(xs), max(ys), max(zs)]


def material_counts(cells, points):
    c = Counter(short(cells[p]) for p in points)
    return dict(c.most_common(12))


def analyze(name, cells, dims, meta):
    solid = {p: s for p, s in cells.items() if not air(s)}
    ys = sorted({p[1] for p in solid})
    if not ys:
        return {"sample": name, "error": "no solid cells", **meta}
    ymin, ymax = ys[0], ys[-1]

    # Wall candidates: solid blocks that are not roof courses, furniture or plants.
    def wallish(state: str) -> bool:
        n = short(state)
        if is_roof(state) or is_furniture(state):
            return False
        return n not in {
            "short_grass", "grass", "fern", "large_fern", "vine", "oak_leaves",
            "spruce_leaves", "birch_leaves", "red_carpet", "poppy", "dandelion",
            "oxeye_daisy", "torch", "wall_torch", "lantern", "snow",
        }

    wallish_pts = {p for p, s in solid.items() if wallish(s)}
    xs = [p[0] for p in wallish_pts] or [0]
    zs = [p[2] for p in wallish_pts] or [0]
    xmin, xmax, zmin, zmax = min(xs), max(xs), min(zs), max(zs)

    # Wall top: the highest y whose ring (x or z on the outer bounds) has at least 4 wall cells.
    wall_top = ymin
    for y in sorted({p[1] for p in wallish_pts}):
        ring = {p for p in wallish_pts if p[1] == y
                and (p[0] in (xmin, xmax) or p[2] in (zmin, zmax))}
        if len(ring) >= 4:
            wall_top = y

    wall_pts = {p for p in wallish_pts if p[1] <= wall_top}
    roof_pts = {p for p, s in solid.items() if is_roof(s) and p[1] > wall_top}
    if not roof_pts:  # flat / no roof above the walls: keep stair/slab detail as roof material
        roof_pts = {p for p, s in solid.items() if is_roof(s)}
    roof_ys = sorted({p[1] for p in roof_pts}) if roof_pts else []
    roof_base = roof_ys[0] if roof_ys else ymax

    # wall footprint: x/z extents of the wall cells at the highest wall course
    at_top = {p for p in wall_pts if p[1] == wall_top}
    fp = bbox(at_top) if at_top else [xmin, wall_top, zmin, xmax, wall_top, zmax]
    fx0, fz0, fx1, fz1 = fp[0], fp[2], fp[3], fp[5]

    # eaves: roof cells at the first roof course that overhang the wall footprint
    eave_pts = set()
    if roof_pts:
        first = {p for p in roof_pts if p[1] == roof_base}
        eave_pts = {p for p in first if not (fx0 <= p[0] <= fx1 and fz0 <= p[2] <= fz1)}

    # windows: glass components, with the wall cells around them
    window_pts = {p for p, s in solid.items() if is_window(s)}
    windows = []
    for comp in components(window_pts):
        windows.append({
            "bbox": bbox(comp),
            "cells": len(comp),
            "blocks": material_counts(solid, comp),
        })

    # doors/trapdoors
    door_pts = {p for p, s in solid.items() if is_door(s)}
    doors = []
    for comp in components(door_pts):
        doors.append({
            "bbox": bbox(comp),
            "cells": len(comp),
            "blocks": material_counts(solid, comp),
        })

    # foundation: bottom two solid layers
    foundation = {p for p, s in solid.items() if p[1] <= ymin + 1}
    furniture = {p for p, s in solid.items() if is_furniture(s)}

    # roof pitch/shape: roof cells per y and the x/z extents per roof course
    roof_layers = []
    for y in roof_ys:
        layer = {p for p in roof_pts if p[1] == y}
        x0, _, z0, x1, _, z1 = bbox(layer)
        roof_layers.append({"y": y, "cells": len(layer), "extent": [x0, z0, x1, z1],
                            "blocks": material_counts(solid, layer)})

    return {
        "sample": name,
        **meta,
        "size": list(dims),
        "solid_cells": len(solid),
        "y_range": [ymin, ymax],
        "palette_size": meta.get("palette"),
        "parts": {
            "foundation": {
                "bbox": bbox(foundation),
                "cells": len(foundation),
                "blocks": material_counts(solid, foundation),
            },
            "walls": {
                "bbox": bbox(wall_pts) if wall_pts else None,
                "cells": len(wall_pts),
                "top_course": wall_top,
                "footprint": fp,
                "blocks": material_counts(solid, wall_pts),
            },
            "roof": {
                "bbox": bbox(roof_pts) if roof_pts else None,
                "cells": len(roof_pts),
                "base_y": roof_base,
                "layers": roof_layers,
                "blocks": material_counts(solid, roof_pts),
            },
            "eaves": {
                "cells": len(eave_pts),
                "bbox": bbox(eave_pts) if eave_pts else None,
                "overhang_x": max(0, min(fx0 - min((p[0] for p in eave_pts), default=fx0),
                                         max((p[0] for p in eave_pts), default=fx1) - fx1)) if eave_pts else 0,
                "blocks": material_counts(solid, eave_pts),
            },
            "windows": windows,
            "doors": doors,
            "interior": {
                "cells": len(furniture),
                "bbox": bbox(furniture) if furniture else None,
                "blocks": material_counts(solid, furniture),
            },
        },
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    data = Path(args.data)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    samples = []
    for path in sorted(data.glob("blueprints/*.json")):
        if path.name == "schematics_mapping.json":
            continue
        try:
            cells, dims, meta = load_blueprint(path)
        except Exception as exc:  # noqa: BLE001
            samples.append({"sample": path.stem, "error": f"blueprint: {exc}"})
            continue
        samples.append(analyze(path.stem, cells, dims, meta))
    for path in sorted(data.glob("schematics/*.litematic")):
        try:
            cells, dims, meta = load_litematic(path)
        except Exception as exc:  # noqa: BLE001
            samples.append({"sample": path.stem, "error": f"litematic: {exc}"})
            continue
        samples.append(analyze(path.stem, cells, dims, meta))

    (out / "samples.json").write_text(
        json.dumps(samples, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    lines = ["# Building decomposition — actual samples", ""]
    for s in samples:
        if s.get("error"):
            lines += [f"## {s['sample']}", f"- error: {s['error']}", ""]
            continue
        p = s["parts"]
        lines += [
            f"## {s['sample']}",
            f"- format: {s['format']} · palette {s['palette_size']} · "
            f"size {s['size']} · solid {s['solid_cells']} · y {s['y_range']}",
            f"- foundation: {p['foundation']['cells']} cells · {p['foundation']['blocks']}",
            f"- walls: {p['walls']['cells']} cells · top y {p['walls']['top_course']} · "
            f"footprint {p['walls']['footprint']}",
            f"- roof: {p['roof']['cells']} cells · base y {p['roof']['base_y']} · "
            f"{p['roof']['blocks']}",
        ]
        for layer in p["roof"]["layers"][:8]:
            lines.append(f"  - roof y {layer['y']}: {layer['cells']} cells · {layer['extent']}")
        lines += [
            f"- eaves: {p['eaves']['cells']} cells · {p['eaves']['blocks']}",
            f"- windows: {len(p['windows'])} component(s)",
        ]
        for w in p["windows"]:
            lines.append(f"  - bbox {w['bbox']} · {w['cells']} cells · {w['blocks']}")
        lines.append(f"- doors: {len(p['doors'])} component(s)")
        for d in p["doors"]:
            lines.append(f"  - bbox {d['bbox']} · {d['cells']} cells · {d['blocks']}")
        lines += [
            f"- interior: {p['interior']['cells']} cells · {p['interior']['blocks']}",
            "",
        ]
    (out / "report.md").write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {out/'samples.json'} and {out/'report.md'} ({len(samples)} samples)")


if __name__ == "__main__":
    main()
