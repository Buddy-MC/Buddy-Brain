#!/usr/bin/env python3
"""Convert a .litematic / .schem into Buddy's buddy-blueprint/1 JSON.

Data files are untrusted: run with `python -I` and pass paths explicitly.
The script only reads them and writes a normalized package.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "building-samples" / "libs"))

import litemapy  # noqa: E402
import nbtlib  # noqa: E402

AIR = {"minecraft:air", "minecraft:cave_air", "minecraft:void_air"}
# Blocks introduced after 1.21.1; keep them in the palette but flag them.
SUSPECT_PREFIXES = (
    "minecraft:pale_oak_",
    "minecraft:creaking_",
    "minecraft:resin_",
    "minecraft:copper_golem_",
    "minecraft:copper_chest",
    "minecraft:copper_lantern",
    "minecraft:copper_torch",
    "minecraft:wildflowers",
    "minecraft:leaf_litter",
    "minecraft:firefly_bush",
    "minecraft:cactus_flower",
    "minecraft:dried_ghast",
    "minecraft:spruce_shelf",
    "minecraft:oak_shelf",
    "minecraft:birch_shelf",
    "minecraft:jungle_shelf",
    "minecraft:acacia_shelf",
    "minecraft:dark_oak_shelf",
    "minecraft:mangrove_shelf",
    "minecraft:cherry_shelf",
    "minecraft:bamboo_shelf",
    "minecraft:crimson_shelf",
    "minecraft:warped_shelf",
    "minecraft:test_",
    "minecraft:__",
)


def as_int(value) -> int | str:
    try:
        return int(value)
    except (TypeError, ValueError):
        return str(value)


def vars_from_bytes(raw) -> list[int]:
    out: list[int] = []
    value = 0
    shift = 0
    for b in bytes(raw):
        value |= (b & 0x7F) << shift
        if b & 0x80:
            shift += 7
        else:
            out.append(value)
            value = 0
            shift = 0
    if shift:
        raise ValueError("truncated varint")
    return out


def load_litematic(path: Path):
    schem = litemapy.Schematic.load(str(path))
    cells: dict[tuple[int, int, int], str] = {}
    for region in schem.regions.values():
        for pos in region.allblockpos():
            state = str(region[pos])
            if state not in AIR:
                cells[pos] = state
    if not cells:
        raise ValueError("litematic has no solid blocks")
    xs = [p[0] for p in cells]
    ys = [p[1] for p in cells]
    zs = [p[2] for p in cells]
    x0, z0, y0 = min(xs), min(zs), min(ys)
    w = max(xs) - x0 + 1
    d = max(zs) - z0 + 1
    h = max(ys) - y0 + 1
    return (
        {(x - x0, y - y0, z - z0): state for (x, y, z), state in cells.items()},
        (w, h, d),
        as_int(schem.mc_version),
    )


def load_schem(path: Path):
    nbt = nbtlib.load(str(path))
    root = nbt.get("Schematic", nbt)
    w = int(root["Width"])
    h = int(root["Height"])
    length = int(root["Length"])
    palette_tag = root.get("Palette")
    data_tag = root.get("BlockData")
    if palette_tag is None and "Blocks" in root:
        blocks = root["Blocks"]
        palette_tag = blocks["Palette"]
        data_tag = blocks["Data"]
    if palette_tag is None or data_tag is None:
        raise ValueError("schem has no Palette/BlockData")
    by_id: dict[int, str] = {}
    for state, idx in palette_tag.items():
        by_id[int(idx)] = str(state)
    ids = vars_from_bytes(data_tag)
    cells: dict[tuple[int, int, int], str] = {}
    for i, pid in enumerate(ids):
        state = by_id.get(pid, "minecraft:air")
        if state in AIR:
            continue
        x = i % w
        z = (i // w) % length
        y = i // (w * length)
        cells[(x, y, z)] = state
    if not cells:
        raise ValueError("schem has no solid blocks")
    return cells, (w, h, length), as_int(root.get("DataVersion", ""))



def normalize_state(state: str) -> tuple[str, str | None]:
    """Map/drop blocks that do not exist in 1.21.1; never fail silently."""
    base = state.split("[", 1)[0]
    rest = state[len(base):]
    if base == "minecraft:pale_oak_wall_sign":
        return "minecraft:oak_wall_sign" + rest, "remapped"
    if base.endswith("_shelf") and base not in (
        "minecraft:bookshelf",
        "minecraft:chiseled_bookshelf",
    ):
        return "minecraft:air", "dropped"
    return state, None

def build_package(
    cells: dict[tuple[int, int, int], str],
    size: tuple[int, int, int],
    mc_version: str,
    *,
    ident: str,
    name: str,
    source: Path,
    format_name: str,
) -> tuple[dict, dict]:
    normalized: dict[tuple[int, int, int], str] = {}
    remapped: dict[str, str] = {}
    dropped: dict[str, int] = {}
    for pos, state in cells.items():
        nxt, action = normalize_state(state)
        if nxt in AIR:
            dropped[state] = dropped.get(state, 0) + 1
            continue
        normalized[pos] = nxt
        if action == "remapped":
            remapped[state] = nxt
    cells = normalized
    w, h, d = size
    palette = ["minecraft:air"]
    index = {"minecraft:air": 0}
    for state in sorted({s for s in cells.values()}):
        if state not in index:
            index[state] = len(palette)
            palette.append(state)
    layers = [
        [[0 for _ in range(w)] for _ in range(d)]
        for _ in range(h)
    ]
    for (x, y, z), state in cells.items():
        layers[y][z][x] = index[state]
    materials: dict[str, int] = {}
    for state in cells.values():
        block = state.split("[", 1)[0]
        materials[block] = materials.get(block, 0) + 1
    suspects = sorted(
        {s.split("[", 1)[0] for s in palette if s.startswith(SUSPECT_PREFIXES)}
    )
    doc = {
        "format": "buddy-blueprint/1",
        "id": ident,
        "name": name,
        "size": [w, h, d],
        "origin": "min_corner_ground",
        "front": "+z",
        "palette": palette,
        "layers": layers,
        "materials": materials,
        "provenance": {
            "source": "user-provided",
            "file": source.name,
            "format": format_name,
            "mc_version": mc_version,
            "converted_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        },
        "validation": {
            "solid": len(cells),
            "palette": len(palette),
            "suspect_blocks": suspects,
            "remapped": remapped,
            "dropped": dropped,
            "blockstates_ok": None,
        },
    }
    manifest = {
        "id": ident,
        "name": name,
        "size": [w, h, d],
        "solid": len(cells),
        "source": source.name,
        "format": format_name,
        "mc_version": mc_version,
        "suspect_blocks": suspects,
    }
    return doc, manifest


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--id", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    source = Path(args.src)
    out = Path(args.out) / args.id
    out.mkdir(parents=True, exist_ok=True)
    if source.suffix.lower() == ".litematic":
        cells, size, mc = load_litematic(source)
        fmt = "litematic"
    elif source.suffix.lower() == ".schem":
        cells, size, mc = load_schem(source)
        fmt = "schem"
    else:
        raise SystemExit(f"unsupported source: {source.suffix}")
    doc, manifest = build_package(
        cells, size, mc, ident=args.id, name=args.name, source=source, format_name=fmt
    )
    (out / "blueprint.json").write_text(
        json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    (out / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    shutil.copy2(source, out / f"source{source.suffix.lower()}")
    print(f"{args.id}: {size[0]}x{size[1]}x{size[2]} solid={len(cells)} "
          f"palette={len(doc['palette'])} suspects={len(manifest['suspect_blocks'])} -> {out}")


if __name__ == "__main__":
    main()
