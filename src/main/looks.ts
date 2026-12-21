// Dissolve looks in the export. The per-frame decisions (which band shows which shot, how far it tears)
// are made here in JS from src/shared/transitions.ts — the same rules the preview draws — and written as tiny
// raw videos. FFmpeg only scales them up and merges with fast filters (displace, maskedmerge), so a
// look costs about as much as a plain dissolve.
import { GL } from '../shared/transitions';

export type LookCtx = {
  i: number; // clip index (unique labels)
  W: number;
  H: number;
  fps: number;
  N: number; // frames in the dissolve
  addInput: (args: string[]) => number;
  files: { name: string; data: string | Buffer }[];
  g: string[];
};

/** Joins [aw] (the last N frames of A) and [bw] (the first N of B) into [out] with the look. */
export function lookGraph(x: LookCtx, aw: string, bw: string, out: string) {
  const { i, W, H, N, g } = x;
  const FPS = String(x.fps);
  const raw = (name: string, w: number, h: number, fmt: 'gbrp', data: Buffer) => {
    x.files.push({ name, data });
    return x.addInput(['-f', 'rawvideo', '-pix_fmt', fmt, '-s', `${w}x${h}`, '-r', FPS, '-i', name]);
  };
  // Signal Loss, in planar RGB so the colour split moves red and blue apart like the preview does.
  // Per-row maps (bands are horizontal), 2 px wide, stretched across the frame. gbrp planes: G, B, R.
  const yBand = Array.from({ length: H }, (_, y) => Math.floor((y * GL.bands) / H));
  const frames = Array.from({ length: N }, (_, f) => {
    const q = f / N;
    return Array.from({ length: GL.bands }, (_, j) => {
      const b = GL.band(j, q);
      const dx = Math.round(b.dx * W); // sample offset: out(x) = src(x + dx)
      const sp = Math.round(b.split * W);
      return { g: dx, b: dx + sp, r: dx - sp, B: b.b };
    });
  });
  let most = 0;
  for (const fr of frames) for (const b of fr) most = Math.max(most, Math.abs(b.g), Math.abs(b.b), Math.abs(b.r));
  const passes = Math.max(1, Math.ceil(most / 127)); // displace moves at most ±127 px a pass
  const plane = 2 * H;
  const xm = Buffer.alloc(3 * plane * N);
  const mk = Buffer.alloc(3 * plane * N);
  const v = (d: number) => Math.max(1, Math.min(255, 128 + Math.round(d / passes)));
  frames.forEach((fr, f) => {
    const o = f * 3 * plane;
    for (let y = 0; y < H; y++) {
      const b = fr[yBand[y]];
      const vals = [v(b.g), v(b.b), v(b.r)];
      for (let pl = 0; pl < 3; pl++) {
        const k = o + pl * plane + 2 * y;
        xm[k] = xm[k + 1] = vals[pl];
        mk[k] = mk[k + 1] = b.B ? 255 : 0;
      }
    }
  });
  const nx = raw(`look${i}_tear.rgb`, 2, H, 'gbrp', xm);
  const nm = raw(`look${i}_band.rgb`, 2, H, 'gbrp', mk);
  const K = 2 * passes;
  const xs = Array.from({ length: K }, (_, k) => `gx${i}_${k}`);
  g.push(`[${nx}:v]scale=${W}:${H}:flags=neighbor,settb=AVTB,split=${K}${xs.map((s) => `[${s}]`).join('')}`);
  const pairs = xs.map((s) => {
    g.push(`[${s}]split[${s}x][${s}y0]`, `[${s}y0]lutrgb=r=128:g=128:b=128[${s}y]`);
    return [`${s}x`, `${s}y`] as const;
  });
  const tear = (src: string, side: 'a' | 'b') => {
    let cur = `gs${side}${i}`;
    g.push(`[${src}]format=gbrp[${cur}]`);
    for (let p = 0; p < passes; p++) {
      const [mx, my] = pairs[(side === 'a' ? 0 : passes) + p];
      const nxt = `gt${side}${i}_${p}`;
      g.push(`[${cur}][${mx}][${my}]displace=edge=smear[${nxt}]`);
      cur = nxt;
    }
    return cur;
  };
  const ta = tear(aw, 'a');
  const tb = tear(bw, 'b');
  g.push(`[${nm}:v]scale=${W}:${H}:flags=neighbor,settb=AVTB[gm${i}]`, `[${ta}][${tb}][gm${i}]maskedmerge,format=yuv420p[${out}]`);
}
