#!/usr/bin/env python3
"""Compose a shareable PNG poster from the real UI screenshots.

No external assets: only the PNGs in this folder, Windows fonts, and the
design palette. Run from docs/gallery or pass --root.

    python docs/gallery/make-poster.py
"""

from __future__ import annotations

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

BG = (11, 17, 16)
PANEL = (15, 28, 23)
CARD = (18, 33, 27)
BORDER = (42, 74, 61)
STRONG = (49, 90, 73)
TEXT = (220, 235, 225)
MUTED = (143, 179, 163)
DIM = (95, 122, 109)
MOSS = (95, 208, 138)
MOSS_DARK = (61, 143, 104)
COPPER = (214, 163, 92)
TORCH = (242, 193, 78)
BONE = (232, 225, 208)

FONT = "C:/Windows/Fonts/msyhbd.ttc"
FONT_REG = "C:/Windows/Fonts/msyh.ttc"
MONO = "C:/Windows/Fonts/consolab.ttf"
MONO_REG = "C:/Windows/Fonts/consola.ttf"


def font(path: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path, size)


def text_width(draw: ImageDraw.ImageDraw, text: str, f: ImageFont.FreeTypeFont) -> int:
    box = draw.textbbox((0, 0), text, font=f)
    return box[2] - box[0]


def wrap(
    draw: ImageDraw.ImageDraw,
    text: str,
    f: ImageFont.FreeTypeFont,
    width: int,
) -> list[str]:
    lines: list[str] = []
    current = ""
    for ch in text:
        candidate = current + ch
        if current and text_width(draw, candidate, f) > width:
            lines.append(current)
            current = ch
        else:
            current = candidate
    if current:
        lines.append(current)
    return lines


def framed(
    canvas: Image.Image,
    image: Image.Image,
    x: int,
    y: int,
    width: int,
    border: tuple[int, int, int] = STRONG,
) -> tuple[int, int]:
    """Paste with a hard shadow, outer border, and inner dark line."""
    height = round(image.height * width / image.width)
    pic = image.resize((width, height), Image.Resampling.LANCZOS)
    draw = ImageDraw.Draw(canvas)
    draw.rectangle([x + 14, y + 14, x + width + 14, y + height + 14], fill=(0, 0, 0))
    draw.rectangle([x - 4, y - 4, x + width + 4, y + height + 4], fill=border)
    draw.rectangle([x, y, x + width, y + height], fill=(8, 17, 13))
    canvas.paste(pic, (x, y))
    draw.rectangle([x, y, x + width, y + height], outline=(8, 17, 13), width=2)
    return width, height


def caption(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    index: str,
    title: str,
    desc: str,
    max_width: int,
) -> None:
    idx_font = font(MONO, 18)
    title_font = font(MONO, 22)
    desc_font = font(FONT_REG, 19)
    draw.text((x, y), index, font=idx_font, fill=COPPER)
    draw.text((x + 52, y - 2), title, font=title_font, fill=TEXT)
    draw.text((x, y + 34), desc, font=desc_font, fill=MUTED)


def chip(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    label: str,
    value: str,
    color: tuple[int, int, int],
) -> int:
    label_font = font(MONO_REG, 17)
    value_font = font(MONO, 18)
    lw = text_width(draw, label + " ", label_font)
    vw = text_width(draw, value, value_font)
    w = lw + vw + 30
    h = 36
    draw.rectangle([x + 3, y + 3, x + w + 3, y + h + 3], fill=(0, 0, 0))
    draw.rectangle([x, y, x + w, y + h], fill=CARD, outline=BORDER, width=2)
    draw.text((x + 12, y + 7), label, font=label_font, fill=DIM)
    draw.text((x + 12 + lw, y + 6), value, font=value_font, fill=color)
    return w


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent)
    args = parser.parse_args()
    root: Path = args.root

    workspace = Image.open(root / "00-workspace.png").convert("RGB")
    chat = Image.open(root / "02-chat.png").convert("RGB")
    body = Image.open(root / "03-plan-memory.png").convert("RGB")
    plan = Image.open(root / "05-plan-memory.png").convert("RGB")
    header = Image.open(root / "04-header.png").convert("RGB")

    W, H = 1800, 3050
    canvas = Image.new("RGB", (W, H), BG)
    draw = ImageDraw.Draw(canvas)

    # Pixel/dither grid.
    for gx in range(0, W, 16):
        draw.line([(gx, 0), (gx, H)], fill=(17, 27, 23), width=1)
    for gy in range(0, H, 16):
        draw.line([(0, gy), (W, gy)], fill=(14, 23, 20), width=1)

    # Logo: four blocks.
    lx, ly, block = 100, 100, 46
    draw.rectangle([lx - 6, ly - 6, lx + block * 2 + 6, ly + block * 2 + 6], fill=(0, 0, 0))
    draw.rectangle([lx, ly, lx + block * 2, ly + block * 2], fill=(8, 17, 13), outline=MOSS, width=4)
    colors = [MOSS, MOSS_DARK, MOSS_DARK, COPPER]
    for i, color in enumerate(colors):
        bx = lx + (i % 2) * block
        by = ly + (i // 2) * block
        draw.rectangle([bx + 3, by + 3, bx + block - 3, by + block - 3], fill=color)

    draw.text((220, 94), "BUDDY", font=font(MONO, 62), fill=BONE)
    draw.text((224, 170), "同伴控制台 · SCREEN GALLERY", font=font(FONT_REG, 24), fill=DIM)

    draw.text(
        (100, 260),
        "2026-11-27  ·  NEW WORLD3  ·  REAL DEEPSEEK FLASH",
        font=font(MONO, 20),
        fill=MOSS,
    )
    draw.text((100, 300), "方块世界里的同伴控制台", font=font(FONT, 62), fill=BONE)

    lede = (
        "像素化、深色、数据密集。左边是 session 名册，中间是对话与工具回执，右边是身体状态、"
        "token、计划和记忆；截图来自真实运行的 Tauri 桌面端，连接 Minecraft 客户端与 DeepSeek。"
    )
    lede_font = font(FONT_REG, 25)
    y = 392
    for line in wrap(draw, lede, lede_font, 1580):
        draw.text((100, y), line, font=lede_font, fill=MUTED)
        y += 38

    # Chips.
    chip_y = 500
    x = 100
    items = [
        ("MINECRAFT", "1.21.1", MOSS),
        ("NEOFORGE", "21.1.248", MOSS),
        ("DEEPSEEK", "V4.1-Flash", COPPER),
        ("CACHE", "99.9%", TORCH),
        ("TAURI", "2 + React 19", MOSS),
        ("TESTS", "49 passing", MOSS),
    ]
    for label, value, color in items:
        w = chip(draw, x, chip_y, label, value, color)
        x += w + 10

    # Hero.
    hero_y = 565
    hw = 1600
    _, hh = framed(canvas, workspace, 100, hero_y, hw)
    caption(
        draw,
        100,
        hero_y + hh + 22,
        "00",
        "WORKSPACE",
        "名册 / 对话 / 身体 / 计划 / 记忆，一屏工作。",
        1600,
    )

    # Detail row.
    row_y = hero_y + hh + 160
    draw.text((100, row_y - 40), "DETAILS", font=font(MONO, 20), fill=DIM)
    chat_w = 830
    side_w = 355
    gap = 30
    _, ch = framed(canvas, chat, 100, row_y, chat_w)
    _, bh = framed(canvas, body, 100 + chat_w + gap, row_y, side_w)
    _, ph = framed(canvas, plan, 100 + chat_w + gap + side_w + gap, row_y, side_w)
    row_bottom = row_y + max(ch, bh, ph)

    caption(
        draw,
        100,
        row_y + ch + 18,
        "01",
        "CHAT",
        "流式对话、工具回执、验收数据。",
        chat_w,
    )
    caption(
        draw,
        100 + chat_w + gap,
        row_y + bh + 18,
        "02",
        "BODY / TOKENS",
        "runtime_state 与 token 账本。",
        side_w,
    )
    caption(
        draw,
        100 + chat_w + gap + side_w + gap,
        row_y + ph + 18,
        "03",
        "PLAN / MEMORY",
        "计划与记忆索引；事实和方法分开。",
        side_w,
    )

    # Control plane strip.
    strip_y = row_bottom + 130
    draw.text((100, strip_y - 34), "CONTROL PLANE", font=font(MONO, 20), fill=DIM)
    sw, sh = framed(canvas, header, 100, strip_y, 1600)
    caption(
        draw,
        100,
        strip_y + sh + 18,
        "04",
        "MSP / MODEL / CACHE",
        "真实 endpoint、模型、累计 token 与缓存命中率。",
        1600,
    )

    # Footer.
    fy = strip_y + sh + 110
    draw.line([(100, fy), (1700, fy)], fill=BORDER, width=2)
    draw.text(
        (100, fy + 18),
        "BUDDY  ·  TypeScript brain driving a Java/NeoForge body over MSP",
        font=font(FONT_REG, 20),
        fill=MUTED,
    )
    draw.text(
        (1700 - 500, fy + 18),
        "apps/desktop  ·  apps/runtime  ·  design.md",
        font=font(MONO_REG, 17),
        fill=DIM,
    )

    out = root / "buddy-gallery.png"
    canvas.save(out, "PNG", optimize=True)
    print(f"wrote {out} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
