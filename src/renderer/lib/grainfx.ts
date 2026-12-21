import type { GrainItem } from '../../shared/types';
import { GRAIN_STD, grainPlate, grainSigma } from '../../shared/grain';

// Preview grain: a few seamless tiles made at the project resolution (same plates as export),
// drawn in 'overlay' mode with a new tile + offset every frame. Strength = globalAlpha (overlay is
// linear in the grain's distance from mid-grey, so alpha·plate == plate with alpha·std).
const TILE = 512;
const N = 6;
let cache: { key: string; tiles: OffscreenCanvas[] } | null = null;

function tiles(size: number, outH: number) {
  const sigma = grainSigma(size, outH);
  const key = sigma.toFixed(3);
  if (cache?.key === key) return cache.tiles;
  const out: OffscreenCanvas[] = [];
  for (let k = 0; k < N; k++) {
    const g = grainPlate(TILE, TILE, sigma, GRAIN_STD, k + 1);
    const c = new OffscreenCanvas(TILE, TILE);
    const x = c.getContext('2d')!;
    const img = x.createImageData(TILE, TILE);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) {
      img.data[j] = img.data[j + 1] = img.data[j + 2] = g[i];
      img.data[j + 3] = 255;
    }
    x.putImageData(img, 0, 0);
    out.push(c);
  }
  cache = { key, tiles: out };
  return out;
}

export function drawGrain(ctx: CanvasRenderingContext2D, g: GrainItem, W: number, H: number, t: number, fps: number, outH: number, alpha: number) {
  if (g.amount <= 0 || alpha <= 0) return;
  const ts = tiles(g.size, outH);
  const f = Math.floor(t * fps + 1e-6);
  const h = Math.imul(f + 1, 2654435761) >>> 0;
  const pat = ctx.createPattern(ts[h % N], 'repeat');
  if (!pat) return;
  const k = H / outH; // canvas px per output px
  pat.setTransform(new DOMMatrix().scale(k).translate(-((h >>> 8) % TILE), -((h >>> 18) % TILE)));
  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.globalAlpha = Math.min(1, g.amount * alpha);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = pat;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}
