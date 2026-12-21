/**
 * Beat analysis for cutting to music: where the hits are (onsets), the tempo and the beat grid.
 * Runs once per file in the renderer (decode at 22 kHz mono, ~11 ms hops), results are cached.
 * Onset strength = rise of log energy in the low band (kick) plus the full band (snare, claps),
 * peaks picked against a moving threshold; tempo from the autocorrelation of that curve.
 */
import type { MediaInfo } from '../../shared/types';
import { mediaUrl } from './store';

export type Hit = { t: number; s: number };
export type BeatMap = { bpm: number; period: number; phase: number; hits: Hit[]; start: number; duration: number };

const SR = 22050;
const HOP = 256; // ~11.6 ms
const cache = new Map<string, Promise<BeatMap | null>>();

export function analyzeBeats(m: MediaInfo, maxSec = 600): Promise<BeatMap | null> {
  const key = `${m.id}:${maxSec}`;
  let p = cache.get(key);
  if (!p) {
    p = run(m, maxSec).catch(() => null);
    cache.set(key, p);
  }
  return p;
}

async function run(m: MediaInfo, maxSec: number): Promise<BeatMap | null> {
  const data = await (await fetch(mediaUrl(m.path))).arrayBuffer();
  const ac = new OfflineAudioContext(1, 1, SR);
  const buf = await ac.decodeAudioData(data);
  const len = Math.min(buf.length, Math.floor(maxSec * buf.sampleRate));
  const sr = buf.sampleRate;
  const hop = Math.round((HOP * sr) / SR);
  // mono mix
  const x = new Float32Array(len);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) x[i] += d[i] / buf.numberOfChannels;
  }
  // energy per hop: full band and low band (one-pole low-pass ~150 Hz)
  const n = Math.floor(len / hop);
  if (n < 50) return null;
  const full = new Float32Array(n);
  const low = new Float32Array(n);
  const a = Math.exp((-2 * Math.PI * 150) / sr);
  let lp = 0;
  for (let k = 0; k < n; k++) {
    let ef = 0;
    let el = 0;
    for (let i = k * hop, e = i + hop; i < e; i++) {
      const v = x[i];
      lp = a * lp + (1 - a) * v;
      ef += v * v;
      el += lp * lp;
    }
    full[k] = Math.log(1e-6 + ef / hop);
    low[k] = Math.log(1e-6 + el / hop);
  }
  // onset strength: how much louder than the last ~35 ms
  const env = new Float32Array(n);
  for (let k = 3; k < n; k++) {
    const rf = full[k] - (full[k - 1] + full[k - 2] + full[k - 3]) / 3;
    const rl = low[k] - (low[k - 1] + low[k - 2] + low[k - 3]) / 3;
    env[k] = Math.max(0, rf) + 1.3 * Math.max(0, rl);
  }
  const dt = hop / sr;
  // peaks above a moving threshold (mean + 1.2·std over ±0.75 s), at least 90 ms apart
  const W = Math.round(0.75 / dt);
  const hits: Hit[] = [];
  let sum = 0;
  let sq = 0;
  let lo = 0;
  let hi = 0;
  for (let k = 0; k < n; k++) {
    while (hi < Math.min(n, k + W)) { sum += env[hi]; sq += env[hi] * env[hi]; hi++; }
    while (lo < k - W) { sum -= env[lo]; sq -= env[lo] * env[lo]; lo++; }
    const cnt = hi - lo;
    const mean = sum / cnt;
    const sd = Math.sqrt(Math.max(0, sq / cnt - mean * mean));
    const v = env[k];
    if (v <= mean + 1.2 * sd || v < 0.15) continue;
    let peak = true;
    for (let j = Math.max(0, k - 4); j <= Math.min(n - 1, k + 4); j++) if (env[j] > v) { peak = false; break; }
    if (!peak) continue;
    const t = k * dt;
    const last = hits[hits.length - 1];
    if (last && t - last.t < 0.09) {
      if (v > last.s) hits[hits.length - 1] = { t, s: v };
      continue;
    }
    hits.push({ t, s: v });
  }
  if (hits.length < 4) return null;
  // tempo: autocorrelation of the onset curve over 70–180 BPM, prefer the 85–115 range a little (hip hop)
  let best = 0;
  let bestLag = Math.round(60 / 95 / dt);
  for (let lag = Math.round(60 / 180 / dt); lag <= Math.round(60 / 70 / dt); lag++) {
    let c = 0;
    for (let k = lag; k < n; k++) c += env[k] * env[k - lag];
    const bpm = 60 / (lag * dt);
    c *= bpm >= 80 && bpm <= 120 ? 1.15 : 1;
    if (c > best) { best = c; bestLag = lag; }
  }
  const period = bestLag * dt;
  // phase: grid offset that lands on the most onset energy
  let bestP = 0;
  let bestS = -1;
  for (let o = 0; o < bestLag; o++) {
    let s = 0;
    for (let k = o; k < n; k += bestLag) s += env[k] + 0.5 * (env[k - 1] ?? 0) + 0.5 * (env[k + 1] ?? 0);
    if (s > bestS) { bestS = s; bestP = o; }
  }
  const strong = hits.reduce((a2, h) => Math.max(a2, h.s), 0);
  const first = hits.find((h) => h.s > strong * 0.35)?.t ?? 0;
  return { bpm: 60 / period, period, phase: bestP * dt, hits, start: first, duration: len / sr };
}

/** The strongest hit within ±win of t (null if none). */
export function hitNear(map: BeatMap, t: number, win: number): Hit | null {
  let best: Hit | null = null;
  for (const h of map.hits) {
    if (h.t < t - win) continue;
    if (h.t > t + win) break;
    if (!best || h.s > best.s) best = h;
  }
  return best;
}
