/**
 * 3D LUTs: a few built-in looks plus .cube files the user imports (copied into the app's LUT folder).
 * A LUT is referenced by 'builtin:<id>' or by the imported file's path. Preview applies it on the GPU (lutgl.ts),
 * export writes a .cube with the strength baked in and lets FFmpeg's lut3d do the same thing.
 */
import { useSyncExternalStore } from 'react';
import type { Project } from '../../shared/types';
import { api, update } from './store';

export interface Lut {
  size: number;
  /** r,g,b triplets, red fastest, values 0..1 (domain already normalised) */
  data: Float32Array;
}
export interface LutEntry {
  ref: string;
  name: string;
  builtin?: boolean;
}

// ---------------------------------------------------------------- built-in looks
type RGB = [number, number, number];
const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const sat = (c: RGB, s: number): RGB => {
  const l = luma(...c);
  return [l + (c[0] - l) * s, l + (c[1] - l) * s, l + (c[2] - l) * s];
};
/** gentle S-curve around mid grey, k = strength */
const scurve = (v: number, k: number) => {
  const x = clamp(v);
  const s = x * x * (3 - 2 * x);
  return x + (s - x) * k;
};
const lift = (v: number, black: number, white: number) => black + v * (white - black);
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

const BUILTIN: { id: string; name: string; fn: (r: number, g: number, b: number) => RGB }[] = [
  {
    id: 'teal-orange',
    name: 'Teal & Orange',
    fn: (r, g, b) => {
      const l = luma(r, g, b);
      const t = smooth(0.15, 0.75, l) - 0.5; // −0.5 shadows … +0.5 highlights
      let c: RGB = [r + t * 0.1, g + t * 0.015, b - t * 0.13];
      c = sat(c, 1.12);
      return [scurve(c[0], 0.35), scurve(c[1], 0.35), scurve(c[2], 0.35)];
    },
  },
  {
    id: 'warm-film',
    name: 'Warm Film',
    fn: (r, g, b) => {
      let c: RGB = sat([r * 1.035, g * 1.005, b * 0.93], 0.88);
      c = [scurve(c[0], 0.45), scurve(c[1], 0.45), scurve(c[2], 0.45)];
      return [lift(c[0], 0.045, 0.97), lift(c[1], 0.035, 0.96), lift(c[2], 0.03, 0.92)];
    },
  },
  {
    id: 'cool-night',
    name: 'Cool Night',
    fn: (r, g, b) => {
      let c: RGB = sat([r * 0.9, g * 0.97, b * 1.08], 0.75);
      c = [scurve(c[0], 0.3) * 0.92, scurve(c[1], 0.3) * 0.94, scurve(c[2], 0.3)];
      return [lift(c[0], 0.01, 1), lift(c[1], 0.015, 1), lift(c[2], 0.03, 1)];
    },
  },
  {
    id: 'bleach-bypass',
    name: 'Bleach Bypass',
    fn: (r, g, b) => {
      const c = sat([r, g, b], 0.45);
      return [scurve(c[0], 0.85), scurve(c[1], 0.85), scurve(c[2], 0.85)];
    },
  },
  {
    id: 'silver-mono',
    name: 'Silver B&W',
    fn: (r, g, b) => {
      const l = scurve(0.3 * r + 0.6 * g + 0.1 * b, 0.6);
      return [lift(l, 0.02, 0.98), lift(l, 0.022, 0.99), lift(l, 0.03, 1)];
    },
  },
  {
    id: 'faded-matte',
    name: 'Faded Matte',
    fn: (r, g, b) => {
      const c = sat([r, g * 1.01, b * 0.98], 0.82);
      return [lift(c[0], 0.08, 0.93), lift(c[1], 0.075, 0.93), lift(c[2], 0.085, 0.9)];
    },
  },
];

function buildBuiltin(fn: (r: number, g: number, b: number) => RGB, N = 33): Lut {
  const data = new Float32Array(N * N * N * 3);
  let i = 0;
  for (let bi = 0; bi < N; bi++)
    for (let gi = 0; gi < N; gi++)
      for (let ri = 0; ri < N; ri++) {
        const o = fn(ri / (N - 1), gi / (N - 1), bi / (N - 1));
        data[i++] = clamp(o[0]);
        data[i++] = clamp(o[1]);
        data[i++] = clamp(o[2]);
      }
  return { size: N, data };
}

// ---------------------------------------------------------------- .cube
/** Parse an Adobe/Resolve .cube 3D LUT. Returns an error message for anything it can't use. */
export function parseCube(text: string): Lut | string {
  let size = 0;
  let min: RGB = [0, 0, 0];
  let max: RGB = [1, 1, 1];
  let data: Float32Array | null = null;
  let n = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const c = line.charCodeAt(0);
    if ((c >= 48 && c <= 57) || c === 45 || c === 46) {
      if (!data) return 'No LUT_3D_SIZE before the values';
      const v = line.split(/\s+/);
      if (n + 3 > data.length) return 'More values than LUT_3D_SIZE says';
      for (let k = 0; k < 3; k++) data[n + k] = (Number(v[k]) - min[k]) / (max[k] - min[k] || 1);
      n += 3;
      continue;
    }
    const [key, ...rest] = line.split(/\s+/);
    const K = key.toUpperCase();
    if (K === 'LUT_3D_SIZE') {
      size = Number(rest[0]);
      if (!(size >= 2 && size <= 256)) return `Unsupported LUT size ${rest[0]}`;
      data = new Float32Array(size * size * size * 3);
    } else if (K === 'LUT_1D_SIZE') return '1D LUTs are not supported (only 3D .cube)';
    else if (K === 'DOMAIN_MIN') min = rest.slice(0, 3).map(Number) as RGB;
    else if (K === 'DOMAIN_MAX') max = rest.slice(0, 3).map(Number) as RGB;
  }
  if (!data) return 'Not a 3D LUT';
  if (n !== data.length) return 'The LUT is incomplete';
  return { size, data };
}

/** A .cube with the strength baked in (identity + (LUT − identity) × mix — the same as mixing the two pictures). */
export function cubeText(l: Lut, mix = 1): string {
  const N = l.size;
  const out: string[] = ['TITLE "Editor\'s Cat"', `LUT_3D_SIZE ${N}`];
  const m = Math.max(0, Math.min(1, mix));
  let i = 0;
  for (let b = 0; b < N; b++)
    for (let g = 0; g < N; g++)
      for (let r = 0; r < N; r++) {
        const id = [r / (N - 1), g / (N - 1), b / (N - 1)];
        const v = [0, 1, 2].map((k) => id[k] + (l.data[i + k] - id[k]) * m);
        out.push(`${v[0].toFixed(6)} ${v[1].toFixed(6)} ${v[2].toFixed(6)}`);
        i += 3;
      }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------- library + cache
const cache = new Map<string, Lut | string>(); // ref → LUT or error
const loading = new Set<string>();
let imported: LutEntry[] = [];
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  listeners.forEach((l) => l());
};
export const onLutsChange = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
/** re-render a component when the library or a loaded LUT changes */
export const useLuts = () => useSyncExternalStore(onLutsChange, () => version);

export const builtinLuts = (): LutEntry[] => BUILTIN.map((b) => ({ ref: `builtin:${b.id}`, name: b.name, builtin: true }));
export const importedLuts = () => imported;

export function lutName(ref: string) {
  if (ref.startsWith('builtin:')) return BUILTIN.find((b) => `builtin:${b.id}` === ref)?.name ?? ref.slice(8);
  return ref.split(/[\\/]/).pop()!.replace(/\.cube$/i, '');
}

export async function refreshLuts() {
  imported = (await api.luts()).map((x) => ({ ref: x.path, name: x.name }));
  changed();
}

/** Opens the file dialog; returns the refs that were added (and tells the user about files it couldn't use). */
export async function importLuts(): Promise<{ added: string[]; bad: string[] }> {
  const r = await api.importLuts();
  imported = r.list.map((x) => ({ ref: x.path, name: x.name }));
  for (const a of r.added) cache.delete(a);
  changed();
  return r;
}

/** Rename an imported LUT; the open project (all its timelines) follows. Returns an error text or null. */
export async function renameLut(ref: string, name: string): Promise<string | null> {
  const r = await api.renameLut(ref, name);
  if (r.error || !r.path) return r.error ?? 'Could not rename';
  if (r.list) imported = r.list.map((x) => ({ ref: x.path, name: x.name }));
  const to = r.path;
  const hit = cache.get(ref);
  if (hit) cache.set(to, hit);
  cache.delete(ref);
  if (to !== ref) {
    const swap = (fx?: { lut?: string }) => { if (fx?.lut === ref) fx.lut = to; };
    const fixLook = (o: { look?: { lut: string } }) => { if (o.look?.lut === ref) o.look.lut = to; };
    update((p) => {
      p.clips.forEach((c) => swap(c.fx));
      p.vclips.forEach((v) => swap(v.fx));
      fixLook(p);
      for (const t of p.timelines ?? []) {
        const d = (t as any).data;
        if (!d) continue;
        d.clips?.forEach((c: any) => swap(c.fx));
        d.vclips?.forEach((v: any) => swap(v.fx));
        fixLook(d);
      }
    });
  }
  changed();
  return null;
}

/** Move an imported LUT to the Trash. Clips that used it show it as missing. */
export async function deleteLut(ref: string): Promise<string | null> {
  const r = await api.deleteLut(ref);
  imported = r.list.map((x) => ({ ref: x.path, name: x.name }));
  if (!r.error) cache.set(ref, 'LUT was deleted');
  changed();
  return r.error ?? null;
}

/** Where the project uses a LUT: clips and timelines (all timelines of the open project). */
export function lutUses(p: Project, ref: string): number {
  let n = 0;
  const count = (d: { clips?: any[]; vclips?: any[]; look?: { lut: string } }) => {
    n += (d.clips ?? []).filter((c) => c.fx?.lut === ref).length + (d.vclips ?? []).filter((v) => v.fx?.lut === ref).length + (d.look?.lut === ref ? 1 : 0);
  };
  count(p);
  for (const t of p.timelines ?? []) if (t.id !== p.activeTimeline && (t as any).data) count((t as any).data);
  return n;
}

/** Load a LUT (async; cached). Null when it can't be read. */
export async function loadLut(ref: string): Promise<Lut | null> {
  const hit = cache.get(ref);
  if (hit) return typeof hit === 'string' ? null : hit;
  let res: Lut | string;
  if (ref.startsWith('builtin:')) {
    const b = BUILTIN.find((x) => `builtin:${x.id}` === ref);
    res = b ? buildBuiltin(b.fn) : 'Unknown look';
  } else {
    const text = await api.readLut(ref);
    res = text == null ? 'LUT file not found' : parseCube(text);
  }
  cache.set(ref, res);
  changed();
  return typeof res === 'string' ? null : res;
}

/** For drawing: the LUT if it's loaded, else null (and it starts loading; listeners fire when it's there). */
export function getLut(ref: string): Lut | null {
  const hit = cache.get(ref);
  if (hit) return typeof hit === 'string' ? null : hit;
  if (!loading.has(ref)) {
    loading.add(ref);
    void loadLut(ref).finally(() => loading.delete(ref));
  }
  return null;
}

/** Why a LUT can't be used (missing file, bad .cube), or null when fine / not loaded yet. */
export function lutError(ref: string): string | null {
  const hit = cache.get(ref);
  return typeof hit === 'string' ? hit : null;
}
