#!/usr/bin/env python3
"""Generate a clean 1920x1080 painterly evergreen forest wallpaper with autumn canopy and diagonal sunlight."""

import math
import random
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

W, H = 1920, 1080


def lerp_color(c1, c2, t):
    t = max(0.0, min(1.0, t))
    return tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))


def draw_pine(draw, x, base_y, height, width, color, rng):
    tiers = rng.randint(6, 9)
    trunk_w = max(2, int(width * 0.08))
    draw.rectangle([x - trunk_w // 2, base_y - int(height * 0.25), x + trunk_w // 2, base_y], fill=color)
    for i in range(tiers):
        frac = i / tiers
        ty = base_y - height * (0.14 + 0.86 * frac)
        th = height * (0.30 - 0.14 * frac)
        tw = width * (1.0 - 0.72 * frac) * rng.uniform(0.92, 1.08)
        pts = [
            (x, ty - th),
            (x - tw * 0.52, ty),
            (x - tw * 0.18, ty - th * 0.15),
            (x, ty + th * 0.05),
            (x + tw * 0.18, ty - th * 0.15),
            (x + tw * 0.52, ty),
        ]
        draw.polygon(pts, fill=color)


def main():
    out_path = Path(__file__).resolve().parent.parent / "assets" / "forest-wallpaper.jpg"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    rng = random.Random(42)

    # 1. Base atmospheric gradient (deep teal top -> misty sage center -> dark teal bottom)
    img = Image.new("RGB", (W, H))
    px = img.load()
    for y in range(H):
        ny = y / H
        if ny < 0.45:
            c = lerp_color((6, 22, 20), (18, 56, 48), ny / 0.45)
        elif ny < 0.78:
            c = lerp_color((18, 56, 48), (64, 124, 92), (ny - 0.45) / 0.33)
        else:
            c = lerp_color((64, 124, 92), (8, 26, 22), (ny - 0.78) / 0.22)
        for x in range(W):
            px[x, y] = c

    # 2. Warm autumn foliage clusters in upper canopy
    canopy = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    cd = ImageDraw.Draw(canopy)
    autumn_colors = [
        (194, 78, 34, 150),
        (217, 119, 36, 140),
        (166, 46, 36, 145),
        (234, 168, 56, 125),
        (30, 74, 58, 170),
    ]
    for _ in range(160):
        cx = rng.randint(80, W - 80)
        cy = rng.randint(40, int(H * 0.52))
        # Leave center-top slightly darker behind the clock for legibility
        if 640 < cx < 1280 and cy < 260 and rng.random() < 0.65:
            continue
        r = rng.randint(24, 72)
        col = rng.choice(autumn_colors)
        cd.ellipse([cx - r, cy - r * 0.7, cx + r, cy + r * 0.7], fill=col)
    canopy = canopy.filter(ImageFilter.GaussianBlur(14))
    img = Image.alpha_composite(img.convert("RGBA"), canopy).convert("RGB")

    # 3. Far misty pines
    far_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    fd = ImageDraw.Draw(far_layer)
    for x in range(-40, W + 60, 48):
        jx = x + rng.randint(-18, 18)
        h = rng.randint(360, 620)
        w = rng.randint(110, 170)
        fd_col = (14, 48, 40, 210)
        draw_pine(fd, jx, int(H * 0.88), h, w, fd_col, rng)
    far_layer = far_layer.filter(ImageFilter.GaussianBlur(3.5))
    img = Image.alpha_composite(img.convert("RGBA"), far_layer)

    # 4. Diagonal sunlight shafts & pale green mist clearing in lower center
    sun_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sun_layer)
    beams = [
        [(360, 0), (620, 0), (1260, H), (880, H), (255, 250, 210, 38)],
        [(540, 0), (760, 0), (1380, H), (1050, H), (185, 246, 208, 46)],
        [(200, 0), (380, 0), (960, H), (680, H), (220, 252, 224, 30)],
        [(740, 0), (920, 0), (1540, H), (1280, H), (167, 243, 208, 28)],
    ]
    for p1, p2, p3, p4, col in beams:
        sd.polygon([p1, p2, p3, p4], fill=col)

    # Glowing sunlit mist clearing in lower center
    for r, alpha in [(520, 22), (380, 32), (240, 40)]:
        sd.ellipse(
            [W // 2 - r * 1.35, int(H * 0.72) - r * 0.75, W // 2 + r * 1.35, int(H * 0.72) + r * 0.75],
            fill=(198, 247, 210, alpha),
        )
    sun_layer = sun_layer.filter(ImageFilter.GaussianBlur(42))
    img = Image.alpha_composite(img, sun_layer)

    # 5. Midground & foreground dark evergreen pines framing left and right (keeping lower-center open)
    mid_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    md = ImageDraw.Draw(mid_layer)
    for x in range(-30, W + 40, 62):
        jx = x + rng.randint(-20, 20)
        # Keep center clearing open
        if 760 < jx < 1180:
            h = rng.randint(180, 310)
            col = (12, 42, 34, 180)
        else:
            h = rng.randint(420, 740)
            col = (7, 26, 22, 240)
        w = rng.randint(130, 210)
        draw_pine(md, jx, H + 20, h, w, col, rng)
    mid_layer = mid_layer.filter(ImageFilter.GaussianBlur(1.2))
    img = Image.alpha_composite(img, mid_layer)

    # 6. Subtle dark vignette at edges so widgets & left rail pop cleanly
    vig = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    vd = ImageDraw.Draw(vig)
    vd.rectangle([0, 0, 440, H], fill=(4, 12, 10, 85))
    vd.rectangle([W - 440, 0, W, H], fill=(4, 12, 10, 85))
    vd.rectangle([0, 0, W, 220], fill=(4, 12, 10, 60))
    vig = vig.filter(ImageFilter.GaussianBlur(60))
    img = Image.alpha_composite(img, vig).convert("RGB")

    img.save(out_path, quality=94)
    print(f"Generated wallpaper: {out_path}")


if __name__ == "__main__":
    main()
