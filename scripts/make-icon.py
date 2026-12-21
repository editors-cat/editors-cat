"""Draws the Editor's Cat app icon from the cat sprite in src/renderer/lib/cat.ts.

    python3 scripts/make-icon.py      (needs Pillow; macOS also builds icon.icns with iconutil)

Writes build/icon.png (1024), build/icon.icns and build/icon.ico for electron-builder.
"""
import os, re, shutil, subprocess, sys, tempfile
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(ROOT, 'src/renderer/lib/cat.ts')).read()
HEAD = re.findall(r"'([^']*)'", re.search(r"const HEAD = \[(.*?)\];", src, re.S).group(1))
PAWS = ['kwwwk' + 'oooooo' + 'kwwwk', 'kwkwk' + 'oooooo' + 'kwkwk', '.kkk.' + 'oooooo' + '.kkk.']
PAL = {k: tuple(int(v[i:i + 2], 16) for i in (1, 3, 5)) for k, v in re.findall(r"(\w): '(#[0-9a-f]{6})'", src)}

S = 1024
SS = 2  # supersample for smooth shapes
img = Image.new('RGBA', (S * SS, S * SS), (0, 0, 0, 0))

def box(x0, y0, x1, y1):
    return [int(x0 * SS), int(y0 * SS), int(x1 * SS), int(y1 * SS)]

def vgrad(w, h, top, bot):
    g = Image.new('RGBA', (w, h))
    d = ImageDraw.Draw(g)
    for y in range(h):
        t = y / max(1, h - 1)
        d.line([(0, y), (w, y)], fill=tuple(int(top[i] + (bot[i] - top[i]) * t) for i in range(3)) + (255,))
    return g

def rounded(w, h, r):
    m = Image.new('L', (w, h), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, w - 1, h - 1], r, fill=255)
    return m

# macOS icon grid: 824 px body, 100 px margin
X0, Y0, BW = 100, 100, 824
shadow = Image.new('RGBA', img.size, (0, 0, 0, 0))
ImageDraw.Draw(shadow).rounded_rectangle(box(X0, Y0 + 14, X0 + BW, Y0 + BW + 14), 185 * SS, fill=(0, 0, 0, 110))
img.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(18 * SS)))
body = vgrad(BW * SS, BW * SS, (44, 50, 72), (16, 18, 26))
img.paste(body, (X0 * SS, Y0 * SS), rounded(BW * SS, BW * SS, 185 * SS))
d = ImageDraw.Draw(img)
d.rounded_rectangle(box(X0 + 2, Y0 + 2, X0 + BW - 2, Y0 + BW - 2), 183 * SS, outline=(255, 255, 255, 28), width=3 * SS)

# timeline: a picture clip with thumbnail frames and a sound clip under it
cx0, cx1 = 168, 856
vy0, vy1 = 600, 716
ay0, ay1 = 734, 800
aud = vgrad((cx1 - cx0) * SS, (ay1 - ay0) * SS, (78, 196, 152), (50, 150, 116))
img.paste(aud, (cx0 * SS, ay0 * SS), rounded((cx1 - cx0) * SS, (ay1 - ay0) * SS, 18 * SS))
import math
for i, x in enumerate(range(cx0 + 24, cx1 - 20, 16)):
    a = 6 + 20 * abs(math.sin(i * 0.55) * math.cos(i * 0.21))
    mid = (ay0 + ay1) / 2
    d.line(box(x, mid - a, x, mid + a), fill=(22, 84, 62, 200), width=6 * SS)

# the cat peeks over the picture clip: head above, paws on its top edge
P = 26
sw = len(HEAD[0]) * P
sx = (S - sw) // 2 - 60
sy = vy0 - len(HEAD) * P + P // 2  # chin just behind the clip's top edge, paws over it

def px(rows, oy):
    for y, r in enumerate(rows):
        for x, ch in enumerate(r):
            if ch in PAL:
                d.rectangle(box(sx + x * P, oy + y * P, sx + (x + 1) * P, oy + (y + 1) * P), fill=PAL[ch] + (255,))

# soft shadow of the head on the clip
sh = Image.new('RGBA', img.size, (0, 0, 0, 0))
ImageDraw.Draw(sh).rounded_rectangle(box(sx + P, vy0 - 6, sx + sw - P, vy0 + 26), 12 * SS, fill=(10, 16, 60, 120))
img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(10 * SS)))
d = ImageDraw.Draw(img)
px(HEAD, sy)
clip = vgrad((cx1 - cx0) * SS, (vy1 - vy0) * SS, (122, 146, 255), (78, 104, 230))
img.paste(clip, (cx0 * SS, vy0 * SS), rounded((cx1 - cx0) * SS, (vy1 - vy0) * SS, 22 * SS))
for fx in range(cx0 + 150, cx1 - 20, 150):
    d.line(box(fx, vy0 + 14, fx, vy1 - 14), fill=(40, 58, 150, 150), width=4 * SS)
d = ImageDraw.Draw(img)
px([r[:5] + '......' + r[-5:] for r in PAWS], sy + len(HEAD) * P - P // 2)

# playhead
phx = 752
d.line(box(phx, 250, phx, 826), fill=(255, 92, 92, 255), width=8 * SS)
d.polygon([tuple(v * SS for v in p) for p in [(phx - 26, 236), (phx + 26, 236), (phx + 26, 262), (phx, 290), (phx - 26, 262)]], fill=(255, 92, 92, 255))

out = img.resize((S, S), Image.LANCZOS)
B = os.path.join(ROOT, 'build')
os.makedirs(B, exist_ok=True)
out.save(os.path.join(B, 'icon.png'))
out.save(os.path.join(B, 'icon.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
if sys.platform == 'darwin' and shutil.which('iconutil'):
    tmp = tempfile.mkdtemp()
    iset = os.path.join(tmp, 'icon.iconset')
    os.makedirs(iset)
    for sz in (16, 32, 128, 256, 512):
        out.resize((sz, sz), Image.LANCZOS).save(os.path.join(iset, f'icon_{sz}x{sz}.png'))
        out.resize((sz * 2, sz * 2), Image.LANCZOS).save(os.path.join(iset, f'icon_{sz}x{sz}@2x.png'))
    subprocess.run(['iconutil', '-c', 'icns', iset, '-o', os.path.join(B, 'icon.icns')], check=True)
    shutil.rmtree(tmp)
print('icon written to', B)
