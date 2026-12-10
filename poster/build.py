#!/usr/bin/env python3
"""Build Outpost Zero poster crops from the generated key-art plates.

Typography mirrors the site: Cloister Black (assets/colister.woff) for display,
Noto Sans Arabic (shaped via Raqm) for the Arabic tag, Liberation Sans for Latin
runs, plus the site's own Akrvex mark (white gradient rounded square, black A).
"""
import json
import os
import sys

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
DISPLAY = os.path.join(HERE, "colister.ttf")
AR_BOLD = "/usr/share/fonts/truetype/noto/NotoSansArabic-Bold.ttf"
AR_BLACK = "/usr/share/fonts/truetype/noto/NotoSansArabic-Black.ttf"
SANS = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"
SANS_B = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"

AMBER = (255, 176, 42)
AMBER2 = (255, 122, 26)
WHITE = (255, 255, 255)
MUTED = (186, 190, 196)
TAG_COL = (236, 240, 246)


def f(path, size, raqm=True):
    return ImageFont.truetype(
        path, size,
        layout_engine=ImageFont.Layout.RAQM if raqm else ImageFont.Layout.BASIC,
    )


def tracked(draw, xy, text, font, fill, tracking=0.0):
    """Draw text with letter-spacing; returns total width."""
    widths = [draw.textlength(ch, font=font) for ch in text]
    total = sum(widths) + tracking * max(0, len(text) - 1)
    x, y = xy
    for ch, w in zip(text, widths):
        draw.text((x, y), ch, font=font, fill=fill)
        x += w + tracking
    return total


def tracked_width(draw, text, font, tracking=0.0):
    return sum(draw.textlength(c, font=font) for c in text) + tracking * max(0, len(text) - 1)


def vignette(size, strength=0.5, inner=0.36):
    w, h = size
    sw = sh = 96
    m = Image.new("L", (sw, sh), 0)
    px = m.load()
    for y in range(sh):
        for x in range(sw):
            nx = (x / (sw - 1) - 0.5) * 2
            ny = (y / (sh - 1) - 0.5) * 2
            r = ((nx * nx + ny * ny) ** 0.5) / 1.41421
            v = max(0.0, (r - inner) / max(1e-6, 1.0 - inner))
            px[x, y] = int(255 * strength * (v ** 1.45))
    m = m.resize((w, h), Image.BICUBIC)
    return Image.new("RGB", (w, h), (0, 0, 0)), m


def vertical_shade(size, stops):
    w, h = size
    grad = Image.new("L", (1, h), 0)
    px = grad.load()
    for y in range(h):
        t = y / max(1, h - 1)
        a = 0.0
        for i in range(len(stops) - 1):
            y0, a0 = stops[i]
            y1, a1 = stops[i + 1]
            if y0 <= t <= y1:
                k = (t - y0) / max(1e-6, (y1 - y0))
                a = a0 + (a1 - a0) * k
                break
        px[0, y] = int(255 * a)
    grad = grad.resize((w, h))
    return Image.new("RGB", (w, h), (0, 0, 0)), grad


def draw_mark(layer, x, y, size, radius_frac=0.29):
    r = int(size * radius_frac)
    grad = Image.new("RGBA", (size, size), (255, 255, 255, 255))
    gp = grad.load()
    for yy in range(size):
        for xx in range(size):
            t = xx / size * 0.45 + yy / size * 0.55
            v = int(255 - 52 * t)
            gp[xx, yy] = (v, v, v, 255)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=255)
    layer.paste(grad, (x, y), mask)
    af = f(DISPLAY, int(size * 0.60), raqm=False)
    dd = ImageDraw.Draw(layer)
    bb = dd.textbbox((0, 0), "A", font=af)
    dd.text(
        (x + (size - (bb[2] - bb[0])) / 2 - bb[0], y + (size - (bb[3] - bb[1])) / 2 - bb[1]),
        "A", font=af, fill=(0, 0, 0, 255),
    )


def accent_rule(layer, x, y, w, h=3):
    d = ImageDraw.Draw(layer)
    for i in range(w):
        t = i / max(1, w - 1)
        c = tuple(int(AMBER[k] + (AMBER2[k] - AMBER[k]) * t) for k in range(3))
        d.rectangle([x + i, y, x + i, y + h - 1], fill=c + (255,))


def ar_width(draw, items, arfont, latfont):
    total = 0
    for i, item in enumerate(items):
        for text, kind in item:
            font = arfont if kind == "ar" else latfont
            total += draw.textlength(text, font=font, direction="rtl" if kind == "ar" else "ltr")
        if i < len(items) - 1:
            total += 2  # placeholder, dots added by caller
    return total


def draw_ar(draw, right_x, baseline_y, items, arfont, latfont, fill, dot_gap, dot_r, run_gap=0):
    """Draw right-to-left items; Latin runs keep their own font. Returns width used."""
    x = right_x
    start = right_x
    for i, item in enumerate(items):
        for j, (text, kind) in enumerate(item):
            if j > 0:
                x -= run_gap
            font = arfont if kind == "ar" else latfont
            if kind == "ar":
                draw.text((x, baseline_y), text, font=font, fill=fill,
                          direction="rtl", language="ar", anchor="rs")
                w = draw.textlength(text, font=font, direction="rtl")
            else:
                w = draw.textlength(text, font=font, direction="ltr")
                draw.text((x - w, baseline_y), text, font=font, fill=fill, anchor="ls")
            x -= w
        if i < len(items) - 1:
            x -= dot_gap
            cy = baseline_y - arfont.size * 0.30
            draw.ellipse([x - dot_r, cy - dot_r, x + dot_r, cy + dot_r], fill=fill)
            x -= dot_gap
    return start - x


def build(cfg):
    S = float(cfg.get("scale", 2))
    W, H = cfg["size"]
    cw, ch = int(W * S), int(H * S)
    art = Image.open(cfg["art"]).convert("RGB")

    zoom = cfg.get("zoom", 1.0)
    ar = art.width / art.height
    cr = cw / ch
    if ar > cr:
        nh = ch
        nw = int(ch * ar)
    else:
        nw = cw
        nh = int(cw / ar)
    nw, nh = int(nw * zoom), int(nh * zoom)
    art = art.resize((nw, nh), Image.LANCZOS)
    ox = int((nw - cw) * cfg.get("focus_x", 0.5))
    oy = int((nh - ch) * cfg.get("focus_y", 0.5))
    canvas = art.crop((ox, oy, ox + cw, oy + ch))

    canvas = ImageEnhance.Color(canvas).enhance(cfg.get("sat", 1.05))
    canvas = ImageEnhance.Contrast(canvas).enhance(cfg.get("con", 1.06))

    dark, vmask = vignette((cw, ch), strength=cfg.get("vignette", 0.45))
    canvas = Image.composite(dark, canvas, vmask)
    for stops in cfg.get("shades", []):
        dark2, g2 = vertical_shade((cw, ch), stops)
        canvas = Image.composite(dark2, canvas, g2)

    layer = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)

    def X(v):
        return int(round(v * S))

    L = cfg["lockup"]
    if L.get("text") is False:
        canvas = canvas.resize((W, H), Image.LANCZOS)
        canvas.save(cfg["out"], quality=cfg.get("quality", 92), method=6)
        return cfg["out"], canvas.size
    align = L.get("align", "center")
    mx = X(L["margin"])
    cx = {"center": cw // 2, "right": cw - mx, "left": mx}[align]
    y = X(L["y"])

    # ---- brand row
    msize = X(L["mark"])
    bfont = f(DISPLAY, X(L["brand_size"]), raqm=False)
    sfont = f(SANS_B, X(L["sub_size"]))
    b_txt = L.get("brand", "AKRVEX")
    b_track = X(L.get("brand_tracking", 1.2))
    b_w = tracked_width(d, b_txt, bfont, b_track)
    sub_txt = L.get("sub", "GAMES STUDIO")
    sub_track = X(L.get("sub_tracking", 2.6))
    sub_w = tracked_width(d, sub_txt, sfont, sub_track)
    gap1, gap2 = X(10), X(9)
    row_w = msize + gap1 + b_w + gap2 + sub_w
    row_x = {"center": cx - row_w / 2, "right": cx - row_w, "left": mx}[align]
    draw_mark(layer, int(row_x), int(y), msize)
    bb = d.textbbox((0, 0), b_txt, font=bfont)
    tracked(d, (row_x + msize + gap1, y + (msize - (bb[3] - bb[1])) / 2 - bb[1]), b_txt, bfont, WHITE + (255,), b_track)
    bb2 = d.textbbox((0, 0), sub_txt, font=sfont)
    tracked(d, (row_x + msize + gap1 + b_w + gap2, y + (msize - (bb2[3] - bb2[1])) / 2 - bb2[1] + X(1)),
            sub_txt, sfont, MUTED + (255,), sub_track)
    y += msize + X(L["gap_brand_title"])

    # ---- title
    tf_path = SANS_B if L.get("title_font") == "sans" else DISPLAY
    tfont = f(tf_path, X(L["title_size"]), raqm=(tf_path != DISPLAY))
    title = L["title"]
    t_track = X(L.get("title_tracking", 0))
    max_w = cw - 2 * mx
    t_w = tracked_width(d, title, tfont, t_track)
    if t_w > max_w:
        tfont = f(tf_path, int(X(L["title_size"]) * max_w / t_w), raqm=(tf_path != DISPLAY))
        t_w = tracked_width(d, title, tfont, t_track)
    tbb = d.textbbox((0, 0), title, font=tfont)
    tx = {"center": cx - t_w / 2, "right": cx - t_w, "left": mx}[align]
    tracked(d, (tx, y - tbb[1]), title, tfont, WHITE + (255,), t_track)
    y += (tbb[3] - tbb[1]) + X(L["gap_title_rule"])

    # ---- rule
    rule_w = X(L["rule"])
    rx = {"center": cx - rule_w / 2, "right": cx - rule_w, "left": mx}[align]
    accent_rule(layer, int(rx), int(y), rule_w, X(L.get("rule_h", 3)))
    y += X(L.get("rule_h", 3)) + X(L["gap_rule_tag"])

    # ---- english tag + version
    gfont = f(SANS_B, X(L["tag_size"]))
    g_track = X(L.get("tag_tracking", 2.4))
    g_txt = L["tag"]
    g_w = tracked_width(d, g_txt, gfont, g_track)
    vfont = f(SANS_B, X(L["tag_size"]))
    v_txt = L["version"]
    v_w = tracked_width(d, v_txt, vfont, X(1.8))
    vgap = X(13)
    line_w = g_w + vgap + v_w
    lx = {"center": cx - line_w / 2, "right": cx - line_w, "left": mx}[align]
    tracked(d, (lx, y), g_txt, gfont, TAG_COL + (255,), g_track)
    tracked(d, (lx + g_w + vgap, y), v_txt, vfont, AMBER + (255,), X(1.8))
    y += X(L["tag_size"]) + X(L["gap_tag_ar"])

    # ---- arabic tag
    arfont = f(AR_BOLD, X(L["ar_size"]))
    latfont = f(SANS_B, X(L["ar_size"] * 0.92))
    items = L["ar_items"]
    dot_gap = X(L["ar_size"] * 0.40)
    dot_r = max(1, int(X(L["ar_size"]) * 0.052))
    probe = ImageDraw.Draw(Image.new("RGBA", (8, 8)))
    ar_w = 0
    run_gap = X(L.get("ar_run_gap", L["ar_size"] * 0.26))
    for i, item in enumerate(items):
        for j, (text, kind) in enumerate(item):
            font = arfont if kind == "ar" else latfont
            ar_w += probe.textlength(text, font=font, direction="rtl" if kind == "ar" else "ltr")
            if j > 0:
                ar_w += run_gap
        if i < len(items) - 1:
            ar_w += 2 * dot_gap
    baseline = y + arfont.size * 0.92
    right = {"center": cx + ar_w / 2, "right": cx, "left": mx + ar_w}[align]
    draw_ar(d, right, baseline, items, arfont, latfont, AMBER + (255,), dot_gap, dot_r, run_gap)
    y += X(L["ar_size"]) + X(L.get("gap_ar_after", 0))

    # ---- optional footer
    if L.get("footer"):
        ffont = f(SANS_B, X(L["footer_size"]))
        ftrack = X(L.get("footer_tracking", 3.0))
        fw = tracked_width(d, L["footer"], ffont, ftrack)
        fx = {"center": cx - fw / 2, "right": cx - fw, "left": mx}[align]
        tracked(d, (fx, X(L["footer_y"])), L["footer"], ffont, (168, 172, 178, 255), ftrack)

    # soft shadow under all type, then the type itself
    alpha = layer.split()[3]
    shadow_a = alpha.filter(ImageFilter.GaussianBlur(X(L.get("shadow_blur", 5))))
    shadow_a = shadow_a.point(lambda v: int(v * L.get("shadow_alpha", 0.62)))
    canvas.paste(Image.new("RGB", (cw, ch), (0, 0, 0)), (0, X(L.get("shadow_dy", 2))), shadow_a)
    canvas.paste(layer, (0, 0), layer)

    canvas = canvas.resize((W, H), Image.LANCZOS)
    canvas.save(cfg["out"], quality=cfg.get("quality", 92), method=6)
    return cfg["out"], canvas.size


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as fh:
        cfg = json.load(fh)
    for job in cfg["jobs"]:
        print(build(job))
