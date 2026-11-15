"""Tenor artwork: the app icon and the README banner, drawn from a real-looking volatility surface.

    .venv/bin/python tools/art.py icon out.png        # 1024 px icon (make_app.py calls draw_icon)
    .venv/bin/python tools/art.py banner out.png shot.png
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

BLUE, VIOLET, CYAN, AMBER = (79, 140, 255), (167, 139, 250), (79, 195, 217), (227, 179, 65)


def _mix(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def _iv(x: float, t: float) -> float:
    """A volatility surface: a smile with put skew that is steep at the front and flattens with time."""
    return 0.16 + (0.20 - 0.10 * t) * x * x - 0.06 * x * (1 - 0.6 * t) + 0.035 * (1 - t) ** 2


def _cmap(v: float):
    """Height colour: deep blue → blue → violet → magenta at the wings."""
    stops = [(0.0, (30, 60, 160)), (0.35, BLUE), (0.7, VIOLET), (1.0, (236, 120, 200))]
    v = max(0.0, min(1.0, v))
    for (a, ca), (b, cb) in zip(stops, stops[1:]):
        if v <= b:
            return _mix(ca, cb, (v - a) / (b - a))
    return stops[-1][1]


def surface(draw: ImageDraw.ImageDraw, box, w: int, nx: int = 22, nt: int = 13, glow: bool = False):
    """Shaded surface with a wireframe in a 3/4 view inside box = (x0, y0, x1, y1)."""
    x0, y0, x1, y1 = box
    W, H = x1 - x0, y1 - y0
    zlo, zhi = _iv(0.15, 1), _iv(-1, 0)

    def P(x, t):                      # x in [-1, 1] moneyness, t in [0, 1] expiry (0 = front)
        z = _iv(x, t)
        px = x0 + W * (0.5 + 0.36 * x + 0.16 * (t - 0.5))
        py = y0 + H * (0.80 - 0.34 * t - 1.9 * (z - 0.15))
        return px, py

    xs = [-1 + 2 * i / nx for i in range(nx + 1)]
    ts = [j / (nt - 1) for j in range(nt)]
    for j in range(nt - 2, -1, -1):  # back to front so nearer faces cover farther ones
        for i in range(nx):
            q = [P(xs[i], ts[j]), P(xs[i + 1], ts[j]), P(xs[i + 1], ts[j + 1]), P(xs[i], ts[j + 1])]
            z = (_iv(xs[i], ts[j]) + _iv(xs[i + 1], ts[j + 1])) / 2
            shade = 0.55 + 0.45 * (1 - ts[j])          # farther expiries recede into the dark
            c = tuple(int(v * shade) for v in _cmap(((z - zlo) / (zhi - zlo)) ** 0.7))
            draw.polygon(q, fill=c + (170,))
    for t in ts:
        draw.line([P(-1 + 2 * i / (nx * 4), t) for i in range(nx * 4 + 1)], fill=(220, 230, 255, 120), width=w, joint="curve")
    for x in xs:
        draw.line([P(x, j / 40) for j in range(41)], fill=(220, 230, 255, 70), width=max(1, w - 1), joint="curve")
    draw.line([P(0, j / 40) for j in range(41)], fill=AMBER + (255,), width=int(w * 2.2), joint="curve")
    fx, fy = P(0, 0)
    r = w * 3.2
    draw.ellipse([fx - r, fy - r, fx + r, fy + r], fill=AMBER + (255,))
    return P


def _glow(layer: Image.Image, r: float) -> Image.Image:
    g = layer.filter(ImageFilter.GaussianBlur(r))
    return Image.alpha_composite(g, Image.alpha_composite(g, layer))


def draw_icon(path, size: int = 1024) -> None:
    S = size * 2                                                  # supersample
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    m = int(S * 0.1)                                              # macOS icon grid margin
    tile = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    # vertical graphite gradient
    grad = Image.new("RGBA", (S, S))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        t = y / S
        gd.line([(0, y), (S, y)], fill=_mix((44, 46, 58), (12, 12, 16), t ** 0.8) + (255,))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([m, m, S - m, S - m], radius=int(S * 0.185), fill=255)
    tile.paste(grad, (0, 0), mask)
    # soft blue bloom behind the surface
    bloom = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(bloom).ellipse([S * .22, S * .30, S * .78, S * .80], fill=BLUE + (70,))
    bloom = bloom.filter(ImageFilter.GaussianBlur(S * .08))
    tile = Image.alpha_composite(tile, Image.composite(bloom, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))
    # the surface
    lay = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    surface(ImageDraw.Draw(lay), (int(S * .14), int(S * .16), int(S * .86), int(S * .86)), max(3, int(S * .0045)), nx=16, nt=10)
    lay = _glow(lay, S * .006)
    lay.putalpha(ImageChops.multiply(lay.getchannel("A"), mask))
    tile = Image.alpha_composite(tile, lay)
    # glass highlight on the top edge and a hairline rim
    hi = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hi)
    hd.rounded_rectangle([m, m, S - m, S - m], radius=int(S * 0.185), outline=(255, 255, 255, 38), width=int(S * .004))
    sheen = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(sheen).ellipse([-S * .1, -S * .75, S * 1.1, S * .38], fill=(255, 255, 255, 16))
    sheen = sheen.filter(ImageFilter.GaussianBlur(S * .03))
    sheen.putalpha(ImageChops.multiply(sheen.getchannel("A"), mask))
    tile = Image.alpha_composite(Image.alpha_composite(tile, sheen), hi)
    # drop shadow like the system icons
    sh = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([m, m + S * .012, S - m, S - m + S * .012], radius=int(S * 0.185), fill=(0, 0, 0, 120))
    sh = sh.filter(ImageFilter.GaussianBlur(S * .012))
    img = Image.alpha_composite(img, sh)
    img = Image.alpha_composite(img, tile)
    img.resize((size, size), Image.LANCZOS).save(path)


def _font(size, bold=False):
    for p in (["/System/Library/Fonts/SFNS.ttf"] if not bold else []) + ["/System/Library/Fonts/SFNS.ttf", "/System/Library/Fonts/Helvetica.ttc"]:
        try:
            f = ImageFont.truetype(p, size)
            if bold:
                try:
                    f.set_variation_by_name("Bold")
                except Exception:
                    pass
            return f
        except Exception:
            continue
    return ImageFont.load_default()


def _mono(size):
    for p in ("/System/Library/Fonts/SFNSMono.ttf", "/System/Library/Fonts/Menlo.ttc"):
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            continue
    return ImageFont.load_default()


def draw_banner(path, shot: str | None = None, W: int = 2560, H: int = 1280) -> None:
    img = Image.new("RGBA", (W, H))
    d = ImageDraw.Draw(img)
    for y in range(H):
        d.line([(0, y), (W, y)], fill=_mix((22, 23, 30), (12, 12, 15), y / H) + (255,))
    ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    grid = ImageDraw.Draw(ov)
    for x in range(0, W, 64):
        grid.line([(x, 0), (x, H)], fill=(255, 255, 255, 6))
    for y in range(0, H, 64):
        grid.line([(0, y), (W, y)], fill=(255, 255, 255, 6))
    img = Image.alpha_composite(img, ov)
    bloom = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(bloom).ellipse([-300, 300, 1300, 1500], fill=BLUE + (60,))
    img = Image.alpha_composite(img, bloom.filter(ImageFilter.GaussianBlur(220)))
    lay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    surface(ImageDraw.Draw(lay), (-60, 760, 1160, 1420), 3, nx=24, nt=12)
    img = Image.alpha_composite(img, _glow(lay, 5))
    # icon + wordmark + tagline
    icon = Image.open(path.parent / "icon.png").convert("RGBA").resize((220, 220), Image.LANCZOS) if (path.parent / "icon.png").exists() else None
    d = ImageDraw.Draw(img)
    if icon:
        img.alpha_composite(icon, (150, 150))
    d.text((390, 168), "Tenor", font=_font(150, True), fill=(236, 236, 240, 255))
    d.text((396, 340), "OPTIONS DATA · CHAIN · SURFACE", font=_mono(34), fill=AMBER + (255,))
    d.text((160, 450), "Every option chain fitted to its own\nvolatility smile. Ranked hourly,\nscored weekly. A terminal for Mac.", font=_font(44), fill=(170, 170, 180, 255), spacing=16)
    pills = ["Black-76 · parity forwards", "Leave-one-out smile fit", "Strategy builder", "Paper book", "Implied distributions"]
    pl = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(pl)
    x, y = 160, 690
    for p in pills:
        w = d.textlength(p, font=_mono(26)) + 40
        if x + w > 1100:
            x, y = 160, y + 66
        d.rounded_rectangle([x, y, x + w, y + 48], radius=10, fill=(255, 255, 255, 14), outline=(255, 255, 255, 34), width=2)
        d.text((x + 20, y + 9), p, font=_mono(26), fill=(200, 200, 210, 255))
        x += w + 14
    img = Image.alpha_composite(img, pl)
    if shot:
        s = Image.open(shot).convert("RGBA")
        sw = 1340
        s = s.resize((sw, int(s.height * sw / s.width)), Image.LANCZOS)
        r = Image.new("L", s.size, 0)
        ImageDraw.Draw(r).rounded_rectangle([0, 0, s.width - 1, s.height - 1], radius=22, fill=255)
        sh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        ox, oy = W - sw - 80, (H - int(s.height)) // 2 if False else 200
        ImageDraw.Draw(sh).rounded_rectangle([ox - 10, oy + 20, ox + sw + 10, oy + s.height + 40], radius=30, fill=(0, 0, 0, 170))
        img = Image.alpha_composite(img, sh.filter(ImageFilter.GaussianBlur(40)))
        img.paste(s, (ox, oy), r)
        ImageDraw.Draw(img).rounded_rectangle([ox, oy, ox + sw - 1, oy + s.height - 1], radius=22, outline=(255, 255, 255, 40), width=2)
    img.convert("RGB").save(path)


if __name__ == "__main__":
    kind, out = sys.argv[1], Path(sys.argv[2])
    if kind == "icon":
        draw_icon(out)
    else:
        draw_banner(out, sys.argv[3] if len(sys.argv) > 3 else None)
