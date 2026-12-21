// Drawing routines shared by the live preview and the exporter, so what you see is what you get.
import type { BlurItem, ImageItem, MediaInfo, TextItem } from '../../shared/types';
import { mediaUrl } from './store';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

// ---------- images ----------
const bitmaps = new Map<string, ImageBitmap | 'loading' | 'error'>();
let onBitmapLoaded: (() => void) | null = null;
export function setBitmapListener(cb: () => void) {
  onBitmapLoaded = cb;
}

export function getBitmap(m: MediaInfo): ImageBitmap | null {
  const b = bitmaps.get(m.id);
  if (b instanceof ImageBitmap) return b;
  if (!b) {
    bitmaps.set(m.id, 'loading');
    fetch(mediaUrl(m.path))
      .then((r) => r.blob())
      .then((bl) => createImageBitmap(bl))
      .then((bmp) => {
        bitmaps.set(m.id, bmp);
        onBitmapLoaded?.();
      })
      .catch(() => bitmaps.set(m.id, 'error'));
  }
  return null;
}

export async function loadBitmap(m: MediaInfo): Promise<ImageBitmap | null> {
  const b = getBitmap(m);
  if (b) return b;
  for (let i = 0; i < 200; i++) {
    await new Promise((r) => setTimeout(r, 25));
    const v = bitmaps.get(m.id);
    if (v instanceof ImageBitmap) return v;
    if (v === 'error') return null;
  }
  return null;
}

export function imageBox(it: ImageItem, bmp: { width: number; height: number }, W: number, H: number): Box {
  const w = it.scale * W;
  const h = (w * bmp.height) / bmp.width;
  return { x: it.x * W - w / 2, y: it.y * H - h / 2, w, h };
}

export function drawImageItem(ctx: Ctx, it: ImageItem, bmp: ImageBitmap, W: number, H: number, alpha: number) {
  const b = imageBox(it, bmp, W, H);
  ctx.save();
  ctx.globalAlpha = alpha * it.opacity;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, b.x, b.y, b.w, b.h);
  ctx.restore();
  return b;
}

// ---------- text ----------
function fontOf(it: TextItem, H: number) {
  const s = it.style;
  return `${s.italic ? 'italic ' : ''}${s.bold ? 700 : 500} ${(s.fontSize * H) / 1080}px ${s.fontFamily}`;
}

function wrap(ctx: Ctx, text: string, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (line.trim() && ctx.measureText(test).width > maxW) {
        out.push(line.trimEnd());
        line = w.trimStart();
      } else line = test;
    }
    out.push(line.trimEnd());
  }
  return out;
}

export function layoutText(ctx: Ctx, it: TextItem, W: number, H: number) {
  ctx.save();
  ctx.font = fontOf(it, H);
  const s = it.style;
  const px = (s.fontSize * H) / 1080;
  const lines = wrap(ctx, it.text || ' ', s.maxWidth * W);
  const widths = lines.map((l) => ctx.measureText(l).width);
  ctx.restore();
  const lh = px * 1.22;
  const pad = s.bgOpacity > 0 ? px * 0.35 : 0;
  const bw = Math.max(...widths, 1) + pad * 2;
  const bh = lines.length * lh + pad * 2 - (lh - px) * 0.5;
  const box: Box = { x: it.x * W - bw / 2, y: it.y * H - bh / 2, w: bw, h: bh };
  return { lines, widths, lh, px, pad, box };
}

export function drawText(ctx: Ctx, it: TextItem, W: number, H: number, alpha: number): Box {
  const L = layoutText(ctx, it, W, H);
  const s = it.style;
  const { box } = L;
  ctx.save();
  ctx.globalAlpha = alpha;
  if (s.bgOpacity > 0) {
    ctx.globalAlpha = alpha * s.bgOpacity;
    ctx.fillStyle = s.bgColor;
    const r = L.px * 0.18;
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.w, box.h, r);
    ctx.fill();
    ctx.globalAlpha = alpha;
  }
  ctx.font = fontOf(it, H);
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  const ascent = L.px * 0.8;
  L.lines.forEach((line, i) => {
    let x: number;
    if (s.align === 'left') {
      ctx.textAlign = 'left';
      x = box.x + L.pad;
    } else if (s.align === 'right') {
      ctx.textAlign = 'right';
      x = box.x + box.w - L.pad;
    } else {
      ctx.textAlign = 'center';
      x = box.x + box.w / 2;
    }
    const y = box.y + L.pad + ascent + i * L.lh;
    if (s.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = L.px * 0.12;
      ctx.shadowOffsetY = L.px * 0.04;
    }
    if (s.outlineWidth > 0) {
      ctx.strokeStyle = s.outlineColor;
      ctx.lineWidth = ((s.outlineWidth * H) / 1080) * 2;
      ctx.strokeText(line, x, y);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = s.color;
    ctx.fillText(line, x, y);
    ctx.shadowColor = 'transparent';
  });
  ctx.restore();
  return box;
}

// ---------- blur masks ----------
export function shapePath(ctx: Ctx | Path2D, sh: BlurItem['shapes'][number], W: number, H: number) {
  const p = sh.pts;
  if (sh.kind === 'rect') {
    const x = Math.min(p[0], p[2]) * W;
    const y = Math.min(p[1], p[3]) * H;
    ctx.rect(x, y, Math.abs(p[2] - p[0]) * W, Math.abs(p[3] - p[1]) * H);
  } else if (sh.kind === 'ellipse') {
    const cx = ((p[0] + p[2]) / 2) * W;
    const cy = ((p[1] + p[3]) / 2) * H;
    ctx.moveTo(cx + (Math.abs(p[2] - p[0]) * W) / 2, cy);
    ctx.ellipse(cx, cy, (Math.abs(p[2] - p[0]) * W) / 2, (Math.abs(p[3] - p[1]) * H) / 2, 0, 0, Math.PI * 2);
  } else {
    for (let i = 0; i < p.length; i += 2) {
      if (i === 0) ctx.moveTo(p[i] * W, p[i + 1] * H);
      else ctx.lineTo(p[i] * W, p[i + 1] * H);
    }
    ctx.closePath();
  }
}

/** Draws the mask as alpha (white = blurred area) on a transparent canvas of size W×H, offset by (ox,oy). */
export function drawMaskAlpha(ctx: Ctx, it: BlurItem, W: number, H: number, ox = 0, oy = 0) {
  const feather = (it.feather * H) / 1080;
  ctx.save();
  ctx.translate(-ox, -oy);
  if (it.invert) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(ox, oy, W * 4, H * 4);
    ctx.globalCompositeOperation = 'destination-out';
  }
  if (feather > 0.5) ctx.filter = `blur(${feather / 2}px)`;
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  for (const sh of it.shapes) shapePath(ctx, sh, W, H);
  ctx.fill('nonzero');
  ctx.restore();
}

export function blurRegion(it: BlurItem, W: number, H: number): Box {
  if (it.invert || !it.shapes.length) return { x: 0, y: 0, w: W, h: H };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const sh of it.shapes) {
    for (let i = 0; i < sh.pts.length; i += 2) {
      x0 = Math.min(x0, sh.pts[i] * W);
      x1 = Math.max(x1, sh.pts[i] * W);
      y0 = Math.min(y0, sh.pts[i + 1] * H);
      y1 = Math.max(y1, sh.pts[i + 1] * H);
    }
  }
  const k = H / 1080;
  const m = it.feather * k + (it.mode === 'blur' ? it.strength * k * 3 : it.strength * k) + 4;
  x0 = Math.max(0, Math.floor((x0 - m) / 2) * 2);
  y0 = Math.max(0, Math.floor((y0 - m) / 2) * 2);
  x1 = Math.min(W, Math.ceil((x1 + m) / 2) * 2);
  y1 = Math.min(H, Math.ceil((y1 + m) / 2) * 2);
  return { x: x0, y: y0, w: Math.max(2, x1 - x0), h: Math.max(2, y1 - y0) };
}

let blockC: OffscreenCanvas | null = null;

/**
 * Pixelate mask snapped to the block grid (hard edges, whole blocks only), drawn into a canvas
 * that shows the frame region starting at (ox,oy). The grid starts at the frame origin; block size n (frame px).
 * dx,dy = normalized shape offset (tracking).
 */
export function drawBlockMask(ctx: Ctx, it: BlurItem, W: number, H: number, n: number, ox: number, oy: number, w: number, h: number, dx = 0, dy = 0) {
  const gx = Math.floor(ox / n);
  const gy = Math.floor(oy / n);
  const cols = Math.ceil((ox + w) / n) - gx;
  const rows = Math.ceil((oy + h) / n) - gy;
  if (cols < 1 || rows < 1) return;
  if (!blockC) blockC = new OffscreenCanvas(cols, rows);
  if (blockC.width !== cols || blockC.height !== rows) {
    blockC.width = cols;
    blockC.height = rows;
  }
  const lx = blockC.getContext('2d', { willReadFrequently: true })!;
  lx.clearRect(0, 0, cols, rows);
  drawMaskAlpha(lx, { ...it, feather: 0 }, W / n, H / n, gx - (dx * W) / n, gy - (dy * H) / n);
  const img = lx.getImageData(0, 0, cols, rows);
  const a = img.data;
  for (let i = 0; i < a.length; i += 4) {
    const on = a[i + 3] >= 128 ? 255 : 0;
    a[i] = a[i + 1] = a[i + 2] = 255;
    a[i + 3] = on;
  }
  lx.putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(blockC, gx * n - ox, gy * n - oy, cols * n, rows * n);
  ctx.restore();
}
