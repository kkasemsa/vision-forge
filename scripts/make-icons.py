#!/usr/bin/env python3
"""App icon and launch image: a stack of slices on silver grey, lit blue to orange-red up to a level that shifts
from column to column, like the frames of a wavetable.
Writes icons/ and, if present, the iOS asset catalog images."""
import math
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BG = (207, 209, 211)
OFF = (169, 172, 176)
LEFT, RIGHT = (28, 111, 189), (228, 71, 43)
COLS, ROWS = 7, 11


def art(size: int, span: float) -> Image.Image:
    """A square image of `size` px with the slices occupying `span` of its width."""
    im = Image.new("RGB", (size, size), BG)
    d = ImageDraw.Draw(im)
    area = size * span
    origin = (size - area) / 2
    cw, rh = area / COLS, area / ROWS
    for c in range(COLS):
        level = round((ROWS - 1) * (0.5 + 0.42 * math.sin(c / (COLS - 1) * math.tau * 0.85 + 0.4)))
        for r in range(ROWS):
            x = origin + c * cw + cw * 0.12
            y = origin + (ROWS - 1 - r) * rh + rh * 0.2
            d.rounded_rectangle([x, y, x + cw * 0.76, y + rh * 0.6], radius=rh * 0.18, fill=tuple(round(LEFT[k] + (RIGHT[k] - LEFT[k]) * c / (COLS - 1)) for k in range(3)) if r <= level else OFF)
    return im


def main() -> None:
    icons = ROOT / "icons"
    icons.mkdir(exist_ok=True)
    master = art(1024, 0.62)
    master.resize((512, 512), Image.LANCZOS).save(icons / "icon-512.png")
    master.resize((180, 180), Image.LANCZOS).save(icons / "apple-touch-icon.png")
    assets = ROOT / "ios/App/App/Assets.xcassets"
    if assets.exists():
        master.save(assets / "AppIcon.appiconset/AppIcon-512@2x.png")
        splash = art(2732, 0.16)
        for name in ("splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"):
            splash.save(assets / "Splash.imageset" / name)
    print("icons written")


if __name__ == "__main__":
    main()
