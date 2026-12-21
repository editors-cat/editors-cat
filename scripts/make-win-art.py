"""Draws the Windows (NSIS) installer art in the same style as the DMG window: cream, film strip, pixel cat.

    python3 scripts/make-win-art.py      (needs Pillow)

Writes build/installerSidebar.bmp (164 × 314, welcome/finish pages) and build/installerHeader.bmp (150 × 57).
"""
import os, re
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(ROOT, 'src/renderer/lib/cat.ts')).read()
PAL = {k: tuple(int(v[i:i + 2], 16) for i in (1, 3, 5)) for k, v in re.findall(r"(\w): '(#[0-9a-f]{6})'", src)}
ARR = {n: re.findall(r"'([^']*)'", body) for n, body in re.findall(r"const (\w+) = \[(.*?)\];", src, re.S)}

def sprite(name):
    body = re.search(rf"\n  {name}: \[(.*?)\],?\n", src, re.S).group(1)
    rows = []
    for spread, mapped, lit in re.findall(r"\.\.\.(\w+)(\.map[^,]*?\))?|'([^']*)'", body):
        rows += [r + ('....' if mapped else '') for r in ARR[spread]] if spread else [lit]
    return rows

CREAM, PAPER, NAVY, NAVY2 = (246, 239, 228), (236, 227, 212), (28, 32, 48), (90, 94, 110)
BLUE, BLUE2, GREEN, RED = (76, 110, 245), (110, 132, 250), (60, 170, 120), (240, 84, 76)

def font(size):
    for p in ['/System/Library/Fonts/SFNSMono.ttf', '/System/Library/Fonts/Menlo.ttc']:
        try: return ImageFont.truetype(p, size)
        except Exception: pass
    return ImageFont.load_default()

def cat(d, rows, x0, y0, k):
    for y, r in enumerate(rows):
        for x, c in enumerate(r):
            if c in PAL: d.rectangle([x0 + x * k, y0 + y * k, x0 + (x + 1) * k - 1, y0 + (y + 1) * k - 1], fill=PAL[c])

def film(d, w, y0, h=22):
    d.rectangle([0, y0, w, y0 + h - 1], fill=NAVY)
    for x in range(5, w, 16):
        d.rectangle([x, y0 + 4, x + 8, y0 + 7], fill=CREAM)
        d.rectangle([x, y0 + h - 8, x + 8, y0 + h - 5], fill=CREAM)

# sidebar 164 × 314
W, H = 164, 314
im = Image.new('RGB', (W, H), CREAM); d = ImageDraw.Draw(im)
for x in range(0, W, 14): d.line([x, 22, x, H - 23], fill=PAPER)
for y in range(22, H - 22, 14): d.line([0, y, W, y], fill=PAPER)
film(d, W, 0); film(d, W, H - 22)
d.text((W / 2, 52), "Editor's", font=font(17), fill=NAVY, anchor='mm')
d.text((W / 2, 72), 'Cat', font=font(17), fill=NAVY, anchor='mm')
rows = sprite('sit'); k = 4
cat(d, rows, (W - len(rows[0]) * k) // 2, 112, k)
ty = 112 + len(rows) * k + 6
for x0, x1, col in [(14, 70, BLUE), (73, 112, BLUE2), (115, 150, BLUE)]:
    d.rectangle([x0, ty, x1, ty + 9], fill=col)
d.rectangle([14, ty + 12, 150, ty + 18], fill=GREEN)
d.rectangle([136, ty - 10, 136, ty + 22], fill=RED)
d.polygon([(132, ty - 14), (140, ty - 14), (140, ty - 10), (136, ty - 6), (132, ty - 10)], fill=RED)
d.text((W / 2, H - 50), "House-trained.", font=font(10), fill=NAVY2, anchor='mm')
d.text((W / 2, H - 37), 'Mostly.', font=font(10), fill=NAVY2, anchor='mm')
im.save(os.path.join(ROOT, 'build/installerSidebar.bmp'))

# header 150 × 57 (top-right of the inner pages)
W, H = 150, 57
im = Image.new('RGB', (W, H), (255, 255, 255)); d = ImageDraw.Draw(im)
rows = sprite('walk1'); k = 2
cx = W - len(rows[0]) * k - 10
for x0, x1, col in [(cx - 60, cx - 22, BLUE2), (cx - 19, W - 6, BLUE)]:
    d.rectangle([x0, 46, x1, 50], fill=col)
cat(d, rows, cx, 46 - len(rows) * k, k)
im.save(os.path.join(ROOT, 'build/installerHeader.bmp'))
print('build/installerSidebar.bmp, build/installerHeader.bmp')
