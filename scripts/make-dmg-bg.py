"""Draws the DMG installer window background (cream film-strip, pixel cat walking to Applications).

    python3 scripts/make-dmg-bg.py      (needs Pillow; macOS joins 1x + 2x into build/background.tiff)

Background 660 × 490 (= window size; the bottom ~50 pt hide under Finder's bars); icons sit at (165, 230) and (495, 230) — keep in sync with "dmg" in package.json.
"""
import os, re, subprocess
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(ROOT, 'src/renderer/lib/cat.ts')).read()
PAL = {k: tuple(int(v[i:i + 2], 16) for i in (1, 3, 5)) for k, v in re.findall(r"(\w): '(#[0-9a-f]{6})'", src)}
ARR = {n: re.findall(r"'([^']*)'", body) for n, body in re.findall(r"const (\w+) = \[(.*?)\];", src, re.S)}

def sprite(name):
    """Rows of a pose from SPRITES (resolving ...HEAD / ...WALK_TOP spreads)."""
    m = re.search(rf"\n  {name}: \[(.*?)\],?\n", src, re.S)
    body = m.group(1)
    rows = []
    for part in re.findall(r"\.\.\.(\w+)(\.map[^,]*?\))?|'([^']*)'", body):
        spread, mapped, lit = part
        if spread:
            add = '....' if mapped else ''
            rows += [r + add for r in ARR[spread]]
        else:
            rows.append(lit)
    return rows

W, H = 660, 490  # the window takes the image size; title bar + Finder bar eat ~50 pt at the bottom
CREAM, PAPER = (246, 239, 228), (238, 229, 215)
NAVY, NAVY2 = (28, 32, 48), (44, 50, 72)
ORANGE, RED, BLUE, GREEN = (232, 137, 58), (240, 84, 76), (76, 110, 245), (60, 170, 120)
APP_X, APPS_X, ICON_Y = 165, 495, 230

def font(size, bold=False):
    for p in ['/System/Library/Fonts/SFNSMono.ttf', '/System/Library/Fonts/Menlo.ttc']:
        try:
            return ImageFont.truetype(p, size, index=1 if bold and p.endswith('.ttc') else 0)
        except Exception:
            pass
    return ImageFont.load_default()

def render(s):
    im = Image.new('RGB', (W * s, H * s), CREAM)
    d = ImageDraw.Draw(im)
    S = lambda *v: [int(round(x * s)) for x in v]

    # paper grain: a faint grid like a cutting mat
    for x in range(0, W, 22):
        d.line(S(x, 34, x, H), fill=PAPER, width=max(1, s // 2))
    for y in range(34, H, 22):
        d.line(S(0, y, W, y), fill=PAPER, width=max(1, s // 2))

    # film strips top and bottom, with sprocket holes
    for y0 in (0,):
        d.rectangle(S(0, y0, W, y0 + 34), fill=NAVY)
        for x in range(10, W, 26):
            d.rounded_rectangle(S(x, y0 + 6, x + 13, y0 + 13), radius=2 * s, fill=CREAM)
            d.rounded_rectangle(S(x, y0 + 21, x + 13, y0 + 28), radius=2 * s, fill=CREAM)

    # title
    t = font(26 * s, bold=True)
    d.text((W * s / 2, 66 * s), "Editor's Cat", font=t, fill=NAVY, anchor='mm')
    f = font(12 * s)
    d.text((W * s / 2, 94 * s), 'Drag the cat into Applications.', font=f, fill=NAVY2, anchor='mm')

    # icon plates (soft rounded squares under each icon)
    for cx in (APP_X, APPS_X):
        d.rounded_rectangle(S(cx - 66, ICON_Y - 62, cx + 66, ICON_Y + 80), radius=18 * s, fill=PAPER, outline=(225, 214, 198), width=max(1, s))

    # pixel arrow (dashed shaft + head) between the icons
    px = 4  # arrow pixel, in points
    y = ICON_Y - 2
    x = APP_X + 86
    while x < APPS_X - 104:
        d.rectangle(S(x, y, x + px * 2, y + px), fill=ORANGE)
        x += px * 4
    hx = APPS_X - 104
    for i in range(5):
        d.rectangle(S(hx + i * px, y - (4 - i) * px, hx + (i + 1) * px, y + (5 - i) * px), fill=ORANGE)

    # the cat, mid-stride on the way to Applications, with a timeline under its paws
    rows = sprite('walk1')
    k = 3  # points per sprite pixel
    cw, ch = len(rows[0]) * k, len(rows) * k
    cx0, cy0 = (APP_X + APPS_X) / 2 - cw / 2, y - 14 - ch
    for ry, r in enumerate(rows):
        for rx, c in enumerate(r):
            if c in PAL:
                d.rectangle(S(cx0 + rx * k, cy0 + ry * k, cx0 + (rx + 1) * k, cy0 + (ry + 1) * k), fill=PAL[c])

    # a little timeline at the bottom: V1 clips, audio, playhead
    ty = 340
    for x0, x1, col in [(40, 210, BLUE), (214, 330, (110, 132, 250)), (334, 470, BLUE), (474, 620, (110, 132, 250))]:
        d.rounded_rectangle(S(x0, ty, x1, ty + 16), radius=3 * s, fill=col)
    d.rounded_rectangle(S(40, ty + 20, 620, ty + 32), radius=3 * s, fill=GREEN)
    for i, x in enumerate(range(46, 616, 4)):
        h = 1.5 + 4 * abs(((i * 37) % 17) / 17 - 0.5)
        d.rectangle(S(x, ty + 26 - h, x + 1.5, ty + 26 + h), fill=(40, 120, 86))
    phx = 402
    d.rectangle(S(phx - 0.75, ty - 12, phx + 0.75, ty + 36), fill=RED)
    d.polygon([tuple(S(phx - 6, ty - 18)), tuple(S(phx + 6, ty - 18)), tuple(S(phx + 6, ty - 12)), tuple(S(phx, ty - 6)), tuple(S(phx - 6, ty - 12))], fill=RED)

    small = font(10 * s)
    d.text((W * s / 2, 393 * s), "It's house-trained. Mostly.  ·  v" + VERSION, font=small, fill=(150, 140, 128), anchor='mm')
    return im

import json
VERSION = json.load(open(os.path.join(ROOT, 'package.json')))['version']
out = os.path.join(ROOT, 'build')
render(1).save(os.path.join(out, 'background.png'))
render(2).save(os.path.join(out, 'background@2x.png'))
try:
    subprocess.run(['tiffutil', '-cathidpicheck', os.path.join(out, 'background.png'), os.path.join(out, 'background@2x.png'), '-out', os.path.join(out, 'background.tiff')], check=True, capture_output=True)
    print('build/background.tiff')
except Exception as e:
    print('png only:', e)
