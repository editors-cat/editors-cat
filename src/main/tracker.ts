// Point/region tracker: decodes the composited main track (same scaling as export) to small grayscale frames
// with FFmpeg and follows the image patch under the mask with coarse-to-fine ZNCC template matching.
import { spawn, ChildProcess } from 'node:child_process';
import type { ExportClip, ExportJob, TrackRequest, TrackResult } from '../shared/types';
import { buildFilterGraph } from './export';
import { FFMPEG } from './ffmpeg';

const LEVELS = 3;
const MAX_GRID = 24; // template sample points per axis (per level)
const LOST_SCORE = 0.35;

interface Level {
  w: number;
  h: number;
  d: Float32Array;
}

function pyramid(buf: Uint8Array, w: number, h: number): Level[] {
  const d0 = new Float32Array(w * h);
  for (let i = 0; i < d0.length; i++) d0[i] = buf[i];
  const L: Level[] = [{ w, h, d: d0 }];
  for (let l = 1; l < LEVELS; l++) {
    const p = L[l - 1];
    const nw = p.w >> 1;
    const nh = p.h >> 1;
    const d = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      const r0 = 2 * y * p.w;
      const r1 = r0 + p.w;
      for (let x = 0; x < nw; x++) {
        const i = 2 * x;
        d[y * nw + x] = (p.d[r0 + i] + p.d[r0 + i + 1] + p.d[r1 + i] + p.d[r1 + i + 1]) * 0.25;
      }
    }
    L.push({ w: nw, h: nh, d });
  }
  return L;
}

function bilinear(L: Level, x: number, y: number) {
  x = Math.max(0, Math.min(L.w - 1.001, x));
  y = Math.max(0, Math.min(L.h - 1.001, y));
  const x0 = x | 0;
  const y0 = y | 0;
  const fx = x - x0;
  const fy = y - y0;
  const i = y0 * L.w + x0;
  const a = L.d[i] + (L.d[i + 1] - L.d[i]) * fx;
  const b = L.d[i + L.w] + (L.d[i + L.w + 1] - L.d[i + L.w]) * fx;
  return a + (b - a) * fy;
}

/** Zero-mean, unit-norm copy (ZNCC template). */
function normalize(v: Float32Array): Float32Array {
  let m = 0;
  for (let i = 0; i < v.length; i++) m += v[i];
  m /= v.length;
  let n = 0;
  const o = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    o[i] = v[i] - m;
    n += o[i] * o[i];
  }
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) o[i] /= n;
  return o;
}

interface Tpl {
  u: Float32Array; // sample offsets from the center (level px)
  v: Float32Array;
  ui: Int32Array; // rounded
  vi: Int32Array;
  raw: Float32Array; // adaptive appearance
  orig: Float32Array; // appearance at the anchor frame
  t: Float32Array; // normalized matching template
}

export class Tracker {
  x = 0;
  y = 0;
  private vx = 0;
  private vy = 0;
  private tpl: Tpl[] = [];
  private R = 16;

  /** box: x,y,w,h in level-0 px */
  init(L: Level[], box: { x: number; y: number; w: number; h: number }) {
    this.x = box.x + box.w / 2;
    this.y = box.y + box.h / 2;
    this.vx = this.vy = 0;
    this.R = Math.max(12, Math.min(96, Math.max(box.w, box.h) * 0.75));
    this.tpl = [];
    for (let l = 0; l < LEVELS; l++) {
      const s = 1 / (1 << l);
      // inner 90% of the box: the edges of a mask usually contain background
      const bw = Math.max(3, box.w * s * 0.9);
      const bh = Math.max(3, box.h * s * 0.9);
      const nx = Math.max(3, Math.min(MAX_GRID, Math.round(bw)));
      const ny = Math.max(3, Math.min(MAX_GRID, Math.round(bh)));
      const n = nx * ny;
      const t: Tpl = { u: new Float32Array(n), v: new Float32Array(n), ui: new Int32Array(n), vi: new Int32Array(n), raw: new Float32Array(n), orig: new Float32Array(n), t: new Float32Array(n) };
      let k = 0;
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++, k++) {
          t.u[k] = -bw / 2 + ((i + 0.5) * bw) / nx;
          t.v[k] = -bh / 2 + ((j + 0.5) * bh) / ny;
          t.ui[k] = Math.round(t.u[k]);
          t.vi[k] = Math.round(t.v[k]);
        }
      this.sample(L[l], t, this.x * s, this.y * s, t.raw);
      t.orig.set(t.raw);
      t.t = normalize(t.raw);
      this.tpl.push(t);
    }
  }

  private sample(L: Level, t: Tpl, cx: number, cy: number, out: Float32Array) {
    for (let k = 0; k < out.length; k++) out[k] = bilinear(L, cx + t.u[k], cy + t.v[k]);
  }

  /** ZNCC of the template at integer position (cx,cy) of level L. */
  private score(L: Level, t: Tpl, cx: number, cy: number): number {
    const n = t.t.length;
    let sI = 0;
    let sII = 0;
    let sTI = 0;
    const w = L.w;
    const d = L.d;
    for (let k = 0; k < n; k++) {
      let x = cx + t.ui[k];
      let y = cy + t.vi[k];
      if (x < 0) x = 0;
      else if (x >= w) x = w - 1;
      if (y < 0) y = 0;
      else if (y >= L.h) y = L.h - 1;
      const I = d[y * w + x];
      sI += I;
      sII += I * I;
      sTI += t.t[k] * I;
    }
    const varI = sII - (sI * sI) / n;
    if (varI < 1e-3) return 0;
    return sTI / Math.sqrt(varI);
  }

  /** Track into the next frame. Returns the match score (ZNCC, -1..1). */
  step(L: Level[]): number {
    const top = LEVELS - 1;
    const st = 1 / (1 << top);
    const px = this.x + this.vx;
    const py = this.y + this.vy;
    // coarse: exhaustive search around the prediction on the smallest level
    let bx = Math.round(px * st);
    let by = Math.round(py * st);
    const r = Math.ceil(this.R * st);
    let best = -2;
    let cx0 = bx;
    let cy0 = by;
    for (let y = cy0 - r; y <= cy0 + r; y++)
      for (let x = cx0 - r; x <= cx0 + r; x++) {
        const s = this.score(L[top], this.tpl[top], x, y);
        if (s > best) {
          best = s;
          bx = x;
          by = y;
        }
      }
    // refine down the pyramid
    let sc = best;
    for (let l = top - 1; l >= 0; l--) {
      cx0 = bx * 2;
      cy0 = by * 2;
      bx = cx0;
      by = cy0;
      best = -2;
      for (let y = cy0 - 2; y <= cy0 + 2; y++)
        for (let x = cx0 - 2; x <= cx0 + 2; x++) {
          const s = this.score(L[l], this.tpl[l], x, y);
          if (s > best) {
            best = s;
            bx = x;
            by = y;
          }
        }
      sc = best;
    }
    // sub-pixel (parabola fit)
    const T = this.tpl[0];
    const sxm = this.score(L[0], T, bx - 1, by);
    const sxp = this.score(L[0], T, bx + 1, by);
    const sym = this.score(L[0], T, bx, by - 1);
    const syp = this.score(L[0], T, bx, by + 1);
    const ddx = sxm - 2 * sc + sxp;
    const ddy = sym - 2 * sc + syp;
    const ox = ddx < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (sxm - sxp)) / ddx)) : 0;
    const oy = ddy < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (sym - syp)) / ddy)) : 0;

    if (sc < LOST_SCORE) {
      // lost: coast on the prediction, slowing down
      this.x = px;
      this.y = py;
      this.vx *= 0.5;
      this.vy *= 0.5;
      return sc;
    }
    const nx = bx + ox;
    const ny = by + oy;
    this.vx = 0.7 * (nx - this.x) + 0.3 * this.vx;
    this.vy = 0.7 * (ny - this.y) + 0.3 * this.vy;
    this.x = nx;
    this.y = ny;
    // slowly adapt the appearance (rotation, lighting), anchored to the original look to limit drift
    if (sc > 0.6) {
      for (let l = 0; l < LEVELS; l++) {
        const t = this.tpl[l];
        const s = 1 / (1 << l);
        const cur = new Float32Array(t.raw.length);
        this.sample(L[l], t, this.x * s, this.y * s, cur);
        for (let k = 0; k < cur.length; k++) t.raw[k] = 0.9 * t.raw[k] + 0.1 * cur[k];
        const mix = new Float32Array(cur.length);
        for (let k = 0; k < cur.length; k++) mix[k] = 0.35 * t.orig[k] + 0.65 * t.raw[k];
        t.t = normalize(mix);
      }
    }
    return sc;
  }
}

// ---------- decoding ----------

const active = new Map<string, ChildProcess>();
const cancelled = new Set<string>();

export function cancelTrack(id: string) {
  cancelled.add(id);
  active.get(id)?.kill('SIGKILL');
}

/** Main-track clips covering [a, b) of the timeline, for analysis only (no fades, no blur fx). */
function sliceClips(clips: ExportClip[], a: number, b: number): ExportClip[] {
  const out: ExportClip[] = [];
  // clip start times on the timeline (cross dissolves overlap clips)
  const starts: number[] = [];
  let end = 0;
  clips.forEach((c, i) => {
    const s = Math.max(0, end - (i > 0 ? c.xfade || 0 : 0));
    starts.push(s);
    end = s + c.dur;
  });
  clips.forEach((c, i) => {
    const s = starts[i];
    // visible part: from the middle of the incoming dissolve to the middle of the outgoing one
    const v0 = s + (i > 0 ? (c.xfade || 0) / 2 : 0);
    const nx = clips[i + 1]?.xfade || 0;
    const v1 = s + c.dur - nx / 2;
    const o0 = Math.max(a, v0);
    const o1 = Math.min(b, v1);
    if (o1 - o0 > 1e-6) out.push({ ...c, in: c.kind === 'video' ? c.in + (o0 - s) : 0, dur: o1 - o0, xfade: 0, fadeIn: 0, fadeOut: 0, hasAudio: false, muted: true, fx: { ...c.fx, blur: 0, pixelate: 0 } });
  });
  return out;
}

/** Decode frames [a, b) of the timeline as gray AW×AH; calls onFrame for each. */
function decode(req: TrackRequest, a: number, b: number, AW: number, AH: number, hw: boolean, onFrame: (k: number, buf: Uint8Array) => void): Promise<{ ok: boolean; err: string; frames: number }> {
  const job: ExportJob = {
    jobId: req.id, tmpDir: '', outPath: '', width: AW, height: AH, fps: req.fps, bg: req.bg, codec: 'h264', quality: 'balanced',
    hardware: false, lossless: false, total: b - a, clips: sliceClips(req.clips, a, b), vclips: [], layers: [], blurs: [], audio: [],
  };
  const { inputs, graph } = buildFilterGraph(job, hw, { videoOnly: true });
  const nFrames = Math.max(1, Math.round((b - a) * req.fps));
  const args = ['-hide_banner', '-v', 'error', ...inputs, '-filter_complex', graph, '-map', '[vout]', '-frames:v', String(nFrames), '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'];
  const size = AW * AH;
  return new Promise((resolve) => {
    const p = spawn(FFMPEG, args, { windowsHide: true });
    active.set(req.id, p);
    let pending: Buffer = Buffer.alloc(0);
    let k = 0;
    let err = '';
    p.stdout.on('data', (d: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, d]) : d;
      while (pending.length >= size) {
        onFrame(k++, new Uint8Array(pending.buffer, pending.byteOffset, size).slice());
        pending = pending.subarray(size);
      }
    });
    p.stderr.on('data', (d) => (err = (err + d.toString()).slice(-4000)));
    p.on('error', (e) => resolve({ ok: false, err: String(e), frames: k }));
    p.on('close', (code) => {
      active.delete(req.id);
      resolve({ ok: code === 0 || k > 0, err, frames: k });
    });
  });
}

export async function runTrack(req: TrackRequest, onProgress: (p: number) => void): Promise<TrackResult> {
  cancelled.delete(req.id);
  const fps = req.fps;
  const Fs = Math.round(req.start * fps);
  const Fe = Math.max(Fs + 1, Math.round(req.end * fps));
  const Fa = Math.max(Fs, Math.min(Fe - 1, Math.round(req.anchor * fps)));
  const n = Fe - Fs;

  // analysis size: ~960px on the long side, larger when the tracked box would be tiny
  const [bx0, by0, bx1, by1] = req.box;
  const boxMin = Math.min(Math.abs(bx1 - bx0) * req.width, Math.abs(by1 - by0) * req.height);
  const sc = Math.min(1, Math.max(960 / Math.max(req.width, req.height), 28 / Math.max(1, boxMin)));
  const AW = Math.max(16, Math.round((req.width * sc) / 4) * 4);
  const AH = Math.max(16, Math.round((req.height * sc) / 4) * 4);
  const box = { x: Math.min(bx0, bx1) * AW, y: Math.min(by0, by1) * AH, w: Math.abs(bx1 - bx0) * AW, h: Math.abs(by1 - by0) * AH };

  const cx = new Float64Array(n).fill(NaN);
  const cy = new Float64Array(n).fill(NaN);
  let lostF = -1;
  let done = 0;
  const hw = process.platform === 'darwin';
  const report = () => onProgress(Math.min(1, ++done / n));
  const markLost = (f: number, s: number) => {
    if (s < LOST_SCORE && (lostF < 0 || Math.abs(f - Fa) < Math.abs(lostF - Fa))) lostF = f;
  };

  // forward pass from the anchor (streamed)
  const fwd = new Tracker();
  let anchorPyr: Level[] | null = null;
  let useHw = hw;
  const forward = () => decode(req, Fa / fps, Fe / fps, AW, AH, useHw, (k, buf) => {
    const L = pyramid(buf, AW, AH);
    if (k === 0) {
      anchorPyr = L;
      fwd.init(L, box);
    } else markLost(Fa + k, fwd.step(L));
    cx[Fa - Fs + k] = fwd.x;
    cy[Fa - Fs + k] = fwd.y;
    report();
  });
  let r1 = await forward();
  if (!anchorPyr && useHw && !cancelled.has(req.id)) {
    useHw = false; // hardware decode unavailable → software
    done = 0;
    r1 = await forward();
  }
  if (cancelled.has(req.id)) return { ok: false, error: 'Cancelled', t0: 0, fps, d: [] };
  if (!anchorPyr) return { ok: false, error: r1.err.trim().split('\n').slice(-3).join('\n') || 'Could not decode video', t0: 0, fps, d: [] };

  // backward pass from the anchor, decoded in chunks and walked in reverse
  if (Fa > Fs) {
    const bwd = new Tracker();
    bwd.init(anchorPyr, box);
    const CH = Math.max(30, Math.round(fps * 3));
    let hi = Fa;
    while (hi > Fs) {
      const lo = Math.max(Fs, hi - CH);
      const frames: Uint8Array[] = [];
      await decode(req, lo / fps, hi / fps, AW, AH, useHw, (_k, buf) => frames.push(buf));
      if (cancelled.has(req.id)) return { ok: false, error: 'Cancelled', t0: 0, fps, d: [] };
      for (let j = frames.length - 1; j >= 0; j--) {
        const f = lo + j;
        markLost(f, bwd.step(pyramid(frames[j], AW, AH)));
        cx[f - Fs] = bwd.x;
        cy[f - Fs] = bwd.y;
        report();
      }
      if (!frames.length) break;
      hi = lo;
    }
  }

  // fill gaps (frames ffmpeg didn't deliver) with the nearest known value
  const ax = cx[Fa - Fs];
  const ay = cy[Fa - Fs];
  for (let i = 1; i < n; i++) if (isNaN(cx[i]) && !isNaN(cx[i - 1])) { cx[i] = cx[i - 1]; cy[i] = cy[i - 1]; }
  for (let i = n - 2; i >= 0; i--) if (isNaN(cx[i]) && !isNaN(cx[i + 1])) { cx[i] = cx[i + 1]; cy[i] = cy[i + 1]; }
  const d: number[] = [];
  for (let i = 0; i < n; i++) d.push(isNaN(cx[i]) ? 0 : (cx[i] - ax) / AW, isNaN(cy[i]) ? 0 : (cy[i] - ay) / AH);
  return { ok: true, t0: Fs / fps, fps, d, lost: lostF >= 0 ? lostF / fps : undefined };
}
