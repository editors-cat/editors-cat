import type { AudioItem, CutDis, LayerClip, MediaInfo, OverlayItem, Project, TextStyle, VideoClip } from '../../shared/types';
import { NEUTRAL_FX } from '../../shared/types';
import { uid } from './store';

export const clipDur = (c: VideoClip) => Math.max(0, c.out - c.in);

/** Effective cross-dissolve length between clip i-1 and clip i (clamped to half of either clip). */
export function xfadeAt(p: Project, i: number): number {
  if (i <= 0 || i >= p.clips.length || (p.clips[i].gap ?? 0) > 0) return 0;
  const x = p.clips[i].xfade ?? 0;
  if (x <= 0) return 0;
  return Math.max(0, Math.min(x, clipDur(p.clips[i - 1]), clipDur(p.clips[i])));
}

export function clipStarts(p: Project): number[] {
  const out: number[] = [];
  let end = 0;
  p.clips.forEach((c, i) => {
    const s = Math.max(0, end + (c.gap ?? 0) - xfadeAt(p, i));
    out.push(s);
    end = s + clipDur(c);
  });
  return out;
}

export function videoEnd(p: Project) {
  const st = clipStarts(p);
  return st.length ? st[st.length - 1] + clipDur(p.clips[p.clips.length - 1]) : 0;
}

export function layerEnd(c: LayerClip) {
  return c.start + c.duration;
}

export function totalDuration(p: Project) {
  let t = videoEnd(p);
  for (const o of p.overlays) t = Math.max(t, o.start + o.duration);
  for (const a of p.audio) t = Math.max(t, a.start + a.duration);
  for (const v of p.vclips ?? []) t = Math.max(t, layerEnd(v));
  return t;
}

/** Main-track clip at t (during a cross dissolve: the incoming clip). */
export function clipAt(p: Project, t: number): { clip: VideoClip; index: number; start: number } | null {
  const st = clipStarts(p);
  for (let i = p.clips.length - 1; i >= 0; i--) {
    if (t >= st[i] && t < st[i] + clipDur(p.clips[i])) return { clip: p.clips[i], index: i, start: st[i] };
  }
  return null;
}

/** All main-track clips visible at t (two during a cross dissolve), outgoing first; mix = incoming opacity. */
export function clipsAt(p: Project, t: number): { clip: VideoClip; index: number; start: number; mix: number }[] {
  const st = clipStarts(p);
  const out: { clip: VideoClip; index: number; start: number; mix: number }[] = [];
  for (let i = 0; i < p.clips.length; i++) {
    if (t >= st[i] && t < st[i] + clipDur(p.clips[i])) {
      const x = xfadeAt(p, i);
      out.push({ clip: p.clips[i], index: i, start: st[i], mix: x > 0 ? Math.min(1, (t - st[i]) / x) : 1 });
    }
  }
  return out;
}

/** Upper-track clips visible at t, bottom track first. */
export function layersAt(p: Project, t: number): LayerClip[] {
  return layerSpans(p).filter((v) => t >= v.start && t < layerEnd(v)).sort((a, b) => a.track - b.track || a.start - b.start);
}

/** What a cut joins: two Video 1 clips, two touching clips on an upper track, or two touching sounds on one audio track
 *  (`id` = the later one, which carries the dissolve). */
export type CutPair = { kind: 'v1' | 'layer' | 'audio'; id: string; edge?: 'in' | 'out' };
/** `edge` set: not a cut but a fade from/to black (or silence) at that edge of the item — same block, same rules. */
export const samePair = (x: CutPair, y: CutPair) => x.id === y.id && x.kind === y.kind && x.edge === y.edge;

/** A cut and what a dissolve on it may use: the spare frames past it on each side (never more than half a clip). */
export type CutInfo = { pair: CutPair; a: string; b: string; cut: number; maxL: number; maxR: number; dis?: CutDis };

const spare = (p: Project, mediaId: string) => {
  const m = p.media.find((x) => x.id === mediaId);
  return m?.kind === 'video' || m?.kind === 'audio' ? m.duration : Infinity; // a still has frames to spare forever
};

/**
 * A fade at an item's edge as a transition with black (or silence) on the other side: `l`/`r` are its seconds before
 * and after the edge. Inside the item it's the plain fade; past the edge it reaches into empty space on the
 * item's spare frames — never into a neighbour, never past the end of the film.
 */
function edgeInfo(p: Project, pair: CutPair): CutInfo | null {
  const half = 0.5 / (p.settings.fps || 30);
  const isIn = pair.edge === 'in';
  type It = { start: number; dur: number; head: number; tail: number; fi: number; fo: number; pre: number; post: number };
  let it: It | null = null;
  let before = 0; // empty space before the In edge (minus what the previous item's fade already took)
  let after = 0;
  const total = totalDuration(p);
  const fromList = <T extends { id: string; mediaId: string; start: number; duration: number; in: number; fadeIn: number; fadeOut: number; fadePre?: number; fadePost?: number }>(list: T[], same: (o: T) => boolean) => {
    const x = list.find((o) => o.id === pair.id);
    if (!x) return;
    const sp = spare(p, x.mediaId);
    it = { start: x.start, dur: x.duration, head: sp === Infinity ? Infinity : x.in, tail: Math.max(0, sp - x.in - x.duration), fi: x.fadeIn, fo: x.fadeOut, pre: x.fadePre ?? 0, post: x.fadePost ?? 0 };
    let prevEnd = 0, prevPost = 0, nextStart = Infinity, nextPre = 0;
    for (const o of list) {
      if (o.id === x.id || !same(o)) continue;
      const e = o.start + o.duration;
      if (e <= x.start + half && e >= prevEnd) { prevEnd = e; prevPost = o.fadePost ?? 0; }
      if (o.start >= x.start + x.duration - half && o.start < nextStart) { nextStart = o.start; nextPre = o.fadePre ?? 0; }
    }
    before = x.start - prevEnd - prevPost;
    after = (nextStart === Infinity ? total : nextStart) - (x.start + x.duration) - nextPre;
  };
  if (pair.kind === 'v1') {
    const i = p.clips.findIndex((c) => c.id === pair.id);
    if (i < 0) return null;
    const c = p.clips[i];
    const nx = p.clips[i + 1];
    const sp = spare(p, c.mediaId);
    it = { start: clipStarts(p)[i], dur: clipDur(c), head: sp === Infinity ? Infinity : c.in, tail: Math.max(0, sp - c.out), fi: c.fadeIn, fo: c.fadeOut, pre: c.fadePre ?? 0, post: c.fadePost ?? 0 };
    before = (c.gap ?? 0) - (i > 0 ? p.clips[i - 1].fadePost ?? 0 : 0);
    after = nx ? (nx.gap ?? 0) - (nx.fadePre ?? 0) : 0; // past the last clip would make the film longer
  } else if (pair.kind === 'layer') {
    const v = p.vclips.find((o) => o.id === pair.id);
    if (v) fromList(p.vclips, (o) => o.track === v.track);
  } else {
    const lanes = assignLanes(p.audio);
    fromList(p.audio, (o) => lanes.get(o.id) === lanes.get(pair.id));
  }
  const x = it as It | null;
  if (!x) return null;
  const room = (n: number) => Math.max(0, n);
  return isIn
    ? { pair, a: pair.id, b: pair.id, cut: x.start, maxL: room(Math.min(x.head, before)), maxR: room(x.dur - x.fo), dis: { l: x.pre, r: x.fi } }
    : { pair, a: pair.id, b: pair.id, cut: x.start + x.dur, maxL: room(x.dur - x.fi), maxR: room(Math.min(x.tail, after)), dis: { l: x.fo, r: x.post } };
}

/** The cut a dissolve sits on (or the edge a fade sits on), or null when the two items don't touch. */
export function cutInfo(p: Project, pair: CutPair): CutInfo | null {
  if (pair.edge) return edgeInfo(p, pair);
  const half = 0.5 / (p.settings.fps || 30);
  if (pair.kind === 'v1') {
    const i = p.clips.findIndex((c) => c.id === pair.id);
    if (i < 1 || (p.clips[i].gap ?? 0) > 0) return null;
    const a = p.clips[i - 1];
    const b = p.clips[i];
    const tailA = Math.max(0, spare(p, a.mediaId) - a.out);
    return { pair, a: a.id, b: b.id, cut: clipStarts(p)[i], maxL: Math.min(b.in, clipDur(a) / 2), maxR: Math.min(tailA, clipDur(b) / 2), dis: b.dis };
  }
  if (pair.kind === 'layer') {
    const b = p.vclips.find((v) => v.id === pair.id);
    const a = b && p.vclips.find((o) => o.track === b.track && o.id !== b.id && Math.abs(o.start + o.duration - b.start) < half);
    if (!a || !b) return null;
    const tailA = Math.max(0, spare(p, a.mediaId) - (a.in + a.duration));
    const headB = spare(p, b.mediaId) === Infinity ? Infinity : b.in;
    return { pair, a: a.id, b: b.id, cut: b.start, maxL: Math.min(headB, a.duration / 2), maxR: Math.min(tailA, b.duration / 2), dis: b.dis };
  }
  const b = p.audio.find((x) => x.id === pair.id);
  if (!b) return null;
  const lanes = assignLanes(p.audio);
  const ln = lanes.get(b.id);
  const a = p.audio.find((o) => o.id !== b.id && lanes.get(o.id) === ln && Math.abs(o.start + o.duration - b.start) < half);
  if (!a) return null;
  const tailA = Math.max(0, spare(p, a.mediaId) - (a.in + a.duration));
  return { pair, a: a.id, b: b.id, cut: b.start, maxL: Math.min(b.in, a.duration / 2), maxR: Math.min(tailA, b.duration / 2), dis: b.dis };
}

/** A dissolve as it can play on its cut: seconds before (l) and after (r) it, within the spare frames. */
export function fitDis(info: CutInfo | null, d = info?.dis): CutDis | null {
  if (!info || !d) return null;
  const l = Math.max(0, Math.min(d.l, info.maxL));
  const r = Math.max(0, Math.min(d.r, info.maxR));
  return l + r > 1e-4 ? { l, r } : null;
}

export const disAt = (p: Project, pair: CutPair) => fitDis(cutInfo(p, pair));

const spanCache = new WeakMap<object, LayerSpan[]>();
export type LayerSpan = LayerClip & { sndIn?: number; sndOut?: number };
/**
 * Upper-track clips as they play: across a dissolve the outgoing clip runs on past the cut (at full strength) and
 * the incoming one starts before it and fades in — the clips in the edit stay exactly as they are.
 */
export function layerSpans(p: Project): LayerSpan[] {
  const vc = p.vclips ?? [];
  const hit = spanCache.get(vc);
  if (hit) return hit;
  const out: LayerSpan[] = vc.map((v) => ({ ...v }));
  vc.forEach((v, k) => {
    if (!v.dis) return;
    const info = cutInfo(p, { kind: 'layer', id: v.id });
    const d = fitDis(info);
    if (!info || !d) return;
    const a = out[vc.findIndex((o) => o.id === info.a)];
    const b = out[k];
    a.duration += d.r;
    a.fadeOut = 0;
    a.sndOut = d.l + d.r; // the picture stays under the incoming clip, its sound crossfades
    b.start -= d.l;
    b.in -= d.l;
    b.duration += d.l;
    b.fadeIn = d.l + d.r;
    b.sndIn = d.l + d.r;
  });
  vc.forEach((v, k) => reachEdges(p, out[k], 'layer'));
  for (const v of out) delete v.dis;
  spanCache.set(vc, out);
  return out;
}

/** A fade reaching past an item's edge: the item plays on (or starts early) into the empty space, fading there. */
function reachEdges(p: Project, o: { id: string; start: number; in: number; duration: number; fadeIn: number; fadeOut: number; fadePre?: number; fadePost?: number }, kind: 'layer' | 'audio') {
  if (o.fadePre) {
    const pre = Math.min(o.fadePre, edgeInfo(p, { kind, id: o.id, edge: 'in' })?.maxL ?? 0);
    o.start -= pre;
    o.in -= pre;
    o.duration += pre;
    o.fadeIn += pre;
  }
  if (o.fadePost) {
    const post = Math.min(o.fadePost, edgeInfo(p, { kind, id: o.id, edge: 'out' })?.maxR ?? 0);
    o.duration += post;
    o.fadeOut += post;
  }
}

export type AudioSpan = AudioItem & { eqIn?: boolean; eqOut?: boolean };
const audioCache = new WeakMap<AudioItem[], AudioSpan[]>();
/** Sounds as they play: across a dissolve on a sound cut both run into their spare frames and crossfade (equal power). */
export function audioSpans(p: Project): AudioSpan[] {
  const hit = audioCache.get(p.audio);
  if (hit) return hit;
  const out: AudioSpan[] = p.audio.map((a) => ({ ...a }));
  p.audio.forEach((x, k) => {
    if (!x.dis) return;
    const info = cutInfo(p, { kind: 'audio', id: x.id });
    const d = fitDis(info);
    if (!info || !d) return;
    const a = out[p.audio.findIndex((o) => o.id === info.a)];
    const b = out[k];
    a.duration += d.r;
    a.fadeOut = d.l + d.r;
    a.eqOut = true;
    b.start -= d.l;
    b.in -= d.l;
    b.duration += d.l;
    b.fadeIn = d.l + d.r;
    b.eqIn = true;
  });
  p.audio.forEach((a, k) => reachEdges(p, out[k], 'audio'));
  for (const a of out) delete a.dis;
  audioCache.set(p.audio, out);
  return out;
}

/** Audio track of every sound. */
export const audioLanes = (p: Project) => assignLanes(p.audio);

/**
 * The project as it plays: dissolves become real overlaps (Video 1: the outgoing clip runs on, the incoming one starts
 * early — same timing as the edit). Cuts and clip lengths in the edit itself never change for a dissolve.
 */
function withDissolves(p: Project): Project {
  const reach = (o: { fadePre?: number; fadePost?: number }) => !!(o.fadePre || o.fadePost);
  const any = p.clips.some((c) => c.dis || reach(c)) || p.vclips.some((v) => v.dis || reach(v)) || p.audio.some((a) => a.dis || reach(a));
  if (!any) return p;
  const clips = p.clips.map((c) => ({ ...c }));
  p.clips.forEach((c, i) => {
    if (!c.dis) return;
    const d = fitDis(cutInfo(p, { kind: 'v1', id: c.id }));
    if (!d) return;
    clips[i - 1].out += d.r;
    clips[i].in -= d.l;
    clips[i].xfade = d.l + d.r;
  });
  p.clips.forEach((c, i) => {
    // fades reaching into the black between clips: the clip plays on (or starts early) into it
    if (c.fadePre) {
      const pre = Math.min(c.fadePre, edgeInfo(p, { kind: 'v1', id: c.id, edge: 'in' })?.maxL ?? 0);
      clips[i].in -= pre;
      clips[i].gap = (clips[i].gap ?? 0) - pre;
      clips[i].fadeIn += pre;
    }
    if (c.fadePost && clips[i + 1]) {
      const post = Math.min(c.fadePost, edgeInfo(p, { kind: 'v1', id: c.id, edge: 'out' })?.maxR ?? 0);
      clips[i].out += post;
      clips[i + 1].gap = (clips[i + 1].gap ?? 0) - post;
      clips[i].fadeOut += post;
    }
  });
  for (const c of clips) delete c.dis;
  return { ...p, clips, vclips: layerSpans(p), audio: audioSpans(p) };
}

/** Old projects: a Video 1 dissolve used to overlap the clips. Same picture, now as a dissolve on a cut in its middle. */
export function migrateDissolves(p: Project) {
  const fps = p.settings.fps || 30;
  p.clips.forEach((b, i) => {
    const x = b.xfade ?? 0;
    delete b.xfade;
    if (i < 1 || x <= 0 || (b.gap ?? 0) > 0) return;
    const a = p.clips[i - 1];
    const r = Math.round((x * fps) / 2) / fps; // after the new cut
    const l = x - r;
    a.out -= r;
    b.in += l;
    b.dis = { l, r };
    // its linked sounds get the same dissolve
    for (const sb of p.audio) if (sb.link === b.id && p.audio.some((sa) => sa.link === a.id && (sa.lane ?? 0) === (sb.lane ?? 0))) sb.dis = { l, r };
  });
  for (const v of p.vclips) {
    const old = (v as LayerClip & { xfade?: number }).xfade;
    if (old) {
      delete (v as LayerClip & { xfade?: number }).xfade;
      v.dis = { l: old / 2, r: old / 2 };
    }
  }
}

/** Box of a layer clip in px for a W×H frame. */
export function layerBox(v: LayerClip, m: MediaInfo | undefined, W: number, H: number) {
  const ar = m && m.width && m.height ? m.width / m.height : 16 / 9;
  const w = v.scale * W;
  const h = w / ar;
  return { x: v.x * W - w / 2, y: v.y * H - h / 2, w, h };
}

export function newLayerClip(m: MediaInfo, start: number, track: number, settings: { width: number; height: number }, range?: SrcRange): LayerClip {
  const ar = m.width && m.height ? m.width / m.height : 16 / 9;
  const par = settings.width / settings.height;
  const r = m.kind === 'video' ? range : undefined;
  return {
    id: uid(), mediaId: m.id, track, start, in: r?.in ?? 0, duration: r ? r.out - r.in : m.kind === 'image' ? 5 : m.duration,
    volume: 1, muted: false, fadeIn: 0, fadeOut: 0, x: 0.5, y: 0.5, scale: ar >= par ? 1 : ar / par, opacity: 1,
  };
}

/** Renumber upper tracks to 2, 3, … without gaps. */
export function compactTracks(p: Project) {
  const used = [...new Set(p.vclips.map((v) => v.track))].sort((a, b) => a - b);
  const map = new Map(used.map((t, i) => [t, i + 2]));
  for (const v of p.vclips) v.track = map.get(v.track)!;
}

/** Greedy lane assignment so items that overlap in time get separate lanes. */
export function assignLanes<T extends { id: string; start: number; duration: number; lane?: number }>(items: T[], mates?: Map<string, string>): Map<string, number> {
  // items the user put on a row are placed first, then the rest fill the first free row
  const sorted = [...items].sort((a, b) => (a.lane === undefined ? 1 : 0) - (b.lane === undefined ? 1 : 0) || a.start - b.start || a.id.localeCompare(b.id));
  const rows: [number, number, string][][] = [];
  const out = new Map<string, number>();
  for (const it of sorted) {
    const s = it.start + 1e-6;
    const e = it.start + it.duration - 1e-6;
    let lane = Math.max(0, it.lane ?? 0);
    while ((rows[lane] ?? []).some(([a, b, id]) => s < b && e > a && mates?.get(it.id) !== id)) lane++;
    (rows[lane] ??= []).push([it.start, it.start + it.duration, it.id]);
    out.set(it.id, lane);
  }
  return out;
}

/** Render order shared by preview and export: blurs → graphics (by lane) → titles (by lane). */
export function overlayOrder(p: Project) {
  const blurs = p.overlays.filter((o) => o.type === 'blur');
  const images = p.overlays.filter((o) => o.type === 'image');
  const texts = p.overlays.filter((o) => o.type === 'text');
  const il = assignLanes(images);
  const tl = assignLanes(texts);
  const byLane = (arr: OverlayItem[], lanes: Map<string, number>) => {
    const n = Math.max(0, ...arr.map((o) => lanes.get(o.id)! + 1));
    return Array.from({ length: n }, (_, i) => arr.filter((o) => lanes.get(o.id) === i).sort((a, b) => a.start - b.start));
  };
  return { blurs, imageLayers: byLane(images, il), textLayers: byLane(texts, tl) };
}

/** Gain of a fade at `local` seconds into an item; `eq` ramps are equal-power (the halves of a crossfade). */
export function fadeGain(local: number, dur: number, fadeIn: number, fadeOut: number, eqIn = false, eqOut = false) {
  let g = 1;
  const ramp = (x: number, eq: boolean) => (eq ? Math.sin((Math.max(0, Math.min(1, x)) * Math.PI) / 2) : x);
  if (fadeIn > 0 && local < fadeIn) g = Math.min(g, ramp(local / fadeIn, eqIn));
  if (fadeOut > 0 && local > dur - fadeOut) g = Math.min(g, ramp((dur - local) / fadeOut, eqOut));
  return Math.max(0, Math.min(1, g));
}

export const DEFAULT_TEXT: TextStyle = {
  fontFamily: 'Helvetica Neue, Arial, sans-serif',
  fontSize: 72,
  color: '#ffffff',
  bold: true,
  italic: false,
  align: 'center',
  bgColor: '#000000',
  bgOpacity: 0,
  outlineColor: '#000000',
  outlineWidth: 0,
  shadow: true,
  maxWidth: 0.85,
};

export const SUBTITLE_TEXT: TextStyle = {
  ...DEFAULT_TEXT,
  fontSize: 46,
  bold: false,
  outlineWidth: 3,
  shadow: false,
  bgOpacity: 0,
  maxWidth: 0.8,
};

export function newClip(m: MediaInfo): VideoClip {
  return {
    id: uid(),
    mediaId: m.id,
    in: 0,
    out: m.kind === 'image' ? 5 : m.duration,
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    fit: 'fit',
    fx: { ...NEUTRAL_FX },
  };
}

/** Add a clip to the main track; a video's sound goes onto the Audio track, linked to it. */
/** Part of a source file chosen in the source viewer (seconds in the file). */
export type SrcRange = { in: number; out: number };

export function placeClip(p: Project, m: MediaInfo, idx = p.clips.length, range?: SrcRange): VideoClip {
  const c = newClip(m);
  if (range && m.kind === 'video') {
    c.in = range.in;
    c.out = range.out;
  }
  p.clips.splice(idx, 0, c);
  attachSound(p, c, m);
  return c;
}

export function newAudio(m: MediaInfo, start: number, range?: SrcRange): AudioItem {
  return { id: uid(), mediaId: m.id, start, in: range?.in ?? 0, duration: range ? range.out - range.in : m.duration, volume: 1, fadeIn: 0, fadeOut: 0 };
}

/** Audio track for something newly added: a track of its own below the existing ones (A1 if there is no sound yet). */
export function newAudioLane(p: Project) {
  if (!p.audio.length) return 0;
  return Math.max(...audioLanes(p).values()) + 1;
}
/** Track key of audio track `lane` (0 = A1): 'a1', 'a2', … */
export const audioTrackKey = (lane: number) => `a${lane + 1}`;

// ---------- linked sound (a video clip's audio on the Audio track) ----------

/** Where a video clip (main track or upper track) sits on the timeline. */
export function clipSpan(p: Project, id: string, starts?: number[]): { start: number; in: number; dur: number } | null {
  const i = p.clips.findIndex((c) => c.id === id);
  if (i >= 0) return { start: (starts ?? clipStarts(p))[i], in: p.clips[i].in, dur: clipDur(p.clips[i]) };
  const v = p.vclips.find((x) => x.id === id);
  return v ? { start: v.start, in: v.in, dur: v.duration } : null;
}

/** Recompute a linked item's offsets from its current start/in/duration (after it was edited on its own). */
export function relinkAudio(p: Project, a: AudioItem, starts?: number[]) {
  const s = a.link ? clipSpan(p, a.link, starts) : null;
  if (!s) {
    delete a.link;
    delete a.lk;
    return;
  }
  const off = a.start - s.start;
  a.lk = { off, slip: a.in - s.in - off, endOff: a.start + a.duration - (s.start + s.dur) };
}

const sameLk = (a: AudioItem['lk'], b: AudioItem['lk']) => !!a && !!b && a.off === b.off && a.endOff === b.endOff && a.slip === b.slip;

/**
 * Keep linked sound under its picture. Runs after every edit: an item that was moved/trimmed by itself
 * gets new offsets (J/L cuts); otherwise it follows its clip (reorder, trim, ripple, move to Video 2).
 */
export function syncLinks(p: Project, prev?: Project) {
  if (!p.audio.some((a) => a.link)) return;
  const starts = clipStarts(p);
  for (const a of p.audio) {
    if (!a.link) continue;
    const s = clipSpan(p, a.link, starts);
    if (!s) {
      delete a.link; // its clip is gone: the sound stays where it is
      delete a.lk;
      continue;
    }
    const pa = prev?.audio.find((x) => x.id === a.id);
    const edited = !a.lk || (!!pa && sameLk(pa.lk, a.lk) && (pa.start !== a.start || pa.in !== a.in || pa.duration !== a.duration));
    if (edited) relinkAudio(p, a, starts);
    const { off, endOff, slip } = a.lk!;
    let start = s.start + off;
    let inn = s.in + off + slip;
    let dur = s.dur - off + endOff;
    if (inn < 0) {
      start -= inn;
      dur += inn;
      inn = 0;
    }
    if (start < 0) {
      inn -= start;
      dur += start;
      start = 0;
    }
    const m = p.media.find((x) => x.id === a.mediaId);
    if (m && m.duration > 0) dur = Math.min(dur, m.duration - inn);
    a.start = start;
    a.in = inn;
    a.duration = Math.max(0.04, dur);
  }
}

/** Put a video's sound on the Audio track, linked to the clip (new clips, or "Separate audio"). */
export function attachSound(p: Project, clip: VideoClip | LayerClip, m: MediaInfo): AudioItem | null {
  if (m.kind !== 'video' || !m.hasAudio || clip.detached) return null;
  const a: AudioItem = {
    id: uid(), mediaId: m.id, start: 0, in: 0, duration: 0, volume: clip.volume, muted: clip.muted || undefined,
    fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, link: clip.id, lk: { off: 0, endOff: 0, slip: 0 },
  };
  clip.detached = true;
  p.audio.push(a);
  return a;
}

/** Items that belong together with `id` (a clip and its sound). */
export function partnersOf(p: Project, id: string): { kind: 'clip' | 'vclip' | 'audio'; id: string }[] {
  const out: { kind: 'clip' | 'vclip' | 'audio'; id: string }[] = [];
  const a = p.audio.find((x) => x.id === id);
  const clipId = a?.link ?? id;
  if (a?.link) {
    if (p.clips.some((c) => c.id === clipId)) out.push({ kind: 'clip', id: clipId });
    else if (p.vclips.some((v) => v.id === clipId)) out.push({ kind: 'vclip', id: clipId });
  }
  for (const x of p.audio) if (x.link === clipId && x.id !== id) out.push({ kind: 'audio', id: x.id });
  return out;
}

/** After a clip was split: its linked sound is split too (`together`) or just re-anchored. */
function splitSound(p: Project, leftId: string, rightId: string, t: number, together: boolean) {
  for (const a of p.audio.filter((x) => x.link === leftId)) {
    if (together && t > a.start + 0.02 && t < a.start + a.duration - 0.02) {
      const r: AudioItem = structuredClone(a);
      r.id = uid();
      r.link = rightId;
      r.start = t;
      r.in = a.in + (t - a.start);
      r.duration = a.start + a.duration - t;
      r.fadeIn = 0;
      a.duration = t - a.start;
      a.fadeOut = 0;
      p.audio.push(r);
      relinkAudio(p, r);
    } else if (together && a.start >= t - 0.02) a.link = rightId;
    relinkAudio(p, a);
  }
}

/** Timecode MM:SS:FF (HH:MM:SS:FF from an hour), counted in frames of `fps` (non-drop). */
export function fmtTime(t: number, fps = 30) {
  if (!isFinite(t) || t < 0) t = 0;
  const base = Math.round(fps);
  const n = Math.floor(t * fps + 1e-4);
  const fr = n % base;
  const sec = Math.floor(n / base);
  const s = sec % 60;
  const m = Math.floor(sec / 60) % 60;
  const h = Math.floor(sec / 3600);
  const p2 = (x: number) => String(x).padStart(2, '0');
  return `${h ? `${p2(h)}:` : ''}${p2(m)}:${p2(s)}:${p2(fr)}`;
}

/** Round a time to the nearest frame of `fps`. */
export const toFrame = (t: number, fps: number) => Math.round(t * fps + 1e-7) / fps;

/**
 * Parse what was typed into a timecode field. Accepts HH:MM:SS:FF / MM:SS:FF / SS:FF,
 * plain digits read right-aligned like an NLE ("112" = 1 s 12 f, "10000" = 1 min), "12f" frames,
 * "1.5s" seconds, and +N / -N frames relative to `cur`. Returns null if it can't be read.
 */
export function parseTime(str: string, fps: number, cur = 0): number | null {
  const s = str.trim().replace(/[;.,](?=\d+$)/, ':').replace(/\s+/g, '');
  if (!s) return null;
  const base = Math.round(fps);
  const fromParts = (parts: number[]) => {
    const [ff = 0, ss = 0, mm = 0, hh = 0] = [...parts].reverse();
    return ((hh * 3600 + mm * 60 + ss) * base + ff) / fps;
  };
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^([+-])(\d+)f?$/i))) return Math.max(0, cur + (m[1] === '-' ? -1 : 1) * Number(m[2]) / fps);
  if ((m = s.match(/^(\d+)f$/i))) return Number(m[1]) / fps;
  if ((m = s.match(/^(\d+(?:\.\d+)?)s$/i))) return toFrame(Number(m[1]), fps);
  if (/^\d+(:\d+){1,3}$/.test(s)) return fromParts(s.split(':').map(Number));
  if (/^\d+$/.test(s)) {
    const d = s.padStart(Math.ceil(s.length / 2) * 2, '0');
    return fromParts(d.match(/\d\d/g)!.map(Number));
  }
  return null;
}

/**
 * Keep every time in the project on the frame grid of the project fps
 * (positions, in/out points, durations, fades, dissolves, marks). Runs on every edit.
 */
export function quantize(p: Project) {
  const fps = p.settings.fps;
  if (!(fps > 0)) return;
  const f = 1 / fps;
  const q = (t: number) => toFrame(t, fps);
  const mediaDur = (id: string) => {
    const m = p.media.find((x) => x.id === id);
    return m && m.kind !== 'image' && m.duration > 0 ? m.duration : Infinity; // stills have no length
  };
  const fades = (o: { fadeIn: number; fadeOut: number; dis?: CutDis; fadePre?: number; fadePost?: number }) => {
    o.fadeIn = q(o.fadeIn);
    o.fadeOut = q(o.fadeOut);
    if (o.fadePre !== undefined) o.fadePre = q(o.fadePre) || undefined;
    if (o.fadePost !== undefined) o.fadePost = q(o.fadePost) || undefined;
    if (o.dis) o.dis = { l: q(o.dis.l), r: q(o.dis.r) };
  };
  migrateDissolves(p);
  for (const c of p.clips) {
    const md = mediaDur(c.mediaId);
    c.in = q(c.in);
    c.out = Math.min(q(c.out), md);
    if (c.out - c.in < f) c.out = Math.min(c.in + f, md);
    if (c.gap) c.gap = q(c.gap) || undefined;
    fades(c);
  }
  for (const v of p.vclips) {
    v.start = q(v.start);
    v.in = q(v.in);
    v.duration = Math.max(f, Math.min(q(v.duration), mediaDur(v.mediaId) - v.in));
    fades(v);
  }
  for (const a of p.audio) {
    a.start = q(a.start);
    a.in = q(a.in);
    a.duration = Math.max(f, Math.min(q(a.duration), mediaDur(a.mediaId) - a.in));
    if (a.lk) a.lk = { off: q(a.lk.off), endOff: q(a.lk.endOff), slip: q(a.lk.slip) };
    fades(a);
  }
  for (const o of p.overlays) {
    o.start = q(o.start);
    o.duration = Math.max(f, q(o.duration));
    if ('fadeIn' in o) fades(o as { fadeIn: number; fadeOut: number });
  }
  for (const k of p.markers ?? []) k.t = Math.max(0, q(k.t));
  if (p.marks) {
    if (p.marks.in !== undefined) p.marks.in = q(p.marks.in);
    if (p.marks.out !== undefined) p.marks.out = q(p.marks.out);
  }
}

/** Length as 0:15, 4:05, 1:02:00 (whole seconds). */
export function fmtDur(t: number) {
  const s = Math.floor(Math.max(0, t) + 1e-6);
  const p = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`;
}

export function fmtSec(t: number) {
  return `${t.toFixed(2)}s`;
}

/** Split whatever is at time t (selected item preferred). Returns true if something was split. */
export function splitAt(p: Project, t: number, selId?: string, linked = true): boolean {
  const ov = p.overlays.find((o) => o.id === selId) || null;
  if (ov && t > ov.start + 0.05 && t < ov.start + ov.duration - 0.05) {
    const right = structuredClone(ov);
    right.id = uid();
    right.start = t;
    right.duration = ov.start + ov.duration - t;
    ov.duration = t - ov.start;
    p.overlays.push(right);
    return true;
  }
  const au = p.audio.find((a) => a.id === selId) || null;
  if (au && t > au.start + 0.05 && t < au.start + au.duration - 0.05) {
    const right = structuredClone(au);
    right.id = uid();
    right.start = t;
    right.in = au.in + (t - au.start);
    right.duration = au.start + au.duration - t;
    au.duration = t - au.start;
    p.audio.push(right);
    if (au.link) {
      relinkAudio(p, au);
      relinkAudio(p, right);
    }
    return true;
  }
  const lc = p.vclips.find((v) => v.id === selId) || null;
  if (lc && t > lc.start + 0.05 && t < layerEnd(lc) - 0.05) {
    const right = structuredClone(lc);
    right.id = uid();
    right.start = t;
    right.in = lc.in + (t - lc.start);
    right.duration = layerEnd(lc) - t;
    right.fadeIn = 0;
    lc.duration = t - lc.start;
    lc.fadeOut = 0;
    p.vclips.push(right);
    splitSound(p, lc.id, right.id, t, linked);
    return true;
  }
  const hit = clipAt(p, t);
  if (!hit) return false;
  const local = t - hit.start;
  if (local < 0.05 || clipDur(hit.clip) - local < 0.05) return false;
  const right = structuredClone(hit.clip);
  right.id = uid();
  right.in = hit.clip.in + local;
  right.fadeIn = 0;
  right.xfade = 0;
  delete right.gap;
  hit.clip.out = hit.clip.in + local;
  hit.clip.fadeOut = 0;
  p.clips.splice(hit.index + 1, 0, right);
  splitSound(p, hit.clip.id, right.id, t, linked);
  return true;
}

// ---------- Video 1 with gaps: lift / overwrite (Avid's red segment mode) ----------

type Placed = { c: VideoClip; s: number };
const EPS = 1e-6;

/** Put Video 1 back together from absolute positions: sorted, gaps in between, dissolves only where clips still touch. */
export function layoutV1(p: Project, list: Placed[]) {
  list.sort((a, b) => a.s - b.s);
  let end = 0;
  p.clips = list.map(({ c, s }, i) => {
    // xfade only exists in the playable project (cropProject for In/Out exports): keep it as it is — the clip
    // before may be cut short by the range, so halving it here would drop the dissolve and shift what follows
    const x = i > 0 && c.xfade ? c.xfade : 0;
    const g = s - end;
    if (x > 0 && Math.abs(g + x) < 1e-4) delete c.gap; // still overlapping its neighbour by the dissolve
    else {
      c.xfade = 0;
      if (g > 1e-4) c.gap = g;
      else delete c.gap;
    }
    end = Math.max(0, end + (c.gap ?? 0) - (c.xfade ? x : 0)) + clipDur(c); // = clipStarts
    return c;
  });
}

function placed(p: Project): Placed[] {
  const st = clipStarts(p);
  return p.clips.map((c, i) => ({ c, s: st[i] }));
}

/** Remove clips from Video 1, leaving black where they were (everything else stays in place). */
export function liftClips(p: Project, ids: Set<string>) {
  layoutV1(p, placed(p).filter((x) => !ids.has(x.c.id)));
}

/** Remove clips from Video 1 and close up behind them (ripple); gaps in front of them stay. */
export function extractClips(p: Project, ids: Set<string>) {
  let carry = 0;
  const keep: VideoClip[] = [];
  for (const c of p.clips) {
    if (ids.has(c.id)) {
      carry += c.gap ?? 0;
      continue;
    }
    if (carry) {
      c.gap = (c.gap ?? 0) + carry;
      c.xfade = 0;
      carry = 0;
    }
    keep.push(c);
  }
  p.clips = keep;
}

/**
 * Put `clip` on Video 1 at `start`, over whatever is there (overwrite): clips underneath are trimmed,
 * split or removed together with their linked sound. If the clip is already on Video 1 it is lifted first.
 */
export function overwriteV1(p: Project, clip: VideoClip, start: number) {
  const list = placed(p).filter((x) => x.c.id !== clip.id);
  const S = Math.max(0, start);
  const E = S + clipDur(clip);
  const out: Placed[] = [];
  const dropAudio = new Set<string>();
  for (const it of list) {
    const a = it.s;
    const b = a + clipDur(it.c);
    if (b <= S + EPS || a >= E - EPS) {
      out.push(it);
      continue;
    }
    if (a >= S - EPS && b <= E + EPS) {
      dropAudio.add(it.c.id); // fully covered
      continue;
    }
    if (a < S && b > E) {
      // the new clip lands inside: split around it
      const right = cutV1(p, it.c, E - a);
      it.c.out = it.c.in + (S - a);
      out.push(it, { c: right, s: E });
      continue;
    }
    if (a < S) {
      it.c.out = it.c.in + (S - a); // tail covered
      it.c.fadeOut = Math.min(it.c.fadeOut, clipDur(it.c));
      out.push(it);
    } else {
      it.c.in += E - a; // head covered
      it.c.fadeIn = 0;
      it.c.xfade = 0;
      out.push({ c: it.c, s: E });
    }
  }
  if (dropAudio.size) p.audio = p.audio.filter((x) => !(x.link && dropAudio.has(x.link)));
  clip.xfade = 0;
  delete clip.gap;
  out.push({ c: clip, s: S });
  layoutV1(p, out);
}

/**
 * Split a Video 1 clip `local` seconds in: the clip keeps the left part, the returned right part
 * (not placed yet) gets a copy of its linked sound; syncLinks puts both sounds under their pictures.
 */
function cutV1(p: Project, c: VideoClip, local: number): VideoClip {
  const right = structuredClone(c);
  right.id = uid();
  right.in = c.in + local;
  right.fadeIn = 0;
  right.xfade = 0;
  delete right.gap;
  c.out = c.in + local;
  c.fadeOut = 0;
  for (const a of p.audio.filter((x) => x.link === c.id && x.lk)) {
    p.audio.push({ ...structuredClone(a), id: uid(), link: right.id, fadeIn: 0 });
    a.fadeOut = 0;
  }
  return right;
}

/**
 * Insert `clip` on Video 1 at `at`: everything on Video 1 from there on moves right by its length
 * (a clip under `at` is cut in two). If the clip is already on Video 1 it is taken out first (no gap left).
 */
export function insertV1(p: Project, clip: VideoClip, at: number) {
  const T = Math.max(0, at);
  const out = openV1(p, T, clipDur(clip), clip.id);
  clip.xfade = 0;
  delete clip.gap;
  out.push({ c: clip, s: T });
  layoutV1(p, out);
}

/** Video 1 with `d` seconds of room at `T`: clips from there on move right, a clip across `T` is cut. */
function openV1(p: Project, T: number, d: number, exceptId?: string): Placed[] {
  const list = placed(p).filter((x) => x.c.id !== exceptId);
  const out: Placed[] = [];
  for (const it of list) {
    const a = it.s;
    const b = a + clipDur(it.c);
    if (b <= T + EPS) out.push(it);
    else if (a >= T - EPS) out.push({ c: it.c, s: a + d });
    else {
      const right = cutV1(p, it.c, T - a);
      out.push(it, { c: right, s: T + d });
    }
  }
  return out;
}

/**
 * Sync lock on: an insert of `d` seconds at `T` moves everything after `T` on the other tracks too
 * (Video 1 and upper tracks get room, a clip across `T` is cut; titles, graphics and free sound move).
 * Linked sound follows its picture by itself. `skip` = the track the insert happened on.
 */
export function syncInsert(p: Project, T: number, d: number, skip: { v1?: boolean; track?: number }) {
  if (d <= EPS) return;
  if (!skip.v1) layoutV1(p, openV1(p, T, d));
  for (const tr of new Set(p.vclips.map((v) => v.track))) if (tr !== skip.track) insertOnTrack(p, tr, T, d);
  for (const o of p.overlays) if (o.start >= T - EPS) o.start += d;
  for (const a of p.audio) if (!a.link && a.start >= T - EPS) a.start += d;
  for (const k of p.markers ?? []) if (k.t >= T - EPS) k.t += d; // timeline markers move like titles
}

/** Move a title/graphic/effect in time (a tracked blur takes its tracking along). */
export function shiftOverlay(o: OverlayItem, d: number) {
  o.start += d;
  if (o.type === 'blur' && o.track) o.track = { ...o.track, t0: o.track.t0 + d, anchor: o.track.anchor + d };
}

/** Room on Video 1 only: `d` seconds at `T` (a clip across `T` is cut, the rest moves right). */
export function openTimeV1(p: Project, T: number, d: number) {
  if (d > EPS) layoutV1(p, openV1(p, T, d));
}

/**
 * `d` seconds of black at `T` on every track: whatever lies across `T` (pictures, sound, titles, effects)
 * is cut there, and everything from `T` on moves right. Linked sound follows its picture.
 */
export function insertTime(p: Project, T: number, d: number) {
  if (d <= EPS) return;
  layoutV1(p, openV1(p, T, d));
  for (const tr of new Set(p.vclips.map((v) => v.track))) insertOnTrack(p, tr, T, d);
  for (const o of [...p.overlays]) {
    const end = o.start + o.duration;
    if (o.start >= T - EPS) shiftOverlay(o, d);
    else if (end > T + EPS) {
      const r = structuredClone(o);
      r.id = uid();
      r.start = T;
      r.duration = end - T;
      r.fadeIn = 0;
      o.duration = T - o.start;
      o.fadeOut = 0;
      shiftOverlay(r, d);
      p.overlays.push(r);
    }
  }
  for (const a of [...p.audio]) {
    if (a.link) continue;
    const end = a.start + a.duration;
    if (a.start >= T - EPS) a.start += d;
    else if (end > T + EPS) {
      const r = structuredClone(a);
      r.id = uid();
      r.start = T + d;
      r.in = a.in + (T - a.start);
      r.duration = end - T;
      r.fadeIn = 0;
      a.duration = T - a.start;
      a.fadeOut = 0;
      p.audio.push(r);
    }
  }
  for (const k of p.markers ?? []) if (k.t >= T - EPS) k.t += d;
}

/** Overwrite [S, E) of free sound on audio track `lane` (sound of a picture is left to its picture). */
export function overwriteAudio(p: Project, lane: number, S: number, E: number) {
  const lanes = audioLanes(p);
  for (const a of [...p.audio]) {
    if (a.link || (lanes.get(a.id) ?? 0) !== lane) continue;
    const s = a.start;
    const e = s + a.duration;
    if (e <= S + EPS || s >= E - EPS) continue;
    if (s >= S - EPS && e <= E + EPS) p.audio = p.audio.filter((x) => x !== a);
    else if (s < S && e > E) {
      const r = structuredClone(a);
      r.id = uid();
      r.start = E;
      r.in = a.in + (E - s);
      r.duration = e - E;
      r.fadeIn = 0;
      a.duration = S - s;
      a.fadeOut = 0;
      p.audio.push(r);
    } else if (s < S) {
      a.duration = S - s;
      a.fadeOut = Math.min(a.fadeOut, a.duration);
    } else {
      a.in += E - s;
      a.duration = e - E;
      a.start = E;
      a.fadeIn = 0;
    }
  }
}

/** Move a Video 1 clip to `at` the insert way: it leaves its place (the rest closes up) and pushes the clips at `at` aside. */
export function rearrangeV1(p: Project, clipId: string, at: number, sync = false) {
  const i = p.clips.findIndex((c) => c.id === clipId);
  if (i < 0) return;
  const s0 = clipStarts(p)[i];
  const c = p.clips[i];
  const d = clipDur(c);
  // `at` is where it was dropped on the timeline as it looked before the move
  const T = at >= s0 + d - EPS ? at - d : at > s0 ? s0 : at;
  // sync lock: what lies over the clip on the other tracks travels with it, what came after it closes up
  const rides: { o: { start: number }; rel: number }[] = [];
  if (sync) {
    const free = [...p.vclips, ...p.overlays, ...p.audio.filter((a) => !a.link)];
    for (const o of free) {
      if (o.start >= s0 - EPS && o.start < s0 + d - EPS) rides.push({ o, rel: o.start - s0 });
      else if (o.start >= s0 + d - EPS) o.start -= d;
    }
    for (const k of p.markers ?? []) {
      // timeline markers: same as titles (a view of `t` as `start`)
      const o = { get start() { return k.t; }, set start(v: number) { k.t = v; } };
      if (k.t >= s0 - EPS && k.t < s0 + d - EPS) rides.push({ o, rel: k.t - s0 });
      else if (k.t >= s0 + d - EPS) k.t -= d;
    }
  }
  extractClips(p, new Set([clipId]));
  insertV1(p, c, T);
  if (sync) {
    syncInsert(p, T, d, { v1: true });
    for (const r of rides) r.o.start = T + r.rel;
  }
}

/** Split an upper-track clip at timeline time t (its linked sound too); returns the right part. */
function cutLayer(p: Project, v: LayerClip, t: number): LayerClip {
  const right = structuredClone(v);
  right.id = uid();
  right.start = t;
  right.in = v.in + (t - v.start);
  right.duration = layerEnd(v) - t;
  right.fadeIn = 0;
  v.duration = t - v.start;
  v.fadeOut = 0;
  p.vclips.push(right);
  splitSound(p, v.id, right.id, t, true);
  return right;
}

/** Make room on upper track `track`: clips from `at` on move right by `d` (one under `at` is cut). */
export function insertOnTrack(p: Project, track: number, at: number, d: number, exceptId?: string) {
  for (const v of [...p.vclips]) {
    if (v.track !== track || v.id === exceptId) continue;
    if (v.start >= at - EPS) v.start += d;
    else if (layerEnd(v) > at + EPS) cutLayer(p, v, at).start += d;
  }
}

/** Overwrite [S, E) on upper track `track`: clips there are trimmed, cut or removed (with their sound). */
export function overwriteOnTrack(p: Project, track: number, S: number, E: number, exceptId?: string) {
  const drop = new Set<string>();
  for (const v of [...p.vclips]) {
    if (v.track !== track || v.id === exceptId) continue;
    const a = v.start;
    const b = layerEnd(v);
    if (b <= S + EPS || a >= E - EPS) continue;
    if (a >= S - EPS && b <= E + EPS) drop.add(v.id);
    else if (a < S && b > E) {
      cutLayer(p, v, E);
      v.duration = S - a;
    } else if (a < S) {
      v.duration = S - a;
      v.fadeOut = Math.min(v.fadeOut, v.duration);
    } else {
      v.in += E - a;
      v.duration = b - E;
      v.start = E;
      v.fadeIn = 0;
    }
  }
  if (!drop.size) return;
  p.vclips = p.vclips.filter((v) => !drop.has(v.id));
  p.audio = p.audio.filter((x) => !(x.link && drop.has(x.link)));
}

/** Close the black gap in front of a Video 1 clip (everything after it moves left). */
export function closeGap(p: Project, clipId: string, sync = false): string | null {
  const i = p.clips.findIndex((x) => x.id === clipId);
  const c = p.clips[i];
  const g = c?.gap ?? 0;
  if (!c || g <= EPS) return null;
  if (!sync) {
    delete c.gap;
    return null;
  }
  // Sync lock: the black goes on every track — only as far as the other tracks are free there too
  const T = clipStarts(p)[i];
  const b = syncBase(p, { v1: true });
  const x = syncRoom(p, b, T, -1, g, p.settings.fps);
  if (x <= EPS) return 'Sync lock: a clip on another video track sits over this black, so it stays (turn Sync lock off to close it anyway)';
  if (g - x > EPS) c.gap = g - x;
  else delete c.gap;
  syncApply(p, b, removeMap(T - x, T));
  return x < g - EPS ? `Sync lock: closed ${fmtTime(x, p.settings.fps)} of ${fmtTime(g, p.settings.fps)} — a clip on another video track is in the way` : null;
}

// ---------- Sync lock (Avid's / Premiere's sync lock) ----------
// One rule for every edit that changes the timing of a track: everything right of the edit, on every
// other track, moves by the same amount. Removing time is allowed only as far as it pushes nothing on a
// video track onto something else (otherwise the edit stops there, or Video 1 keeps black); adding time
// never collides. Linked sound always follows its picture.

/** Where everything on the other tracks was when the edit began. */
export type SyncBase = {
  v1: { id: string; s: number }[] | null;
  items: { list: 'vclips' | 'overlays' | 'audio' | 'markers'; id: string; s: number; dur: number; track?: number }[];
};
export type TimeMap = (t: number) => number;

/** Time [r0, r1) taken out: what starts in it goes to r0, what comes after moves left. */
export const removeMap = (r0: number, r1: number): TimeMap => (t) => (t < r0 - EPS ? t : t < r1 - EPS ? r0 : t - (r1 - r0));
/** `d` seconds put in at T: what starts at T or later moves right. */
export const insertMap = (T: number, d: number): TimeMap => (t) => (t >= T - EPS ? t + d : t);

export function syncBase(p: Project, skip: { v1?: boolean; track?: number; except?: Set<string> }): SyncBase {
  const ex = skip.except ?? new Set<string>();
  const items: SyncBase['items'] = [];
  for (const v of p.vclips) if (v.track !== skip.track && !ex.has(v.id)) items.push({ list: 'vclips', id: v.id, s: v.start, dur: v.duration, track: v.track });
  for (const o of p.overlays) if (!ex.has(o.id)) items.push({ list: 'overlays', id: o.id, s: o.start, dur: o.duration });
  for (const a of p.audio) if (!a.link && !ex.has(a.id)) items.push({ list: 'audio', id: a.id, s: a.start, dur: a.duration });
  for (const k of p.markers ?? []) items.push({ list: 'markers', id: k.id, s: k.t, dur: 0 });
  return { v1: skip.v1 ? null : placed(p).filter((x) => !ex.has(x.c.id)).map((x) => ({ id: x.c.id, s: x.s })), items };
}

/** Does the map leave every video track without new overlaps (and Video 1 in order)? */
export function syncFits(p: Project, b: SyncBase, map: TimeMap): boolean {
  const byTrack = new Map<number, SyncBase['items']>();
  for (const it of b.items) if (it.track !== undefined) byTrack.set(it.track, [...(byTrack.get(it.track) ?? []), it]);
  for (const row of byTrack.values())
    for (const x of row)
      for (const y of row)
        if (x !== y && x.s + x.dur <= y.s + EPS && map(y.s) < map(x.s) + x.dur - EPS) return false;
  if (b.v1) {
    const cs = b.v1.map((v) => ({ v, c: p.clips.find((c) => c.id === v.id) })).filter((x) => !!x.c);
    for (let k = 1; k < cs.length; k++) {
      const a = cs[k - 1];
      const z = cs[k];
      const lap = Math.max(0, a.v.s + clipDur(a.c!) - z.v.s); // a dissolve that was there may stay
      if (map(z.v.s) < map(a.v.s) + clipDur(a.c!) - lap - EPS) return false;
    }
  }
  return true;
}

/** Put everything where the map sends it (from where it was in `b`). */
export function syncApply(p: Project, b: SyncBase, map: TimeMap) {
  for (const it of b.items) {
    if (it.list === 'markers') {
      const k = p.markers?.find((x) => x.id === it.id);
      if (k) k.t = Math.max(0, map(it.s));
      continue;
    }
    const o = (p[it.list] as { id: string; start: number }[]).find((x) => x.id === it.id);
    if (o) o.start = Math.max(0, map(it.s));
  }
  if (b.v1) {
    const list: Placed[] = [];
    for (const v of b.v1) {
      const c = p.clips.find((x) => x.id === v.id);
      if (c) list.push({ c, s: Math.max(0, map(v.s)) });
    }
    if (list.length === p.clips.length) layoutV1(p, list);
  }
}

/** How much time (whole frames, up to `max`) can come out at `at`, growing left (dir -1) or right (+1), without collisions. */
export function syncRoom(p: Project, b: SyncBase, at: number, dir: -1 | 1, max: number, fps: number): number {
  const fits = (x: number) => syncFits(p, b, dir < 0 ? removeMap(at - x, at) : removeMap(at, at + x));
  if (fits(max)) return max;
  let lo = 0;
  let hi = Math.floor(max * fps + 1e-6);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid / fps)) lo = mid;
    else hi = mid - 1;
  }
  return lo / fps;
}

/**
 * Sync lock after an edit of one Video 1 clip made elsewhere (Inspector In/Out/Duration, dissolves):
 * finds what changed against `prev` and moves the other tracks along. Returns a message when it had
 * to refuse (the edit is then undone here).
 */
export function syncAfterV1Edit(p: Project, prev: Project): string | null {
  if (p.clips.length !== prev.clips.length || p.clips.some((c, i) => c.id !== prev.clips[i].id)) return null;
  const k = p.clips.findIndex((c, i) => {
    const o = prev.clips[i];
    return c.in !== o.in || c.out !== o.out || (c.xfade ?? 0) !== (o.xfade ?? 0) || (c.gap ?? 0) !== (o.gap ?? 0);
  });
  if (k < 0) return null;
  const s0 = clipStarts(prev);
  const s1 = clipStarts(p);
  const end = (q: Project, st: number[]) => (q.clips.length ? st[q.clips.length - 1] + clipDur(q.clips[q.clips.length - 1]) : 0);
  const d = k + 1 < p.clips.length ? s1[k + 1] - s0[k + 1] : end(p, s1) - end(prev, s0);
  if (Math.abs(d) < EPS) return null;
  const c = p.clips[k];
  const o = prev.clips[k];
  const lead = (c.xfade ?? 0) !== (o.xfade ?? 0) || (c.gap ?? 0) !== (o.gap ?? 0); // the clip itself moved
  const head = !lead && c.in !== o.in;
  const T = lead || head ? s0[k] : s0[k] + clipDur(o);
  const b = syncBase(prev, { v1: true });
  const map = d > 0 ? insertMap(T, d) : head ? removeMap(T, T - d) : removeMap(T + d, T);
  if (d < 0 && !syncFits(p, b, map)) {
    p.clips = structuredClone(prev.clips);
    return 'Sync lock: that would push a clip on another video track onto the next one — not changed (turn Sync lock off, or make room there first)';
  }
  syncApply(p, b, map);
  return null;
}

/** Pixelate block size in output px (even, so it stays aligned with 4:2:0 chroma). */
export function blockPx(strength: number, outH: number) {
  return Math.max(2, 2 * Math.round((strength * outH) / 1080 / 2));
}

/** Tracked offset (normalized) of a blur item's shapes at project time t. Holds the first/last sample outside the range. */
export function trackOffset(it: { track?: import('../../shared/types').BlurTrack }, t: number): [number, number] {
  const tr = it.track;
  if (!tr || tr.d.length < 2) return [0, 0];
  const n = tr.d.length / 2;
  const i = Math.max(0, Math.min(n - 1, Math.floor((t - tr.t0) * tr.fps + 1e-4)));
  return [tr.d[i * 2], tr.d[i * 2 + 1]];
}

// ---------- tracks switched off ----------
/** Track keys: 'text', 'image', 'fx' (blur + grain), 'v1' (main video), 'v2'…, 'audio'. */
export const overlayTrackKey = (o: OverlayItem) => (o.type === 'text' ? 'text' : o.type === 'image' ? 'image' : 'fx');
export const isTrackOff = (p: Project, key: string) => !!p.tracksOff?.includes(key);

const viewCache = new WeakMap<Project, Project>();
/**
 * The project as it should be seen and heard: switched-off tracks removed (titles, graphics, FX),
 * made invisible (upper video: picture gone, its own sound stays) or muted (audio).
 * The main Video track keeps its timing; the monitor and export skip its picture via isTrackOff(p, 'v1').
 * Cached per project object, so it costs nothing while nothing changes.
 */
export function playable(src: Project): Project {
  const hit = viewCache.get(src);
  if (hit) return hit;
  const p = withDissolves(src);
  if (!p.tracksOff?.length) {
    viewCache.set(src, p);
    return p;
  }
  const off = new Set(p.tracksOff);
  const v: Project = {
    ...p,
    overlays: p.overlays.filter((o) => !off.has(overlayTrackKey(o))),
    vclips: p.vclips.map((c) => (off.has(`v${c.track}`) ? { ...c, opacity: 0 } : c)),
    audio: p.audio,
    clips: off.has('audio') ? p.clips.map((c) => ({ ...c, muted: true })) : p.clips,
  };
  // audio tracks switched off (A1, A2, …; 'audio' from older projects = all of them)
  if ([...off].some((k) => k === 'audio' || /^a\d+$/.test(k))) {
    const lanes = audioLanes(p);
    v.audio = p.audio.map((a) => (off.has('audio') || off.has(audioTrackKey(lanes.get(a.id) ?? 0)) ? { ...a, muted: true } : a));
  }
  viewCache.set(src, v);
  return v;
}
