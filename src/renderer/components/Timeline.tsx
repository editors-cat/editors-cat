import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CutDis, AudioItem, ChanMode, LayerClip, MediaInfo, OverlayItem, Project, VideoClip } from '../../shared/types';
import { NEUTRAL_FX } from '../../shared/types';
import { addBlur, addGrain, addImageOverlay, addText, BLACK_DUR, DISSOLVE_DUR, setCutDissolve, dissolveBase, dissolveLen, dissolveMove, linkedCuts, pickedDissolves, type XfBase, type CutPair, cutAt, insertBlack, deleteSelection, importSubtitles, setEdgeFade, setMark, split, type EdgeTarget } from '../lib/actions';
import { engine } from '../lib/engine';
import { beginTx, cancelTx, endTx, getState, mediaUrl, playhead, setState, toast, update, usePlayhead, useStore, selCount, withPartners, zoomAnchor, type SelItem } from '../lib/store';
import { isTrackOff, assignLanes, audioLanes, cutInfo, fitDis, samePair, attachSound, clipDur, clipStarts, compactTracks, fmtTime, layerEnd, disAt, audioTrackKey, newAudio, newAudioLane, newLayerClip, placeClip, totalDuration, xfadeAt, liftClips, overwriteV1, insertV1, rearrangeV1, insertOnTrack, syncInsert, syncBase, syncRoom, syncApply, insertMap, removeMap, type SyncBase, overwriteOnTrack, closeGap, toFrame } from '../lib/timeline';
import { closeSource, openSourceFor } from '../lib/source';
import { dragMedia, setTrackZone, type MPt, type TrackZone } from '../lib/mdrag';
import { seekTimeline, timelineMarkers, TL } from '../lib/markers';
import type { Marker } from '../../shared/types';
import { Icon } from './Icon';
import { findMedia, findMediaInFolder, selMediaIds } from '../lib/offline';

const HEAD = 110;
const LANE_H = 26;
const VIDEO_H = 58;
const AUDIO_LANE_H = 38;

type TrackKind = 'text' | 'image' | 'blur' | 'video' | 'audio' | `v${number}`;
const LAYER_H = 40;

/** A sound grabbed by the pointer: dragging up/down puts it on another row of the Audio track. */
type AudioLane = { id: string; y0: number; lane0: number; lane: number };

/** Horizontal pointer travel (px) below which a drag keeps the time — so a straight up/down move never shifts sync. */
const HOLD_PX = 6;

type Drag =
  | { kind: 'reorder'; id: string; x0: number; y0: number; dy?: number; dx: number; start: number; grabT: number; vtrack?: number; al?: AudioLane; ins?: boolean }
  | { kind: 'lmove'; id: string; x0: number; y0: number; dy?: number; start0: number; toMain?: boolean; vtrack?: number; al?: AudioLane; ins?: boolean }
  | { kind: 'trimClip'; id: string; edge: 'l' | 'r'; x0: number; in0: number; out0: number; max: number; rip?: Ripple }
  /** ripple trim of the black in front of a Video 1 clip, as if it were a clip: 'r' = its end (at the clip), 'l' = its start */
  | { kind: 'gapTrim'; id: string; side: 'l' | 'r'; x0: number; g0: number; T: number; rip?: Ripple; layer?: { track: number; pe: number } }
  | { kind: 'roll'; a: string; b: string; x0: number; cut0: number; outA0: number; inA: number; maxA: number; inB0: number; outB: number }
  | { kind: 'groll'; id: string; edge: 'l' | 'r'; x0: number; in0: number; out0: number; g0: number; next?: string; max: number }
  | { kind: 'lroll'; a: string; b: string; x0: number; cut0: number; aDur0: number; aMax: number; bStart0: number; bIn0: number; bDur0: number }
  | { kind: 'move'; id: string; list: 'overlays' | 'audio'; x0: number; start0: number; al?: AudioLane }
  | { kind: 'trim'; id: string; list: 'overlays' | 'audio' | 'vclips'; edge: 'l' | 'r'; x0: number; start0: number; dur0: number; in0: number; max: number; rip?: Ripple; lim?: { lo: number; hi: number } }
  | { kind: 'scrub' }
  | { kind: 'xf'; mode: 'move' | 'l' | 'r'; x0: number; bases: XfBase[] }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number; add: SelItem[] };

/**
 * What a ripple trim carries along: the rest of the clip's own track (upper tracks; Video 1 closes up by itself)
 * and, with Sync lock on, everything after the edit on the other tracks (`sb`, where it all was when the drag
 * began). `room` = how far the clip may get shorter before something on a video track would be pushed onto
 * something else — the trim stops there, like Avid's sync locks.
 */
type Ripple = { own: { id: string; s0: number }[]; sb?: SyncBase; T: number; head: boolean; room: number };

function rippleBase(p: Project, T: number, head: boolean, own: { v1?: boolean; track?: number; id: string; start?: number }, sync: boolean): Ripple {
  const mine = own.track === undefined ? [] : p.vclips.filter((v) => v.track === own.track && v.id !== own.id && v.start > (own.start ?? T)).map((v) => ({ id: v.id, s0: v.start }));
  if (!sync) return { own: mine, T, head, room: Infinity };
  const sb = syncBase(p, { v1: own.v1, track: own.track, except: new Set([own.id]) });
  return { own: mine, sb, T, head, room: syncRoom(p, sb, T, head ? 1 : -1, 3600, p.settings.fps) };
}

/** The edit got `d` seconds longer (or shorter): move what it carries from where it was. */
function applyRipple(p: Project, r: Ripple, d: number) {
  for (const f of r.own) {
    const v = p.vclips.find((x) => x.id === f.id);
    if (v) v.start = Math.max(0, f.s0 + d);
  }
  if (r.sb) syncApply(p, r.sb, d >= 0 ? insertMap(r.T, d) : r.head ? removeMap(r.T, r.T - d) : removeMap(r.T + d, r.T));
}

/** Where dragged media would land: its real length on the track, ⌘ = insert (push aside), else overwrite. */
type DropHint = { track: TrackKind; t: number; dur: number; ins: boolean; pic: boolean; lane: number | null; name: string };

/** A move drag of a clip (picture): ⌘/Ctrl held = insert, the clips there move aside. */
const isMove = (d: Drag | null): d is Extract<Drag, { kind: 'reorder' | 'lmove' }> => !!d && (d.kind === 'reorder' || d.kind === 'lmove');
const upperTrack = (k: TrackKind) => (/^v\d+$/.test(k) ? Number(k.slice(1)) : 0);

/**
 * Trimming picture only (linked selection off): the sound keeps its source range, so it now starts
 * before (J cut) or ends after (L cut) the picture. dIn/dDur = change of the clip's source in / length.
 */
function holdSound(p: Project, clipId: string, dIn: number, dDur: number) {
  if (getState().linkedSel) return;
  for (const a of p.audio) if (a.link === clipId && a.lk) a.lk = { ...a.lk, off: a.lk.off - dIn, endOff: a.lk.endOff - dIn - dDur };
}

function rulerStep(zoom: number) {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  return steps.find((s) => s * zoom >= 70) ?? 600;
}

function label(t: number, step: number) {
  const m = Math.floor(t / 60);
  const s = t % 60;
  const ss = step < 1 ? s.toFixed(step < 0.5 ? 2 : 1) : String(Math.round(s));
  return `${m}:${ss.padStart(step < 1 ? (step < 0.5 ? 5 : 4) : 2, '0')}`;
}

/** Short channel badge on an audio item: ST / M, plus how it is routed when not as-is. */
function chanBadge(ch: number, mode?: ChanMode) {
  const base = ch >= 2 ? 'ST' : 'M';
  return !mode || mode === 'st' ? base : `${base} ${{ L: 'L▸LR', R: 'R▸LR', mix: 'L+R', onlyL: '◂L', onlyR: 'R▸' }[mode]}`;
}
function chanTitle(ch: number, mode?: ChanMode) {
  const src = ch >= 2 ? `Stereo source (${ch} ch)` : 'Mono source · plays on both channels';
  const how = { st: '', L: ' · left channel on both sides', R: ' · right channel on both sides', mix: ' · mixed to mono', onlyL: ' · left side only', onlyR: ' · right side only' }[mode ?? 'st'];
  return `${src}${how} (change in the Inspector)`;
}

const TRACK_KEY: Record<string, string> = { text: 'text', image: 'image', blur: 'fx' };

/** Rename a track (empty = back to the default name). */
function renameTrack(key: string, name: string, def: string) {
  const n = name.trim();
  update((p) => {
    const names = { ...(p.trackNames ?? {}) };
    if (!n || n === def) delete names[key];
    else names[key] = n;
    p.trackNames = Object.keys(names).length ? names : undefined;
  });
}

/** Switch a track on/off (per timeline, saved with the project; one undo step). */
function toggleTrack(key: string) {
  update((p) => {
    const set = new Set(p.tracksOff ?? []);
    if (set.has(key)) set.delete(key);
    else set.add(key);
    p.tracksOff = set.size ? [...set] : undefined;
  });
  engine.requestRender();
}

/** The fields of a native pointer event the drag code reads (spread doesn't copy them from a DOM event). */
const pe = (e: PointerEvent) => ({
  clientX: e.clientX, clientY: e.clientY, pointerId: e.pointerId, button: e.button, buttons: e.buttons,
  metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, target: e.target, currentTarget: e.currentTarget,
  preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation(),
});

export function Timeline() {
  const project = useStore((s) => s.project);
  const zoom = useStore((s) => s.zoom);
  const multi = useStore((s) => s.multi);
  const tlTool = useStore((s) => s.tlTool);
  const offline = useStore((s) => s.offline);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const cutLineRef = useRef<HTMLDivElement>(null);
  const [fxMenu, setFxMenu] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const lastDown = useRef({ id: '', t: 0, x: 0 });
  const zoneRef = useRef<TrackZone | null>(null);
  const cmdHeld = useRef(false); // ⌘ while trimming/scrubbing flips snapping (while moving it means insert)
  const cmdToggle = useRef<{ kind: SelItem['kind']; id: string; x: number; y: number } | null>(null); // ⌘-click without a move = add to selection
  const [dropHint, setDropHint] = useState<DropHint | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; target: EdgeTarget; dissolve: boolean } | null>(null);
  const [openRows, setOpenRows] = useState<TrackKind[]>([]);
  const [cutMenu, setCutMenu] = useState<CutMenuState | null>(null);
  const snapOn = useStore((s) => s.snap);
  const syncTrim = useStore((s) => s.syncTrim);
  const linkedSel = useStore((s) => s.linkedSel);
  const marks = project.marks;

  const total = totalDuration(project);
  const starts = useMemo(() => clipStarts(project), [project]);
  const width = HEAD + Math.max(total + 30, 60) * zoom;

  const textItems = project.overlays.filter((o) => o.type === 'text');
  const imgItems = project.overlays.filter((o) => o.type === 'image');
  const blurItems = project.overlays.filter((o) => o.type === 'blur' || o.type === 'grain');
  const lanes = useMemo(() => {
    const m = new Map<string, number>();
    for (const arr of [textItems, imgItems, blurItems] as OverlayItem[][]) assignLanes(arr).forEach((v, k) => m.set(k, v));
    audioLanes(project).forEach((v, k) => m.set(k, v));
    return m;
  }, [project]);
  /** Right-click near where two sounds touch on one audio track: that cut (for a crossfade), else null. */
  const soundCutNear = (clientX: number, a: AudioItem) => {
    const t = xToT(clientX);
    const tol = 8 / zoom;
    let id: string | null = null;
    if (Math.abs(t - a.start) < tol) id = a.id;
    else if (Math.abs(t - (a.start + a.duration)) < tol) {
      const half = 0.5 / project.settings.fps;
      const ln = lanes.get(a.id);
      id = project.audio.find((o) => o.id !== a.id && lanes.get(o.id) === ln && Math.abs(o.start - (a.start + a.duration)) < half)?.id ?? null;
    }
    if (!id) return null;
    const pair: CutPair = { kind: 'audio', id };
    const info = cutInfo(project, pair);
    if (!info) return null;
    const d = fitDis(info);
    return { t: info.cut, pair, xf: d ? d.l + d.r : 0 };
  };
  const laneCount = (arr: { id: string }[]) => Math.max(1, ...arr.map((o) => (lanes.get(o.id) ?? 0) + 1));

  const xToT = (clientX: number) => {
    const el = scrollRef.current!;
    const r = el.getBoundingClientRect();
    return Math.max(0, (clientX - r.left + el.scrollLeft - HEAD) / zoom);
  };

  /** Snap targets: only the edges of clips/items (and the timeline start). */
  const snapPoints = (excludeId: string | string[]) => {
    const ex = new Set([excludeId].flat());
    const pts = [0, playhead.get().time];
    project.clips.forEach((c, i) => {
      if (ex.has(c.id)) return;
      pts.push(starts[i], starts[i] + clipDur(c));
    });
    for (const o of [...project.overlays, ...project.audio, ...project.vclips]) {
      if (ex.has(o.id) || ex.has((o as AudioItem).link ?? '')) continue; // the item itself and the sound that moves with it
      pts.push(o.start, o.start + o.duration);
    }
    for (const mk of timelineMarkers(project)) if (!mk.item || !ex.has(mk.item)) pts.push(mk.t); // markers pull too
    return pts;
  };
  const snap = (t: number, excludeId: string | string[], alsoEnd?: number) => {
    if (getState().snap === cmdHeld.current) return t; // ⌘ while dragging flips the magnet (Avid: ⌘-drag snaps to edits)
    const th = 8 / zoom; // only when the pointer is right at an edge
    let best = t;
    let bd = th;
    for (const p of snapPoints(excludeId)) {
      if (Math.abs(p - t) < bd) {
        bd = Math.abs(p - t);
        best = p;
      }
      if (alsoEnd !== undefined && Math.abs(p - (t + alsoEnd)) < bd) {
        bd = Math.abs(p - (t + alsoEnd));
        best = p - alsoEnd;
      }
    }
    return best;
  };

  /** Which video row is under the pointer: main track or an upper track number. */
  const rowAt = (x: number, y: number): { v?: number; main?: boolean } => {
    const el = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest('[data-row]') as HTMLElement | null;
    const r = el?.dataset.row;
    if (r === 'main') return { main: true };
    if (r?.startsWith('v')) return { v: Number(r.slice(1)) };
    return {};
  };

  const vTracks = [...new Set(project.vclips.map((v) => v.track))].sort((a, b) => b - a);
  const newTrack = (vTracks[0] ?? 1) + 1;


  // ---------- ripple trim with Sync lock off: what stays behind (and so slips out of sync with what moves) ----------
  const desync = ((): Set<string> | null => {
    if (syncTrim || !drag) return null;
    const EP = 1e-6;
    let T = 0;
    let moved = 0;
    let skip: number | 'v1' = 'v1';
    if (drag.kind === 'trimClip') {
      const i = project.clips.findIndex((x) => x.id === drag.id);
      const c = project.clips[i];
      if (!c) return null;
      moved = drag.edge === 'l' ? c.in - drag.in0 : c.out - drag.out0;
      T = drag.edge === 'l' ? starts[i] : starts[i] + Math.min(drag.out0 - drag.in0, clipDur(c));
    } else if (drag.kind === 'gapTrim' && drag.layer) {
      const v = project.vclips.find((x) => x.id === drag.id);
      if (!v) return null;
      const g = v.start - drag.layer.pe;
      moved = g - drag.g0;
      T = drag.layer.pe + (drag.side === 'r' ? Math.min(g, drag.g0) : 0);
      skip = drag.layer.track;
    } else if (drag.kind === 'gapTrim') {
      const i = project.clips.findIndex((x) => x.id === drag.id);
      const c = project.clips[i];
      if (!c) return null;
      const g = c.gap ?? 0;
      moved = g - drag.g0;
      T = starts[i] - g + (drag.side === 'r' ? Math.min(g, drag.g0) : 0);
    } else if (drag.kind === 'trim' && drag.list === 'vclips' && drag.rip) {
      const v = project.vclips.find((x) => x.id === drag.id);
      if (!v) return null;
      moved = drag.edge === 'l' ? v.in - drag.in0 : v.duration - drag.dur0;
      T = drag.edge === 'l' ? v.start : v.start + Math.min(drag.dur0, v.duration);
      skip = v.track;
    } else return null;
    if (Math.abs(moved) < EP) return null;
    const ids = new Set<string>();
    if (skip !== 'v1') project.clips.forEach((c, i) => starts[i] + clipDur(c) > T + EP && ids.add(c.id));
    for (const v of project.vclips) if (v.track !== skip && v.start + v.duration > T + EP) ids.add(v.id);
    for (const o of project.overlays) if (o.start + o.duration > T + EP) ids.add(o.id);
    for (const a of project.audio) if (a.link ? ids.has(a.link) : a.start + a.duration > T + EP) ids.add(a.id);
    return ids.size ? ids : null;
  })();
  const nDesync = desync ? [...desync].filter((id) => !project.audio.some((a) => a.id === id && a.link)).length : 0;

  // ---------- pointer handling ----------
  const dragPtr = useRef<number | null>(null);
  const onMove = (e: React.PointerEvent) => {
    (e.nativeEvent as any).__tl = true; // the window-level backup below skips what was handled here
    cmdHeld.current = (e.metaKey || e.ctrlKey) && !isMove(drag);
    if (cutLineRef.current) {
      const over = !drag && getState().tlTool === 'cut' && (e.target as HTMLElement).closest?.('[data-sid]');
      cutLineRef.current.style.display = over ? 'block' : 'none';
      if (over) cutLineRef.current.style.left = `${HEAD + snap(xToT(e.clientX), '') * zoom}px`;
    }
    if (!drag) return;
    if (drag.kind === 'marquee') {
      const r = contentRef.current!.getBoundingClientRect();
      const d = { ...drag, x1: e.clientX - r.left, y1: e.clientY - r.top };
      setDrag(d);
      setState({ multi: marqueeHits(d), focus: 'timeline' });
      return;
    }
    const hold = 'al' in drag && !!drag.al && (e.shiftKey || Math.abs(e.clientX - drag.x0) < HOLD_PX);
    const dt = hold ? 0 : (e.clientX - ('x0' in drag ? drag.x0 : 0)) / zoom;
    if ('al' in drag && drag.al) {
      const al = drag.al;
      const ln = Math.max(0, Math.min(laneCount(project.audio), al.lane0 + Math.round((e.clientY - al.y0) / AUDIO_LANE_H)));
      if (ln !== al.lane) {
        drag.al = { ...al, lane: ln };
        update((p) => {
          const a = p.audio.find((x) => x.id === al.id);
          if (a) a.lane = ln;
        }, { history: false });
      }
    }
    if (drag.kind === 'scrub') {
      engine.seek(snap(xToT(e.clientX), ''));
    } else if (drag.kind === 'reorder') {
      // free move on Video 1: the clip follows the pointer, gaps allowed (overwrite on release)
      const i = project.clips.findIndex((c) => c.id === drag.id);
      if (i < 0) return;
      const c = project.clips[i];
      const row = rowAt(e.clientX, e.clientY);
      const keep = hold || e.shiftKey || Math.abs(e.clientX - drag.x0) < HOLD_PX; // straight up/down keeps the time
      const ins = e.metaKey || e.ctrlKey; // insert: only its start snaps (to a cut); overwrite: start or end
      const raw = xToT(e.clientX) - drag.grabT;
      const start = keep ? starts[i] : Math.max(0, ins ? snap(raw, drag.id) : snap(raw, drag.id, clipDur(c)));
      setDrag({ ...drag, dx: (start - starts[i]) * zoom, dy: e.clientY - drag.y0, start, vtrack: row.v, ins }); // dy: the clip follows the pointer up and down too
    } else if (drag.kind === 'lmove') {
      const row = rowAt(e.clientX, e.clientY);
      const v = project.vclips.find((x) => x.id === drag.id);
      if (!v) return;
      const keep = hold || e.shiftKey || Math.abs(e.clientX - drag.x0) < HOLD_PX; // straight up/down keeps the time
      const ins = e.metaKey || e.ctrlKey;
      const start = keep ? drag.start0 : Math.max(0, ins ? snap(drag.start0 + dt, drag.id) : snap(drag.start0 + dt, drag.id, v.duration));
      if (Math.abs(start - v.start) > 1e-9)
        update((p) => {
          p.vclips.find((x) => x.id === drag.id)!.start = start;
        });
      // the clip floats with the pointer; it changes track on release
      setDrag({ ...drag, toMain: row.main || undefined, vtrack: row.v && row.v !== v.track ? row.v : undefined, dy: e.clientY - drag.y0, ins });
    } else if (drag.kind === 'trimClip') {
      update((p) => {
        const c = p.clips.find((x) => x.id === drag.id)!;
        const in1 = c.in;
        const out1 = c.out;
        const room = drag.rip?.room ?? Infinity; // Sync lock: how much shorter it may get
        if (drag.edge === 'l') c.in = Math.max(0, Math.min(drag.out0 - 1 / getState().project.settings.fps, drag.in0 + room, drag.in0 + dt));
        else {
          const i = p.clips.indexOf(c);
          const st = starts[i] ?? 0;
          const end = snap(st + (drag.out0 - drag.in0) + dt, c.id);
          c.out = Math.max(drag.in0 + 1 / getState().project.settings.fps, drag.out0 - room, Math.min(drag.max, drag.in0 + (end - st)));
        }
        holdSound(p, c.id, c.in - in1, c.out - c.in - (out1 - in1));
        if (drag.rip) applyRipple(p, drag.rip, drag.edge === 'l' ? drag.in0 - c.in : c.out - drag.out0);
      });
      // the monitor shows the frame being trimmed to
      const p2 = getState().project;
      const i = p2.clips.findIndex((x) => x.id === drag.id);
      const c = p2.clips[i];
      const st = clipStarts(p2)[i];
      const f = 1 / p2.settings.fps;
      if (c) setState({ peek: drag.edge === 'l' ? { t: st, edge: 'in', src: c.in } : { t: st + clipDur(c) - f, edge: 'out', src: c.out - f } });
    } else if (drag.kind === 'roll') {
      // roll: the cut moves, A gets longer as B gets shorter (or back) — nothing else moves
      const f = 1 / project.settings.fps;
      const cut = snap(drag.cut0 + dt, [drag.a, drag.b]);
      const d = Math.max(-(drag.outA0 - drag.inA - f), -drag.inB0, Math.min(drag.outB - drag.inB0 - f, drag.maxA - drag.outA0, cut - drag.cut0));
      update((p) => {
        const a = p.clips.find((x) => x.id === drag.a);
        const b = p.clips.find((x) => x.id === drag.b);
        if (!a || !b) return;
        const da = drag.outA0 + d - a.out;
        const db = drag.inB0 + d - b.in;
        a.out = drag.outA0 + d;
        b.in = drag.inB0 + d;
        holdSound(p, a.id, 0, da);
        holdSound(p, b.id, db, -db);
      });
      const p2 = getState().project;
      const i = p2.clips.findIndex((x) => x.id === drag.a);
      const a = p2.clips[i];
      if (a) setState({ peek: { t: clipStarts(p2)[i] + clipDur(a) - f, edge: 'out', src: a.out - f } });
    } else if (drag.kind === 'gapTrim') {
      // the black is trimmed like a clip: it gets shorter or longer, the clip after it and the rest move along
      const room = drag.rip?.room ?? Infinity; // Sync lock: how much shorter it may get
      const delta = drag.side === 'r' ? snap(drag.T + dt, drag.id) - drag.T : -dt;
      const g = Math.max(0, drag.g0 - room, drag.g0 + delta);
      update((p) => {
        if (drag.layer) {
          // upper track: the black is just room before the clip; it and the rest of the track move
          if (drag.rip) applyRipple(p, drag.rip, g - drag.g0);
          return;
        }
        const c = p.clips.find((x) => x.id === drag.id);
        if (!c) return;
        if (g > 1e-4) c.gap = g;
        else delete c.gap;
        if (drag.rip) applyRipple(p, drag.rip, g - drag.g0);
      });
    } else if (drag.kind === 'groll') {
      // roll against black on Video 1: the clip gets longer/shorter, the black next to it takes it up
      const f = 1 / project.settings.fps;
      const i = project.clips.findIndex((x) => x.id === drag.id);
      if (i < 0) return;
      const dur0 = drag.out0 - drag.in0;
      const e0 = drag.edge === 'l' ? starts[i] - ((project.clips[i].gap ?? 0) - drag.g0) : starts[i] + dur0 - (project.clips[i].out - drag.out0);
      const want = snap(e0 + dt, drag.id) - e0; // where the edge was when the drag began
      const d = drag.edge === 'l'
        ? Math.max(-drag.g0, -drag.in0, Math.min(dur0 - f, want))
        : Math.max(-(dur0 - f), Math.min(drag.max - drag.out0, drag.next ? drag.g0 : Infinity, want));
      update((p) => {
        const c = p.clips.find((x) => x.id === drag.id);
        if (!c) return;
        if (drag.edge === 'l') {
          const dIn = drag.in0 + d - c.in;
          c.in = drag.in0 + d;
          if (drag.g0 + d > 1e-6) c.gap = drag.g0 + d;
          else delete c.gap;
          holdSound(p, c.id, dIn, -dIn);
        } else {
          const dOut = drag.out0 + d - c.out;
          c.out = drag.out0 + d;
          const n = drag.next ? p.clips.find((x) => x.id === drag.next) : undefined;
          if (n) {
            if (drag.g0 - d > 1e-6) n.gap = drag.g0 - d;
            else delete n.gap;
          }
          holdSound(p, c.id, 0, dOut);
        }
      });
      const p2 = getState().project;
      const k = p2.clips.findIndex((x) => x.id === drag.id);
      const c = p2.clips[k];
      if (c) setState({ peek: drag.edge === 'l' ? { t: clipStarts(p2)[k], edge: 'in', src: c.in } : { t: clipStarts(p2)[k] + clipDur(c) - f, edge: 'out', src: c.out - f } });
    } else if (drag.kind === 'xf') {
      // a dissolve as a thing of its own: the body slides it along its cut, the edges stretch it both ways —
      // the cut and the clips never move (it only uses their spare frames)
      update((p) => {
        for (const b0 of drag.bases) {
          if (drag.mode === 'move') dissolveMove(p, b0, dt);
          else dissolveLen(p, b0, b0.l + b0.r + (drag.mode === 'r' ? 2 : -2) * dt);
        }
      });
    } else if (drag.kind === 'lroll') {
      // roll between two clips that touch on an upper video track
      const f = 1 / project.settings.fps;
      const cut = snap(drag.cut0 + dt, [drag.a, drag.b]);
      const d = Math.max(-(drag.aDur0 - f), -drag.bIn0, Math.min(drag.bDur0 - f, drag.aMax - drag.aDur0, cut - drag.cut0));
      update((p) => {
        const a = p.vclips.find((x) => x.id === drag.a);
        const b = p.vclips.find((x) => x.id === drag.b);
        if (!a || !b) return;
        const da = drag.aDur0 + d - a.duration;
        const db = drag.bIn0 + d - b.in;
        a.duration = drag.aDur0 + d;
        b.start = drag.bStart0 + d;
        b.in = drag.bIn0 + d;
        b.duration = drag.bDur0 - d;
        holdSound(p, a.id, 0, da);
        holdSound(p, b.id, db, -db);
      });
      const a = getState().project.vclips.find((x) => x.id === drag.a);
      if (a) setState({ peek: { t: a.start + a.duration - f, edge: 'out', src: a.in + a.duration - f } });
    } else if (drag.kind === 'move') {
      update((p) => {
        const o = (p[drag.list] as (OverlayItem | AudioItem)[]).find((x) => x.id === drag.id)!;
        o.start = hold ? drag.start0 : Math.max(0, snap(drag.start0 + dt, drag.id, o.duration));
      });
    } else if (drag.kind === 'trim') {
      update((p) => {
        const o = (p[drag.list] as (OverlayItem | AudioItem | LayerClip)[]).find((x) => x.id === drag.id)!;
        const isAudio = drag.list !== 'overlays'; // has a source in-point
        const s1 = o.start;
        const d1 = o.duration;
        const f = 1 / getState().project.settings.fps;
        if (drag.rip && drag.list === 'vclips') {
          // ripple on an upper video track: the clip keeps its start, what comes after it moves
          const v = o as LayerClip;
          const in1 = v.in;
          if (drag.edge === 'l') {
            const dIn = Math.max(-drag.in0, Math.min(drag.dur0 - f, drag.rip.room, snap(drag.start0 + dt, drag.id) - drag.start0));
            v.start = drag.start0;
            v.in = drag.in0 + dIn;
            v.duration = drag.dur0 - dIn;
          } else {
            const end = snap(drag.start0 + drag.dur0 + dt, drag.id);
            v.duration = Math.max(f, drag.dur0 - drag.rip.room, Math.min(drag.max, end - drag.start0));
          }
          holdSound(p, v.id, v.in - in1, v.duration - d1);
          applyRipple(p, drag.rip, v.duration - drag.dur0);
          return;
        }
        if (drag.edge === 'l') {
          const minStart = isAudio ? drag.start0 - drag.in0 : 0;
          const ns = Math.max(Math.max(0, minStart, drag.lim?.lo ?? 0), Math.min(drag.start0 + drag.dur0 - 1 / getState().project.settings.fps, snap(drag.start0 + dt, drag.id)));
          o.duration = drag.start0 + drag.dur0 - ns;
          if (isAudio) (o as AudioItem | LayerClip).in = drag.in0 + (ns - drag.start0);
          o.start = ns;
        } else {
          const end = Math.min(drag.lim?.hi ?? Infinity, snap(drag.start0 + drag.dur0 + dt, drag.id));
          o.duration = Math.max(1 / getState().project.settings.fps, Math.min(drag.max, end - drag.start0));
        }
        if (drag.list === 'vclips') holdSound(p, o.id, o.start - s1, o.duration - d1);
      });
      if (drag.list === 'vclips') {
        const v = getState().project.vclips.find((x) => x.id === drag.id);
        const f = 1 / project.settings.fps;
        if (v) setState({ peek: drag.edge === 'l' ? { t: v.start, edge: 'in', src: v.in } : { t: v.start + v.duration - f, edge: 'out', src: v.in + v.duration - f } });
      }
    }
  };

  const onUp = (e: React.PointerEvent) => {
    (e.nativeEvent as any).__tl = true;
    // only the button that started the drag, really let go, ends it (not another pointer, not a hiccup)
    if (drag && dragPtr.current !== null && e.pointerId !== dragPtr.current) return;
    if (drag && (e.buttons & 1)) return;
    dragPtr.current = null;
    cmdHeld.current = (e.metaKey || e.ctrlKey) && !isMove(drag);
    const tg = cmdToggle.current;
    cmdToggle.current = null;
    if (!drag) return;
    if (tg && Math.hypot(e.clientX - tg.x, e.clientY - tg.y) < 4) {
      // ⌘-click that didn't move: toggle it in the selection, nothing moves
      toggleSel(tg.kind, tg.id);
      if (drag.kind !== 'reorder' || drag.al) endTx();
      setDrag(null);
      return;
    }
    if (drag.kind === 'marquee') {
      if (Math.abs(drag.x1 - drag.x0) < 4 && Math.abs(drag.y1 - drag.y0) < 4) {
        // a plain click on empty space: deselect and move the playhead there
        if (!drag.add.length) setState({ selection: null, tool: 'select' });
        closeSource();
        engine.seek(snap(xToT(e.clientX), ''));
      }
      setDrag(null);
      return;
    }
    if (drag.kind === 'reorder' && drag.vtrack) {
      // dragged up onto an upper video track
      const track = drag.vtrack;
      const start = drag.start;
      const ins = drag.ins;
      update((p) => {
        const c = p.clips.find((x) => x.id === drag.id);
        if (!c) return;
        liftClips(p, new Set([c.id])); // Video 1 keeps a black gap where it was
        const m = p.media.find((x) => x.id === c.mediaId)!;
        if (ins) insertOnTrack(p, track, start, clipDur(c)); // ⌘: the clips there move aside
        if (ins && getState().syncTrim) syncInsert(p, start, clipDur(c), { track }); // …and on every track
        else overwriteOnTrack(p, track, start, start + clipDur(c));
        p.vclips.push({ ...newLayerClip(m, start, track, p.settings), id: c.id, in: c.in, duration: clipDur(c), volume: c.volume, muted: c.muted, fadeIn: c.fadeIn, fadeOut: c.fadeOut, detached: c.detached });
        compactTracks(p);
        const vt = p.vclips.find((x) => x.id === c.id)!.track;
        for (const a of p.audio) if (a.link === c.id) a.lane = vt - 1; // its sound goes down with it: V2 → A2, V3 → A3
      });
      endTx();
      setState({ selection: { kind: 'vclip', id: drag.id } });
    } else if (drag.kind === 'reorder') {
      const i = project.clips.findIndex((c) => c.id === drag.id);
      if (i >= 0 && Math.abs(drag.start - starts[i]) > 1e-6)
        update((p) => {
          const c = p.clips.find((x) => x.id === drag.id);
          if (!c) return;
          if (drag.ins) rearrangeV1(p, c.id, toFrame(drag.start, p.settings.fps), getState().syncTrim); // ⌘: leaves its place (closes up), pushes the clips there aside
          else overwriteV1(p, c, toFrame(drag.start, p.settings.fps)); // black where it was, overwrites where it lands
        });
      endTx();
    } else if (drag.kind === 'lmove') {
      const toMain = drag.toMain;
      const vtrack = drag.vtrack;
      const ins = drag.ins;
      update((p) => {
        const o = p.vclips.find((x) => x.id === drag.id);
        const moved = !!o && (Math.abs(o.start - drag.start0) > 1e-6 || !!vtrack);
        if (o && vtrack) o.track = vtrack;
        if (o && moved && !toMain) {
          // lands on its (new) track: ⌘ pushes the clips there aside, otherwise it covers them
          if (ins) insertOnTrack(p, o.track, o.start, o.duration, o.id);
          if (ins && getState().syncTrim) syncInsert(p, o.start, o.duration, { track: o.track });
          else overwriteOnTrack(p, o.track, o.start, layerEnd(o), o.id);
        }
        if (toMain) {
          // dropped onto Video 1: becomes a regular clip at the same time, over what is there
          const i = p.vclips.findIndex((x) => x.id === drag.id);
          if (i >= 0) {
            const [v] = p.vclips.splice(i, 1);
            const c: VideoClip = { id: v.id, mediaId: v.mediaId, in: v.in, out: v.in + v.duration, volume: v.volume, muted: v.muted, fadeIn: v.fadeIn, fadeOut: v.fadeOut, fit: 'fit', fx: { ...NEUTRAL_FX }, detached: v.detached };
            if (ins) insertV1(p, c, v.start);
            if (ins && getState().syncTrim) syncInsert(p, v.start, clipDur(c), { v1: true });
            else overwriteV1(p, c, v.start);
            for (const a of p.audio) if (a.link === v.id) a.lane = 0;
          }
        }
        compactTracks(p);
        const vt = p.vclips.find((x) => x.id === drag.id)?.track;
        if (vtrack && vt) for (const a of p.audio) if (a.link === drag.id) a.lane = vt - 1; // V2 → A2, V3 → A3
      }, { history: false });
      endTx();
      if (toMain) setState({ selection: { kind: 'clip', id: drag.id } });
    } else if (drag.kind !== 'scrub') endTx();
    if (drag.kind === 'scrub' || drag.kind === 'trimClip' || drag.kind === 'trim' || drag.kind === 'roll' || drag.kind === 'lroll' || drag.kind === 'xf' || drag.kind === 'groll') engine.setScrubbing(false);
    if (getState().peek) setState({ peek: null }); // monitor: back to the playhead
    setDrag(null);
    engine.seek(playhead.get().time);
  };

  /** Timeline items whose box touches the marquee rectangle (content coords), plus the ones it started with. */
  const marqueeHits = (d: Extract<Drag, { kind: 'marquee' }>): SelItem[] => {
    const cr = contentRef.current!.getBoundingClientRect();
    const x0 = Math.min(d.x0, d.x1) + cr.left, x1 = Math.max(d.x0, d.x1) + cr.left;
    const y0 = Math.min(d.y0, d.y1) + cr.top, y1 = Math.max(d.y0, d.y1) + cr.top;
    const out = [...d.add];
    contentRef.current!.querySelectorAll<HTMLElement>('[data-sid]').forEach((el) => {
      const b = el.getBoundingClientRect();
      if (b.right < x0 || b.left > x1 || b.bottom < y0 || b.top > y1) return;
      const id = el.dataset.sid!;
      for (const it of withPartners({ kind: el.dataset.sk as SelItem['kind'], id })) if (!out.some((s) => s.id === it.id)) out.push(it);
    });
    return out;
  };

  /** Pointer down on a timeline item: cut tool, multi-select toggle, or select + start `drag`. */
  const itemDown = (e: React.PointerEvent, kind: SelItem['kind'], id: string, drag: () => void) => {
    if (e.button !== 0) return;
    // second click on the same clip/sound: open its file in the source viewer
    // (detected here — the drag's pointer capture swallows the browser's dblclick)
    const now = performance.now();
    const dbl = lastDown.current.id === id && now - lastDown.current.t < 400 && Math.abs(e.clientX - lastDown.current.x) < 5;
    lastDown.current = { id, t: now, x: e.clientX };
    if (dbl && kind !== 'overlay' && getState().tlTool === 'select' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      e.stopPropagation();
      lastDown.current = { id: '', t: 0, x: 0 };
      openSourceFor(kind, id);
      return;
    }
    if (getState().tlTool === 'cut') {
      e.stopPropagation();
      if (playhead.get().playing) engine.pause();
      cutAt(id, snap(xToT(e.clientX), id));
      engine.seek(playhead.get().time);
      return;
    }
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      e.stopPropagation();
      if (!e.shiftKey && kind !== 'overlay' && !(e.target as HTMLElement).classList.contains('edge')) {
        // ⌘ on a clip: a click adds it to the selection, a drag moves it the insert way (decided on release)
        cmdToggle.current = { kind, id, x: e.clientX, y: e.clientY };
        drag();
        return;
      }
      toggleSel(kind, id);
      return;
    }
    if (e.altKey) setState({ selection: { kind, id }, multi: [{ kind, id }], focus: 'timeline' }); // just this one (picture or sound)
    else select(kind, id);
    drag();
  };

  /** ⌘/⇧-click: add an item (with its linked partner) to the selection, or take it out. */
  const toggleSel = (kind: SelItem['kind'], id: string) => {
    const m = getState().multi;
    const group = withPartners({ kind, id });
    const ids = new Set(group.map((g) => g.id));
    setState({ multi: m.some((s) => s.id === id) ? m.filter((s) => !ids.has(s.id)) : [...m.filter((s) => !ids.has(s.id)), ...group], focus: 'timeline' });
  };

  /** Move / trim drag of a video clip (main or upper track) — also used when its linked sound is grabbed. */
  const clipDrag = (e: React.PointerEvent, id: string, what: 'move' | 'l' | 'r'): Drag | null => {
    const i = project.clips.findIndex((c) => c.id === id);
    if (i >= 0) {
      if (what === 'move') return { kind: 'reorder', id, x0: e.clientX, y0: e.clientY, dx: 0, start: starts[i], grabT: xToT(e.clientX) - starts[i] };
      return clipTrim(e, i, what);
    }
    const v = project.vclips.find((x) => x.id === id);
    if (!v) return null;
    if (what === 'move') return { kind: 'lmove', id, x0: e.clientX, y0: e.clientY, start0: v.start };
    return layerTrim(e, v, what);
  };

  /** Ripple trim of a Video 1 clip (the sequence closes up by itself; Sync lock takes the other tracks along). */
  const clipTrim = (e: React.PointerEvent, i: number, edge: 'l' | 'r'): Drag => {
    const c = project.clips[i];
    const m = project.media.find((x) => x.id === c.mediaId);
    const T = edge === 'l' ? starts[i] : starts[i] + clipDur(c);
    const rip = getState().syncTrim ? rippleBase(project, T, edge === 'l', { v1: true, id: c.id }, true) : undefined;
    return { kind: 'trimClip', id: c.id, edge, x0: e.clientX, in0: c.in, out0: c.out, max: m?.kind === 'image' ? 3600 : m?.duration ?? 1e6, rip };
  };

  /** Ripple trim of a clip on an upper video track: the clips after it on that track move along. */
  const layerTrim = (e: React.PointerEvent, v: LayerClip, edge: 'l' | 'r'): Drag => {
    const m = project.media.find((x) => x.id === v.mediaId);
    const T = edge === 'l' ? v.start : v.start + v.duration;
    const rip = rippleBase(project, T, edge === 'l', { track: v.track, id: v.id, start: v.start }, getState().syncTrim);
    return { kind: 'trim', id: v.id, list: 'vclips', edge, x0: e.clientX, start0: v.start, dur0: v.duration, in0: v.in, max: m && m.kind === 'video' ? m.duration - v.in : 1e6, rip };
  };

  /** Pointer down just inside the black next to a Video 1 clip: ripple trim of the black (the clips after it move). */
  const gapDown = (e: React.PointerEvent, i: number, side: 'l' | 'r') => {
    if (e.button !== 0) return;
    const c = project.clips[i];
    const g0 = c.gap ?? 0;
    const T = side === 'r' ? starts[i] : starts[i] - g0;
    const rip = getState().syncTrim ? rippleBase(project, T, side === 'l', { v1: true, id: c.id }, true) : undefined;
    startDrag(e, { kind: 'gapTrim', id: c.id, side, x0: e.clientX, g0, T, rip });
  };

  /** The same on an upper video track: the black before clip `v` (from `pe`, where the clip before it ends, or 0). */
  const lgapDown = (e: React.PointerEvent, v: LayerClip, pe: number, side: 'l' | 'r') => {
    if (e.button !== 0) return;
    const g0 = v.start - pe;
    const T = side === 'r' ? v.start : pe;
    // own = this clip and everything after it on the track (rippleBase takes what starts after `start`)
    const rip = rippleBase(project, T, side === 'l', { track: v.track, id: '', start: pe }, getState().syncTrim);
    startDrag(e, { kind: 'gapTrim', id: v.id, side, x0: e.clientX, g0, T, rip, layer: { track: v.track, pe } });
  };

  /** Pointer down on the edit between a Video 1 clip and black (a gap, or the end): roll against the black. */
  const grollDown = (e: React.PointerEvent, i: number, edge: 'l' | 'r') => {
    if (e.button !== 0) return;
    const c = project.clips[i];
    const n = project.clips[i + 1];
    const m = project.media.find((x) => x.id === c.mediaId);
    select('clip', c.id);
    startDrag(e, {
      kind: 'groll', id: c.id, edge, x0: e.clientX, in0: c.in, out0: c.out, g0: edge === 'l' ? c.gap ?? 0 : n?.gap ?? 0, next: edge === 'r' ? n?.id : undefined,
      max: m?.kind === 'image' ? 3600 : m?.duration ?? 1e6,
    });
  };

  /** Pointer down on the edit between an upper-track clip and empty space: plain trim, up to the neighbours. */
  const fillDown = (e: React.PointerEvent, v: LayerClip, edge: 'l' | 'r', lo: number, hi: number) => {
    if (e.button !== 0) return;
    const m = project.media.find((x) => x.id === v.mediaId);
    itemDown(e, 'vclip', v.id, () =>
      startDrag(e, { kind: 'trim', id: v.id, list: 'vclips', edge, x0: e.clientX, start0: v.start, dur0: v.duration, in0: v.in, max: m && m.kind === 'video' ? m.duration - v.in : 1e6, lim: { lo, hi } }),
    );
  };

  /** Pointer down in the middle of a cut between two touching clips on an upper video track: roll it. */
  const lrollDown = (e: React.PointerEvent, a: LayerClip, b: LayerClip) => {
    if (e.button !== 0) return;
    const m = project.media.find((x) => x.id === a.mediaId);
    select('vclip', a.id);
    startDrag(e, {
      kind: 'lroll', a: a.id, b: b.id, x0: e.clientX, cut0: b.start, aDur0: a.duration,
      aMax: m?.kind === 'video' ? m.duration - a.in : 3600, bStart0: b.start, bIn0: b.in, bDur0: b.duration,
    });
  };

  const xfSel = useStore((s) => s.xfSel);
  const xfMore = useStore((s) => s.xfMore);
  const picked = useMemo(() => pickedDissolves(project, xfSel, xfMore), [xfSel, xfMore, project]);
  const selPairs = useMemo(() => picked.flatMap((x) => [x, ...linkedCuts(project, x)]), [picked, project]);
  /** Items whose selection puts the dissolves on their cuts "under": the cut can be trimmed / rolled through them. */
  const selIds = useMemo(() => new Set(multi.map((m) => m.id)), [multi]);

  /**
   * Pointer down on a dissolve: select it (Inspector shows it, Delete removes it) and slide or stretch it.
   * ⌘ / Ctrl adds it to the dissolves already picked (or takes it out); a drag then moves them all.
   */
  const xfDown = (e: React.PointerEvent, pair: CutPair, mode: 'move' | 'l' | 'r') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const isOn = selPairs.some((x) => samePair(x, pair));
    let list = picked;
    if (e.metaKey || e.ctrlKey) {
      if (isOn) {
        list = picked.filter((x) => !samePair(x, pair) && !linkedCuts(project, x).some((y) => samePair(y, pair)));
        setState({ selection: null, multi: [], xfSel: list[0] ?? null, xfMore: list.slice(1), focus: 'timeline' });
        return;
      }
      list = [...picked, pair];
    } else if (!isOn) list = [pair];
    setState({ selection: null, multi: [], xfSel: list[0] ?? null, xfMore: list.slice(1), focus: 'timeline' });
    const bases = list.map((x) => dissolveBase(project, x)).filter((b): b is XfBase => !!b);
    if (bases.length) startDrag(e, { kind: 'xf', mode, x0: e.clientX, bases });
  };
  const cutUnder = (pair: CutPair) => {
    if (!selIds.size) return false;
    if (pair.edge) return selIds.has(pair.id);
    const info = cutInfo(project, pair);
    return !!info && (selIds.has(info.a) || selIds.has(info.b));
  };
  /** A dissolve block on the cut: grab the middle to slide it, an edge to make it longer or shorter. */
  const xfBlock = (pair: CutPair, cut: number, dis: CutDis, top: number, h: number) => {
    const on = selPairs.some((x) => samePair(x, pair));
    const d = dis.l + dis.r;
    // a clip at this cut is selected: the cut itself can be trimmed / rolled through the dissolve (a strip around it
    // lets the pointer through to the clips' edges and the roll); the rest of the block still takes the dissolve
    const under = !on && cutUnder(pair);
    const cutX = dis.l * zoom;
    const gap = 15;
    const snd = pair.kind === 'audio';
    const what = pair.edge ? (pair.edge === 'in' ? (snd ? 'Fade in from silence' : 'Fade in from black') : snd ? 'Fade out to silence' : 'Fade out to black') : snd ? 'Crossfade' : 'Cross dissolve';
    return (
      <div key={`xf${pair.id}${pair.edge ?? ''}`} className={`xfb ${snd ? 'snd' : ''} ${pair.edge ? `edge-${pair.edge}` : ''} ${on ? 'sel' : ''} ${under ? 'under' : ''} ${drag?.kind === 'xf' && drag.bases.some((b) => b.pairs.some((x) => samePair(x, pair))) ? 'active' : ''}`}
        style={{ left: HEAD + (cut - dis.l) * zoom, width: Math.max(8, d * zoom), top, height: h }}
        title={`${what} ${+d.toFixed(2)}s — drag to slide it along the cut, edges to change the length. ⌘-click to pick more`}
        onPointerDown={(e) => xfDown(e, pair, 'move')} onContextMenu={cutCtx(cut, pair, d)}>
        {under && <>
          <i className="xfhit" style={{ left: 0, width: Math.max(0, cutX - gap) }} />
          <i className="xfhit" style={{ left: cutX + gap, right: 0 }} />
        </>}
        {!under && <>
          <i className="xfe l" onPointerDown={(e) => xfDown(e, pair, 'l')} />
          <i className="xfe r" onPointerDown={(e) => xfDown(e, pair, 'r')} />
        </>}
      </div>
    );
  };

  /** Fades at an item's free edges, drawn and handled like dissolves (black / silence on the far side). */
  const edgeBlocks = (kind: CutPair['kind'], id: string, top: number, h: number) =>
    (['in', 'out'] as const).map((edge) => {
      const pair: CutPair = { kind, id, edge };
      const info = cutInfo(project, pair);
      const d = fitDis(info);
      return info && d ? xfBlock(pair, info.cut, d, top, h) : null;
    });

  /** Pointer down in the middle of a cut on Video 1: roll it (clip i-1 | clip i). */
  const rollDown = (e: React.PointerEvent, i: number) => {
    if (e.button !== 0) return;
    const a = project.clips[i - 1];
    const b = project.clips[i];
    const m = project.media.find((x) => x.id === a.mediaId);
    select('clip', a.id);
    startDrag(e, {
      kind: 'roll', a: a.id, b: b.id, x0: e.clientX, cut0: starts[i - 1] + clipDur(a), // = end of A
      outA0: a.out, inA: a.in, maxA: m?.kind === 'image' ? 3600 : m?.duration ?? 1e6, inB0: b.in, outB: b.out,
    });
  };

  /** Pointer down on a sound item: with linked selection on, a linked sound moves/trims its clip (Alt: just the sound). */
  const audioDown = (e: React.PointerEvent, a: AudioItem, what: 'move' | 'l' | 'r') => {
    const m = project.media.find((x) => x.id === a.mediaId);
    let via = a.link && getState().linkedSel && !e.altKey ? clipDrag(e, a.link, what) : null;
    const lane0 = lanes.get(a.id) ?? 0;
    const al: AudioLane = { id: a.id, y0: e.clientY, lane0, lane: lane0 };
    if (via && what === 'move' && (via.kind === 'reorder' || via.kind === 'lmove')) via = { ...via, al };
    const own: Drag =
      what === 'move'
        ? { kind: 'move', id: a.id, list: 'audio', x0: e.clientX, start0: a.start, al }
        : { kind: 'trim', id: a.id, list: 'audio', edge: what, x0: e.clientX, start0: a.start, dur0: a.duration, in0: a.in, max: what === 'r' ? (m?.duration ?? 1e6) - a.in : 1e6 };
    itemDown(e, 'audio', a.id, () => startDrag(e, via ?? own));
  };

  /**
   * A drag holds until the button is really let go. The system (or a remote-desktop link) may cancel the pointer
   * or take the capture away mid-drag — that no longer drops it: the window keeps feeding moves and the release.
   */
  const handlers = useRef({ onMove, onUp });
  handlers.current = { onMove, onUp };
  useEffect(() => {
    if (!drag) return;
    const mv = (e: PointerEvent) => {
      if ((e as any).__tl) return;
      if (dragPtr.current !== null && e.pointerId !== dragPtr.current) return;
      handlers.current.onMove({ ...pe(e), nativeEvent: e } as any);
    };
    const up = (e: PointerEvent) => {
      if ((e as any).__tl) return;
      handlers.current.onUp({ ...pe(e), nativeEvent: e } as any);
    };
    // a lost capture: take it back so moves outside the timeline keep coming
    const lost = (e: PointerEvent) => {
      if (e.pointerId !== dragPtr.current) return;
      try { scrollRef.current?.setPointerCapture(e.pointerId); } catch { /* window listeners cover it */ }
    };
    const el = scrollRef.current;
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    el?.addEventListener('lostpointercapture', lost);
    return () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      el?.removeEventListener('lostpointercapture', lost);
    };
  }, [!!drag]);

  const startDrag = (e: React.PointerEvent, d: Drag) => {
    e.stopPropagation();
    if (e.button !== 0) return; // right button → context menu, no drag
    if (playhead.get().playing) engine.pause();
    dragPtr.current = e.pointerId;
    try { scrollRef.current!.setPointerCapture(e.pointerId); } catch { /* the window listeners below still follow it */ }
    if ((d.kind !== 'reorder' || d.al) && d.kind !== 'scrub' && d.kind !== 'marquee') beginTx();
    if (d.kind === 'scrub' || d.kind === 'trimClip' || d.kind === 'roll' || d.kind === 'lroll' || d.kind === 'xf' || d.kind === 'groll' || (d.kind === 'trim' && d.list === 'vclips')) engine.setScrubbing(true);
    setDrag(d);
  };

  // ---------- zoom with ctrl/cmd + wheel (and pinch) ----------
  useEffect(() => {
    const el = scrollRef.current!;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const s = getState();
      setState({ zoom: Math.max(2, Math.min(800, s.zoom * Math.exp(-e.deltaY * 0.01))) }); // stays on the playhead (below)
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // every zoom (wheel, pinch, buttons, slider, +/−) keeps the playhead where it is on screen;
  // if it is out of view, the zoom brings it to the middle
  const lastScroll = useRef(0);
  const prevZoom = useRef(zoom);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const z0 = prevZoom.current;
    prevZoom.current = zoom;
    if (!el || z0 === zoom) return;
    if (zoomAnchor.skip) {
      zoomAnchor.skip = false;
      return;
    }
    const t = playhead.get().time;
    const x0 = HEAD + t * z0 - lastScroll.current; // playhead on screen before (scroll may already be clamped)
    const sx = x0 >= HEAD && x0 <= el.clientWidth ? x0 : HEAD + (el.clientWidth - HEAD) / 2;
    el.scrollLeft = Math.max(0, HEAD + t * zoom - sx);
    lastScroll.current = el.scrollLeft;
  }, [zoom]);

  const fit = () => {
    const el = scrollRef.current!;
    const t = Math.max(1, totalDuration(getState().project));
    const z = Math.max(2, Math.min(800, (el.clientWidth - HEAD - 40) / t));
    zoomAnchor.skip = z !== getState().zoom; // Fit shows everything from the start, not around the playhead
    setState({ zoom: z });
    el.scrollLeft = 0;
  };

  // ---------- drop from the media bin / source monitor ----------
  /** Where the dragged media lands on `track`: start, real length, insert (⌘/Ctrl) or overwrite, and which audio track its sound takes. */
  const dropTarget = (e: MPt, track: TrackKind) => {
    const dm = dragMedia.cur;
    const m = dm ? project.media.find((x) => x.id === dm.id) : undefined;
    if (!dm || !m) return null;
    const pic = m.kind === 'video' || m.kind === 'image';
    if (m.kind === 'video' && (track === 'text' || track === 'image' || track === 'blur')) return null; // a clip belongs on a video track
    if (track === 'audio' && m.kind !== 'audio' && !m.hasAudio) return null; // nothing to hear
    const range = m.kind === 'video' ? dm.range : null;
    const dur = range ? range.out - range.in : m.kind === 'image' ? 5 : m.duration;
    const vrow = track === 'video' || upperTrack(track) > 0;
    const ins = (e.metaKey || e.ctrlKey) && vrow && pic;
    cmdHeld.current = false;
    const raw = xToT(e.clientX);
    const t = Math.max(0, ins ? snap(raw, '') : snap(raw, '', dur)); // insert snaps to a cut, overwrite to either end
    let lane: number | null = null;
    if (track === 'audio') lane = Math.max(0, Math.floor((e.clientY - e.el.getBoundingClientRect().top - 3) / AUDIO_LANE_H));
    else if (m.kind === 'audio') lane = newAudioLane(project);
    else if (vrow && m.kind === 'video' && m.hasAudio) lane = track === 'video' ? 0 : upperTrack(track) - 1; // V1 → A1, V2 → A2
    return { m, range, t, dur, ins, pic: pic && track !== 'audio', lane };
  };
  /** The real-size ghost on the row media would land on. */
  const showHint = (track: TrackKind, tg: NonNullable<ReturnType<typeof dropTarget>>) => {
    const h: DropHint = { track, t: tg.t, dur: tg.dur, ins: tg.ins, pic: tg.pic, lane: tg.lane, name: tg.m.name };
    setDropHint((o) => (o && o.track === h.track && o.t === h.t && o.ins === h.ins && o.lane === h.lane && o.dur === h.dur ? o : h));
  };
  /** Put the dragged media where `pt` says. */
  const place = (track: TrackKind, pt: MPt) => {
    const tg = dropTarget(pt, track);
    dragMedia.cur = null;
    if (!tg) return;
    const { m, t, ins } = tg;
    const range = tg.range ?? undefined;
    const vt = upperTrack(track);
    update((p) => {
      if (vt && tg.pic) {
        // upper video track: ⌘ pushes the clips there aside, otherwise it covers them; its sound goes to the matching audio track
        const lc = newLayerClip(m, t, vt, p.settings, range);
        if (ins) insertOnTrack(p, vt, t, lc.duration);
        if (ins && getState().syncTrim) syncInsert(p, t, lc.duration, { track: vt });
        else overwriteOnTrack(p, vt, t, t + lc.duration);
        p.vclips.push(lc);
        const a = attachSound(p, lc, m);
        compactTracks(p);
        if (a) a.lane = lc.track - 1;
        setState({ selection: { kind: 'vclip', id: lc.id } });
      } else if (track === 'video' && tg.pic) {
        const c = placeClip(p, m, p.clips.length, range);
        if (ins) insertV1(p, c, t); // ⌘: everything from here on moves right
        if (ins && getState().syncTrim) syncInsert(p, t, clipDur(c), { v1: true }); // …on every track
        else overwriteV1(p, c, t); // covers what is there
        for (const a of p.audio) if (a.link === c.id) a.lane = 0;
        setState({ selection: { kind: 'clip', id: c.id } });
      } else if (m.kind === 'image') {
        const it = addImageOverlay(p, m, t);
        setState({ selection: { kind: 'overlay', id: it.id } });
      } else if (m.kind === 'audio' || (track === 'audio' && m.hasAudio)) {
        // on an audio track it stays on that row (the empty one at the bottom = a new track)
        const a = newAudio(m, t, range);
        a.lane = tg.lane ?? newAudioLane(p);
        p.audio.push(a);
      }
    });
    closeSource(); // monitor shows the timeline again
  };
  // media dragged by the app itself (source viewer, bin): the same hint and the same drop
  zoneRef.current = {
    over: (track, pt) => {
      const tg = dropTarget(pt, track as TrackKind);
      if (tg) showHint(track as TrackKind, tg);
      else setDropHint(null);
    },
    leave: () => setDropHint(null),
    drop: (track, pt) => {
      setDropHint(null);
      place(track as TrackKind, pt);
    },
  };
  useEffect(() => {
    setTrackZone({ over: (t, p) => zoneRef.current?.over(t, p), leave: () => zoneRef.current?.leave(), drop: (t, p) => zoneRef.current?.drop(t, p) });
    return () => setTrackZone(null);
  }, []);
  // Esc mid-drag: the trim / roll / move is called off, everything goes back to where it was
  useEffect(() => {
    if (!drag || drag.kind === 'scrub') return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation(); // not also "deselect" / "close source"
      cancelTx();
      cmdToggle.current = null;
      engine.setScrubbing(false);
      if (getState().peek) setState({ peek: null });
      setDrag(null);
      engine.seek(playhead.get().time);
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [drag?.kind]);

  // ⌘ pressed or let go while a clip is being moved: switch insert / overwrite right away
  useEffect(() => {
    if (!isMove(drag)) return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Meta' && e.key !== 'Control') return;
      const ins = e.metaKey || e.ctrlKey;
      setDrag((d) => (isMove(d) && !!d.ins !== ins ? { ...d, ins } : d));
    };
    window.addEventListener('keydown', k);
    window.addEventListener('keyup', k);
    return () => {
      window.removeEventListener('keydown', k);
      window.removeEventListener('keyup', k);
    };
  }, [drag?.kind]);

  /** Where a moved clip will land (row, time, length, insert?) — drawn on that row. */
  const landing = (() => {
    if (drag?.kind === 'reorder') {
      const c = project.clips.find((x) => x.id === drag.id);
      if (!c || (!drag.vtrack && Math.abs(drag.dx) < 0.5)) return null;
      return { row: drag.vtrack ? `v${drag.vtrack}` : 'main', t: drag.start, dur: clipDur(c), ins: !!drag.ins };
    }
    if (drag?.kind === 'lmove') {
      const v = project.vclips.find((x) => x.id === drag.id);
      if (!v || (!drag.vtrack && !drag.toMain && Math.abs(v.start - drag.start0) < 1e-6)) return null;
      return { row: drag.toMain ? 'main' : `v${drag.vtrack ?? v.track}`, t: v.start, dur: v.duration, ins: !!drag.ins };
    }
    return null;
  })();
  const landZone = (row: string) =>
    landing?.row === row ? (
      <div className={`land-zone ${landing.ins ? 'ins' : ''}`} style={{ left: HEAD + landing.t * zoom, width: Math.max(4, landing.dur * zoom) }}>
        <span className="lz-tag">{landing.ins ? 'Insert' : 'Overwrite'} <b>{landing.ins ? '⌘' : 'hold ⌘ to insert'}</b></span>
      </div>
    ) : null;
  /** Ghost of dragged media on the row it would land on: its real length, and what it does there. */
  const dropGhost = (row: TrackKind) =>
    dropHint?.track === row && dropHint.pic ? (
      <div className={`drop-ghost ${dropHint.ins ? 'ins' : ''}`} style={{ left: HEAD + dropHint.t * zoom, width: Math.max(4, dropHint.dur * zoom) }}>
        <span>{dropHint.ins ? 'Insert' : 'Overwrite'} · {dropHint.name}</span>
        <em>{fmtTime(dropHint.dur, project.settings.fps)}{dropHint.ins ? '' : ' · ⌘ insert'}</em>
      </div>
    ) : null;

  const step = rulerStep(zoom);
  const ticks = [];
  for (let t = 0; t <= total + 30; t += step) ticks.push(t);

  const isSel = (id: string) => multi.some((s) => s.id === id);
  // linked sound shifted against its picture: offset in frames (+ = sound later), per clip
  const fps = project.settings.fps;
  const syncOff = new Map<string, number>();
  for (const a of project.audio) {
    const n = a.link && a.lk ? Math.round(-a.lk.slip * fps) : 0;
    if (n) syncOff.set(a.link!, n);
  }
  const openMenu = (e: React.MouseEvent, kind: EdgeTarget['kind'], id: string, index = -1) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const edge: 'in' | 'out' = e.clientX - r.left < r.width / 2 ? 'in' : 'out';
    const dissolve = kind === 'clip' && (edge === 'in' ? index > 0 : index >= 0 && index < project.clips.length - 1);
    select(kind, id);
    setMenu({ x: e.clientX, y: e.clientY, target: { kind, id, edge }, dissolve });
  };
  /** Right-click on a cut (the middle of an edit): Insert black there. */
  const cutCtx = (t: number, pair?: CutPair, xf = 0) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu(null);
    setCutMenu({ x: e.clientX, y: e.clientY, t, pair, xf, });
  };
  const select = (kind: SelItem['kind'], id: string) => {
    const st = getState();
    // clicking an item that is already part of a multi-selection keeps the group
    if (selCount(st) > 1 && st.multi.some((s) => s.id === id)) return setState({ multi: [...st.multi.filter((s) => s.id !== id), { kind, id }], focus: 'timeline' });
    setState({ selection: { kind, id }, tool: st.tool, focus: 'timeline' });
  };

  const renderOverlay = (o: OverlayItem, kind: TrackKind) => {
    const lane = lanes.get(o.id) ?? 0;
    const media = o.type === 'image' ? project.media.find((m) => m.id === o.mediaId) : undefined;
    return (
      <div
        key={o.id}
        className={`item ${kind} ${o.type === 'grain' ? 'grain' : ''} ${o.type === 'image' && offline[o.mediaId] ? 'offline' : ''} ${isSel(o.id) ? 'sel' : ''}`}
        data-sid={o.id}
        data-sk="overlay"
        style={{ left: HEAD + o.start * zoom, width: Math.max(4, o.duration * zoom), top: 3 + lane * LANE_H, height: LANE_H - 4 }}
        onPointerDown={(e) => itemDown(e, 'overlay', o.id, () => startDrag(e, { kind: 'move', id: o.id, list: 'overlays', x0: e.clientX, start0: o.start }))}
        onDoubleClick={() => engine.seek(o.start)}
        onContextMenu={(e) => openMenu(e, 'overlay', o.id)}
      >
        <FadeRamps fadeIn={o.fadeIn} fadeOut={o.fadeOut} zoom={zoom} />
        <div className="edge l" onPointerDown={(e) => itemDown(e, 'overlay', o.id, () => startDrag(e, { kind: 'trim', id: o.id, list: 'overlays', edge: 'l', x0: e.clientX, start0: o.start, dur0: o.duration, in0: 0, max: 1e6 }))} />
        <span className="item-label">
          {o.type === 'image' && offline[o.mediaId] ? <span className="off-tag">Offline</span> : null}
          {o.type === 'text' ? o.text.split('\n')[0] : o.type === 'image' ? media?.name : o.type === 'grain' ? `Film grain · ${Math.round(o.amount * 100)}%` : `${o.mode === 'pixelate' ? 'Pixelate' : 'Blur'} · ${o.shapes.length} shape${o.shapes.length === 1 ? '' : 's'}${o.track ? ' · tracked' : ''}`}
        </span>
        <div className="edge r" onPointerDown={(e) => itemDown(e, 'overlay', o.id, () => startDrag(e, { kind: 'trim', id: o.id, list: 'overlays', edge: 'r', x0: e.clientX, start0: o.start, dur0: o.duration, in0: 0, max: 1e6 }))} />
      </div>
    );
  };

  /** Track on/off switch in the head: eye for picture tracks, speaker for Audio. */
  const eye = (key: string, name: string, sound = false) => {
    const off = isTrackOff(project, key);
    return (
      <button
        className={`track-eye ${off ? 'off' : ''}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); toggleTrack(key); }}
        title={`${name}: ${off ? 'off · click to switch on' : sound ? 'on · click to mute the track' : 'on · click to hide the track'} (not seen/heard, not exported)`}
      >
        <Icon name={sound ? (off ? 'mute' : 'volume') : off ? 'eyeoff' : 'eye'} size={13} />
      </button>
    );
  };
  const offCls = (key: string) => (isTrackOff(project, key) ? 'off' : '');
  /** Track name in the head: double-click to rename. */
  const headName = (key: string, def: string) =>
    renaming === key ? (
      <input
        className="track-rename"
        autoFocus
        defaultValue={project.trackNames?.[key] ?? def}
        onFocus={(e) => e.currentTarget.select()}
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={(e) => { renameTrack(key, e.currentTarget.value, def); setRenaming(null); }}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') setRenaming(null); e.stopPropagation(); }}
      />
    ) : (
      <span className="track-name" onDoubleClick={(e) => { e.stopPropagation(); setRenaming(key); }} title={`${project.trackNames?.[key] ?? def} · double-click to rename`}>
        {project.trackNames?.[key] ?? def}
      </span>
    );
  const nameOf = (key: string, def: string) => project.trackNames?.[key] ?? def;

  // empty title / graphics / FX tracks stay folded away (a "+ Titles" button opens one), so the edit gets the room
  const rowShown = (kind: TrackKind, items: unknown[]) => items.length > 0 || openRows.includes(kind);
  const overlayTrack = (kind: TrackKind, name: string, icon: string, items: OverlayItem[]) =>
    rowShown(kind, items) ? (
      <div className={`track ${offCls(TRACK_KEY[kind] ?? kind)}`} style={{ height: laneCount(items) * LANE_H + 6 }} data-drop-track={kind}>
        <div className="track-head">
          <Icon name={icon} size={14} />{headName(TRACK_KEY[kind] ?? kind, name)}{eye(TRACK_KEY[kind] ?? kind, nameOf(TRACK_KEY[kind] ?? kind, name))}
          {!items.length && (
            <button className="row-fold" title="Fold this empty track away" onPointerDown={(e) => e.stopPropagation()} onClick={() => setOpenRows((r) => r.filter((k) => k !== kind))}>
              <Icon name="x" size={9} />
            </button>
          )}
        </div>
        {items.map((o) => renderOverlay(o, kind))}
        {dropGhost(kind)}
      </div>
    ) : null;
  const folded = ([['text', 'Titles', textItems], ['image', 'Graphics', imgItems], ['blur', 'FX', blurItems]] as [TrackKind, string, OverlayItem[]][]).filter(([k, , it]) => !rowShown(k, it));
  // audio: the lanes in use, plus a thin strip at the bottom that takes a new one
  const aLanes = project.audio.length ? laneCount(project.audio) : 0;
  const NEW_LANE_H = 18;

  return (
    <div className={`timeline ${tlTool === 'cut' ? 'cut-mode' : ''} ${drag?.kind === 'roll' || drag?.kind === 'lroll' || drag?.kind === 'groll' || (drag?.kind === 'trim' && drag.lim) ? 'drag-roll' : drag?.kind === 'gapTrim' ? `drag-ripple-${drag.side}` : drag?.kind === 'trimClip' || (drag?.kind === 'trim' && drag.rip) ? `drag-ripple-${drag.edge}` : ''} ${syncTrim ? 'sync-trim' : ''}`}>
      <div className="tl-toolbar">
        <div className="group">
          <button className={`ghost icon ${tlTool === 'select' ? 'active' : ''}`} onClick={() => setState({ tlTool: 'select' })} title="Select tool (V) · drag on empty space to lasso, ⇧/⌘-click to add"><Icon name="pointer" /></button>
          <button className={`ghost icon ${tlTool === 'cut' ? 'active' : ''}`} onClick={() => setState((s) => ({ tlTool: s.tlTool === 'cut' ? 'select' : 'cut' }))} title="Cut tool (C) · click a clip to cut it there"><Icon name="scissors" /></button>
        </div>
        <div className="group">
          <button className="ghost" onClick={split} title="Split at playhead (S)"><Icon name="split" /> Split</button>
          <button className="ghost icon" onClick={() => deleteSelection()} title="Remove (⌫ closes the gap · Delete leaves black)"><Icon name="trash" /></button>
        </div>
        <div className="group">
          <button className="ghost" onClick={addText} title="Add title (T)"><Icon name="text" /> Title</button>
          <button className="ghost" onClick={importSubtitles} title="Import SRT / VTT subtitles"><Icon name="subs" /> Subtitles</button>
          <span className="menu-wrap">
            <button className={`ghost ${fxMenu ? 'active' : ''}`} onClick={() => setFxMenu((v) => !v)} title="Effects"><Icon name="blur" /> FX</button>
            {fxMenu && (
              <PopMenu onClose={() => setFxMenu(false)}>
                <button onClick={() => { setFxMenu(false); addBlur(); }}><Icon name="blur" size={14} /> Blur / pixelate region <kbd>B</kbd></button>
                <button onClick={() => { setFxMenu(false); addGrain(); }}><Icon name="grain" size={14} /> Film grain</button>
              </PopMenu>
            )}
          </span>
        </div>
        <div className="group">
          <button className="ghost icon" onClick={() => setMark('in')} title="Mark In at the playhead (I)"><Icon name="markin" /></button>
          <button className="ghost icon" onClick={() => setMark('out')} title="Mark Out at the playhead (O)"><Icon name="markout" /></button>
          {marks && (marks.in !== undefined || marks.out !== undefined) && (
            <button className="ghost small mark-clear" onClick={() => setMark('clear')} title="Clear In/Out (⌥X)">
              {fmtMark(marks.in ?? 0)} – {fmtMark(marks.out ?? total)} · {fmtMark((marks.out ?? total) - (marks.in ?? 0))} <Icon name="x" size={11} />
            </button>
          )}
        </div>
        <div className="spacer" />
        <div className="group zoom">
          <button className="ghost icon" onClick={() => setState((s) => ({ zoom: Math.max(2, s.zoom / 1.4) }))} title="Zoom out (−)"><Icon name="zoomout" /></button>
          <input type="range" min={0} max={100} step={0.1} value={(Math.log(zoom / 2) / Math.log(400)) * 100} onChange={(e) => setState({ zoom: 2 * Math.pow(400, Number(e.target.value) / 100) })} />
          <button className="ghost icon" onClick={() => setState((s) => ({ zoom: Math.min(800, s.zoom * 1.4) }))} title="Zoom in (+)"><Icon name="zoomin" /></button>
          <button className="ghost" onClick={fit} title="Fit timeline">Fit</button>
        </div>
      </div>
      <div
        className="tl-scroll"
        ref={scrollRef}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onDragStart={(e) => drag && e.preventDefault()}
        onPointerLeave={() => cutLineRef.current && (cutLineRef.current.style.display = 'none')}
        onScroll={(e) => (lastScroll.current = e.currentTarget.scrollLeft)}
      >
        <div className="tl-content" ref={contentRef} style={{ width }}>
          <div
            className="ruler"
            onPointerDown={(e) => {
              closeSource();
              engine.seek(snap(xToT(e.clientX), ''));
              startDrag(e, { kind: 'scrub' });
            }}
          >
            <div className="track-head" onPointerDown={(e) => e.stopPropagation()}>
              {/* the three edit modes, one look: lit = on */}
              <div className="edit-modes">
                <button
                  className={syncTrim ? 'on' : ''}
                  onClick={() => setState((s) => ({ syncTrim: !s.syncTrim }))}
                  title={syncTrim
                    ? 'Sync lock — ON\nEvery edit that changes the timing (ripple trim, ⌘ insert, Delete, closing black, dissolves, In/Out) moves everything after it on every track — and stops rather than push one clip onto another'
                    : 'Sync lock — off\nTurn on to keep every track in step with timing edits (like Avid)'}
                >
                  <Icon name="synclock" size={13} />
                </button>
                <button
                  className={linkedSel ? 'on' : ''}
                  onClick={() => { const on = !getState().linkedSel; const sel = getState().selection; setState(sel && selCount() <= 1 ? { linkedSel: on, selection: sel } : { linkedSel: on }); }}
                  title={linkedSel
                    ? 'Link — ON\nPicture and its sound are selected, moved, trimmed and cut together · ⌥-click selects just one'
                    : 'Link — off\nPicture and sound are edited separately (J/L cuts, own dissolves)'}
                >
                  <Icon name={linkedSel ? 'link' : 'unlink'} size={13} />
                </button>
                <button
                  className={snapOn ? 'on' : ''}
                  onClick={() => setState((s) => ({ snap: !s.snap }))}
                  title={snapOn ? 'Snapping — ON (N)\nEdges and the playhead pull items in · hold ⌘ while dragging to move freely' : 'Snapping — off (N)\nItems move freely · hold ⌘ while dragging to snap'}
                >
                  <Icon name="magnet" size={13} />
                </button>
              </div>
            </div>
            {marks && (marks.in !== undefined || marks.out !== undefined) && (
              <div className="mark-range" style={{ left: HEAD + (marks.in ?? 0) * zoom, width: Math.max(2, ((marks.out ?? total) - (marks.in ?? 0)) * zoom) }}>
                {marks.in !== undefined && <span className="mk in" />}
                {marks.out !== undefined && <span className="mk out" />}
              </div>
            )}
            {project.markers?.map((k) => <MarkFlag key={k.id} k={k} owner={TL} t={k.t} left={HEAD + k.t * zoom} cls="rmk" />)}
            {ticks.map((t) => (
              <div key={t} className="tick" style={{ left: HEAD + t * zoom }}>
                <span>{label(t, step)}</span>
              </div>
            ))}
          </div>
          <div
            className="tracks"
            onPointerDown={(e) => {
              const el = e.target as HTMLElement;
              if (el === e.currentTarget || el.classList.contains('track') || el.classList.contains('track-empty') || el.classList.contains('new-vtrack-hint')) {
                // empty space: lasso (click without moving = deselect + seek)
                const r = contentRef.current!.getBoundingClientRect();
                const x = e.clientX - r.left;
                const y = e.clientY - r.top;
                setState({ focus: 'timeline' });
                startDrag(e, { kind: 'marquee', x0: x, y0: y, x1: x, y1: y, add: e.shiftKey || e.metaKey || e.ctrlKey ? getState().multi : [] });
              }
            }}
          >
            {overlayTrack('text', 'Titles', 'text', textItems)}
            {overlayTrack('image', 'Graphics', 'image', imgItems)}
            {overlayTrack('blur', 'FX', 'blur', blurItems)}

            <div className={`track new-vtrack ${((drag?.kind === 'reorder' || drag?.kind === 'lmove') && drag.vtrack === newTrack) || dropHint?.track === `v${newTrack}` ? 'target' : ''}`} data-row={`v${newTrack}`} data-drop-track={`v${newTrack}`}>
              <div className="track-head">
                <Icon name="plus" size={12} /> Video {newTrack}
                {folded.length > 0 && (
                  <span className="row-adds">
                    {folded.map(([k, n]) => (
                      <button key={k} className="row-add" title={`Show the ${n} track`} onPointerDown={(e) => e.stopPropagation()} onClick={() => setOpenRows((r) => [...r, k])}>
                        <Icon name="plus" size={9} /> {n}
                      </button>
                    ))}
                  </span>
                )}
              </div>
              <span className="new-vtrack-hint" style={{ left: HEAD + 10 }}>Drag a clip here to put it over the video</span>
              {landZone(`v${newTrack}`)}
              {dropGhost(`v${newTrack}`)}
            </div>
            {vTracks.map((tr) => (
              <div key={tr} className={`track vlayer ${offCls(`v${tr}`)} ${(drag?.kind === 'reorder' || drag?.kind === 'lmove') && drag.vtrack === tr ? 'target' : ''}`} data-row={`v${tr}`} style={{ height: LAYER_H + 6 }} data-drop-track={`v${tr}`}>
                <div className="track-head"><Icon name="film" size={14} />{headName(`v${tr}`, `Video ${tr}`)}{eye(`v${tr}`, nameOf(`v${tr}`, `Video ${tr}`))}</div>
                {project.vclips.filter((v) => v.track === tr).map((v) => (
                  <LayerView
                    key={v.id}
                    v={v}
                    project={project}
                    zoom={zoom}
                    trim={drag?.kind === 'trim' && drag.id === v.id && (drag.rip || drag.lim) ? { edge: drag.edge, mode: drag.lim ? 'roll' : 'ripple' } : drag?.kind === 'lroll' && (drag.a === v.id || drag.b === v.id) ? { edge: drag.a === v.id ? 'r' : 'l', mode: 'roll' } : undefined}
                    selected={isSel(v.id)}
                    sync={syncOff.get(v.id)}
                    lift={drag?.kind === 'lmove' && drag.id === v.id ? drag.dy ?? 0 : null}
                    onDown={(e) => itemDown(e, 'vclip', v.id, () => startDrag(e, { kind: 'lmove', id: v.id, x0: e.clientX, y0: e.clientY, start0: v.start }))}
                    onEdge={(e, edge) => itemDown(e, 'vclip', v.id, () => startDrag(e, layerTrim(e, v, edge)))}
                    onMenu={(e) => openMenu(e, 'vclip', v.id)}
                  />
                ))}
                {project.vclips.filter((v) => v.track === tr && (v.fadeIn || v.fadeOut || v.fadePre || v.fadePost)).flatMap((v) => edgeBlocks('layer', v.id, 3, LAYER_H))}
                {project.vclips.filter((v) => v.track === tr && v.dis).map((v) => {
                  const d = disAt(project, { kind: 'layer', id: v.id });
                  return d ? xfBlock({ kind: 'layer', id: v.id }, v.start, d, 3, LAYER_H) : null;
                })}
                {tlTool === 'select' && !isMove(drag) && (() => {
                  const on = project.vclips.filter((v) => v.track === tr).sort((x, y) => x.start - y.start);
                  const half = 0.5 / project.settings.fps;
                  const blackTitle = 'Roll against the empty space: the clip gets longer or shorter, nothing else moves. Just inside the clip: ripple trim';
                  // edges with empty space beside them: roll against it (a plain trim up to the neighbour)
                  const free = on.flatMap((v, k) => {
                    const prev = on[k - 1];
                    const next = on[k + 1];
                    const out: React.ReactElement[] = [];
                    const pe = prev ? prev.start + prev.duration : 0;
                    // the black before the clip: grab it just beside the clip (or just after the clip before) — ripple trim of the black
                    const gl = drag?.kind === 'gapTrim' && drag.id === v.id ? drag : null;
                    const gpe = gl?.layer ? gl.layer.pe : pe;
                    if ((v.start - pe) * zoom >= 18 || gl) {
                      const gt = 'Trim the black like a clip: shorter or longer, this clip and the rest of the track move along';
                      out.push(<div key={`ge${v.id}`} className={`edge r gap-edge ${gl?.side === 'r' ? 'active ripple' : ''}`} style={{ left: HEAD + v.start * zoom - 12, width: 12, top: 3, height: LAYER_H }} title={gt} onPointerDown={(e) => lgapDown(e, v, gpe, 'r')} />);
                      if (prev) out.push(<div key={`gs${v.id}`} className={`edge l gap-edge ${gl?.side === 'l' ? 'active ripple' : ''}`} style={{ left: HEAD + gpe * zoom, width: 12, top: 3, height: LAYER_H }} title={gt} onPointerDown={(e) => lgapDown(e, v, gpe, 'l')} />);
                    }
                    if (!prev || v.start - pe > half)
                      out.push(<div key={`fl${v.id}`} className={`roll-zone ${drag?.kind === 'trim' && drag.lim && drag.id === v.id && drag.edge === 'l' ? 'active' : ''}`} style={{ left: HEAD + v.start * zoom - 5, top: 3, height: LAYER_H }} title={blackTitle} onPointerDown={(e) => fillDown(e, v, 'l', pe, Infinity)} onContextMenu={cutCtx(v.start)} />);
                    if (!next || next.start - (v.start + v.duration) > half)
                      out.push(<div key={`fr${v.id}`} className={`roll-zone ${drag?.kind === 'trim' && drag.lim && drag.id === v.id && drag.edge === 'r' ? 'active' : ''}`} style={{ left: HEAD + (v.start + v.duration) * zoom - 5, top: 3, height: LAYER_H }} title={blackTitle} onPointerDown={(e) => fillDown(e, v, 'r', 0, next ? next.start : Infinity)} onContextMenu={cutCtx(v.start + v.duration)} />);
                    return out;
                  });
                  return [...free, ...on.slice(1).map((b, k) => {
                    const a = on[k];
                    if (Math.abs(a.start + a.duration - b.start) > half || (disAt(project, { kind: 'layer', id: b.id }) && !(selIds.has(a.id) || selIds.has(b.id)))) return null;
                    return (
                      <div
                        key={`r${b.id}`}
                        className={`roll-zone ${drag?.kind === 'lroll' && drag.b === b.id ? 'active' : ''}`}
                        style={{ left: HEAD + b.start * zoom - 5, top: 3, height: LAYER_H }}
                        title="Roll: move this cut — one clip gets longer, the other shorter, nothing else moves. Just beside the cut: ripple trim"
                        onPointerDown={(e) => lrollDown(e, a, b)}
                        onContextMenu={cutCtx(b.start, { kind: 'layer', id: b.id }, 0)}
                      />
                    );
                  })];
                })()}
                {landZone(`v${tr}`)}
                {dropGhost(`v${tr}`)}
              </div>
            ))}
            {drag?.kind === 'reorder' && drag.vtrack && <div className="drag-ghost-note">Release to place on Video {drag.vtrack}</div>}

            <div className={`track video ${offCls('v1')}`} data-row="main" style={{ height: VIDEO_H + 6 }} data-drop-track={'video'}>
              <div className="track-head"><Icon name="film" size={14} />{headName('v1', 'Video')}{eye('v1', nameOf('v1', 'Video'))}</div>
              {project.clips.map((c, i) => (
                <ClipView
                  key={c.id}
                  clip={c}
                  at={starts[i]}
                  project={project}
                  left={HEAD + starts[i] * zoom + (drag?.kind === 'reorder' && drag.id === c.id ? drag.dx : 0)}
                  zoom={zoom}
                  selected={isSel(c.id)}
                  sync={syncOff.get(c.id)}
                  dragging={drag?.kind === 'reorder' && drag.id === c.id}
                  lift={drag?.kind === 'reorder' && drag.id === c.id ? drag.dy ?? 0 : 0}
                  xfade={xfadeAt(project, i)}
                  trim={drag?.kind === 'trimClip' && drag.id === c.id ? { edge: drag.edge, mode: 'ripple' } : drag?.kind === 'groll' && drag.id === c.id ? { edge: drag.edge, mode: 'roll' } : drag?.kind === 'roll' && (drag.a === c.id || drag.b === c.id) ? { edge: drag.a === c.id ? 'r' : 'l', mode: 'roll' } : undefined}
                  onMenu={(e) => openMenu(e, 'clip', c.id, i)}
                  onDown={(e) => itemDown(e, 'clip', c.id, () => startDrag(e, { kind: 'reorder', id: c.id, x0: e.clientX, y0: e.clientY, dx: 0, start: starts[i], grabT: xToT(e.clientX) - starts[i] }))}
                  onEdge={(e, edge) => itemDown(e, 'clip', c.id, () => startDrag(e, clipTrim(e, i, edge)))}
                />
              ))}
              {project.clips.map((c, i) =>
                (c.gap ?? 0) > 0 ? (
                  <div key={`g${c.id}`} className="v1-gap" style={{ left: HEAD + (starts[i] - c.gap!) * zoom, width: c.gap! * zoom }} title={`Black · ${fmtTime(c.gap!, project.settings.fps)}`}>
                    {c.gap! * zoom > 26 && (
                      <button className="gap-close" title="Close gap (everything after it moves left)" onPointerDown={(e) => e.stopPropagation()} onClick={() => {
                        let msg: string | null = null;
                        update((p) => void (msg = closeGap(p, c.id, getState().syncTrim)));
                        if (msg) toast(msg);
                      }}>
                        <Icon name="x" size={10} />
                      </button>
                    )}
                  </div>
                ) : null,
              )}
              {tlTool === 'select' && drag?.kind !== 'reorder' && project.clips.flatMap((c, i) => {
                // edits against black (a gap, or after the last clip): roll — the black takes up the change
                const t = 'Roll against the black: the clip gets longer or shorter, nothing else moves. Just inside the clip: ripple trim';
                const n = project.clips[i + 1];
                const z: React.ReactElement[] = [];
                const act = (edge: 'l' | 'r') => (drag?.kind === 'groll' && drag.id === c.id && drag.edge === edge ? 'active' : '');
                // just inside the black: ripple trim of the black, as if it were a clip
                const g = c.gap ?? 0;
                const gAct = (side: 'l' | 'r') => (drag?.kind === 'gapTrim' && drag.id === c.id && drag.side === side ? 'active ripple' : '');
                const gt = 'Ripple trim the black: it gets shorter or longer, the clips after it move along';
                if (g * zoom >= 18 || (drag?.kind === 'gapTrim' && drag.id === c.id)) {
                  z.push(<div key={`ge${c.id}`} className={`edge r gap-edge ${gAct('r')}`} style={{ left: HEAD + starts[i] * zoom - 12, width: 12, top: 3, height: VIDEO_H }} title={gt} onPointerDown={(e) => gapDown(e, i, 'r')} />);
                  if (i > 0) z.push(<div key={`gs${c.id}`} className={`edge l gap-edge ${gAct('l')}`} style={{ left: HEAD + (starts[i] - g) * zoom, width: 12, top: 3, height: VIDEO_H }} title={gt} onPointerDown={(e) => gapDown(e, i, 'l')} />);
                }
                if ((c.gap ?? 0) > 0) z.push(<div key={`gl${c.id}`} className={`roll-zone ${act('l')}`} style={{ left: HEAD + starts[i] * zoom - 5, top: 3, height: VIDEO_H }} title={t} onPointerDown={(e) => grollDown(e, i, 'l')} onContextMenu={cutCtx(starts[i])} />);
                if (!n || (n.gap ?? 0) > 0) z.push(<div key={`gr${c.id}`} className={`roll-zone ${act('r')}`} style={{ left: HEAD + (starts[i] + clipDur(c)) * zoom - 5, top: 3, height: VIDEO_H }} title={t} onPointerDown={(e) => grollDown(e, i, 'r')} onContextMenu={cutCtx(starts[i] + clipDur(c))} />);
                return z;
              })}
              {project.clips.filter((c) => c.fadeIn || c.fadeOut || c.fadePre || c.fadePost).flatMap((c) => edgeBlocks('v1', c.id, 3, VIDEO_H))}
              {project.clips.map((c, i) => {
                const d = c.dis && disAt(project, { kind: 'v1', id: c.id });
                return d ? xfBlock({ kind: 'v1', id: c.id }, starts[i], d, 3, VIDEO_H) : null;
              })}
              {tlTool === 'select' && drag?.kind !== 'reorder' && project.clips.map((c, i) =>
                i > 0 && !(c.gap ?? 0) && !(c.dis && disAt(project, { kind: 'v1', id: c.id }) && !(selIds.has(c.id) || selIds.has(project.clips[i - 1].id))) ? (
                  <div
                    key={`r${c.id}`}
                    className={`roll-zone ${drag?.kind === 'roll' && drag.b === c.id ? 'active' : ''}`}
                    style={{ left: HEAD + (starts[i] + xfadeAt(project, i) / 2) * zoom - 5, top: 3, height: VIDEO_H }}
                    title="Roll: move this cut — one clip gets longer, the other shorter, nothing else moves. Just beside the cut: ripple trim (the rest moves along)"
                    onPointerDown={(e) => rollDown(e, i)}
                    onContextMenu={cutCtx(starts[i], { kind: 'v1', id: c.id }, 0)}
                  />
                ) : null,
              )}
              {landZone('main')}
              {dropGhost('video')}
              {!project.clips.length && <div className="track-empty" style={{ left: HEAD + 12 }}>Drag clips here</div>}
            </div>

            <div
              className={`track audio ${offCls('audio')}`}
              style={{ height: aLanes * AUDIO_LANE_H + NEW_LANE_H + 6, ['--alh' as string]: `${AUDIO_LANE_H}px` }}
              data-drop-track="audio"
            >
              {/* one head per audio track (A1, A2, …); the empty row at the bottom takes a new one */}
              <div className="track-head audio-heads">
                {Array.from({ length: aLanes + 1 }, (_, i) => {
                  const k = audioTrackKey(i);
                  const last = i === aLanes;
                  return (
                    <div key={k} className={`audio-head ${last ? 'new' : ''} ${isTrackOff(project, k) ? 'off' : ''}`} style={{ height: last ? NEW_LANE_H : AUDIO_LANE_H }}>
                      {last ? <><Icon name="plus" size={12} /> A{i + 1}</> : <><Icon name="music" size={13} />{headName(k, `A${i + 1}`)}{eye(k, nameOf(k, `A${i + 1}`), true)}</>}
                    </div>
                  );
                })}
              </div>
              {project.audio.map((a) => {
                const m = project.media.find((x) => x.id === a.mediaId);
                const lane = lanes.get(a.id) ?? 0;
                const shift = (drag?.kind === 'reorder' && !drag.vtrack && a.link === drag.id ? drag.dx : 0); // follows its clip while reordering
                return (
                  <div
                    key={a.id}
                    className={`item audio ${a.link ? 'linked' : ''} ${offline[a.mediaId] ? 'offline' : ''} ${isSel(a.id) ? 'sel' : ''} ${a.muted ? 'muted' : ''} ${isTrackOff(project, audioTrackKey(lane)) ? 'lane-off' : ''}`}
                    data-sid={a.id}
                    data-sk="audio"
                    style={{ left: HEAD + a.start * zoom + shift, width: Math.max(4, a.duration * zoom), top: 3 + lane * AUDIO_LANE_H, height: AUDIO_LANE_H - 4 }}
                    onPointerDown={(e) => audioDown(e, a, 'move')}
                    onContextMenu={(e) => {
                      const c = soundCutNear(e.clientX, a);
                      if (c) cutCtx(c.t, c.pair, c.xf)(e);
                      else openMenu(e, 'audio', a.id);
                    }}
                    title={a.link ? 'Sound of a video clip · ⌥-drag or turn linking off to move/trim it alone (J/L cuts)' : undefined}
                  >
                    {m?.waveform && <div className="wave" style={{ backgroundImage: `url("${mediaUrl(m.waveform)}")`, backgroundSize: `${m.duration * zoom}px 100%`, backgroundPositionX: -a.in * zoom }} />}
                    {!a.link && <ClipMarks markers={m?.markers} owner={a.mediaId} a={a.in} b={a.in + a.duration} start={a.start} zoom={zoom} />}
                    <div className="edge l" onPointerDown={(e) => audioDown(e, a, 'l')} />
                    <span className="item-label">
                      {offline[a.mediaId] && !a.link ? <span className="off-tag">Offline</span> : null}
                      {m?.channels ? <span className={`ch-badge ${m.channels >= 2 ? 'st' : 'mono'}`} title={chanTitle(m.channels, a.chan)}>{chanBadge(m.channels, a.chan)}</span> : null}
                      {a.link && <Icon name="link" size={11} />}{a.muted ? '🔇 ' : ''}{m?.name}{a.volume !== 1 && !a.muted ? ` · ${Math.round(a.volume * 100)}%` : ''}
                    </span>
                    {a.link && syncOff.get(a.link) ? <SyncBadge n={syncOff.get(a.link)!} sound /> : null}
                    <div className="edge r" onPointerDown={(e) => audioDown(e, a, 'r')} />
                  </div>
                );
              })}
              {project.audio.filter((a) => a.fadeIn || a.fadeOut || a.fadePre || a.fadePost).flatMap((a) => edgeBlocks('audio', a.id, 3 + (lanes.get(a.id) ?? 0) * AUDIO_LANE_H, AUDIO_LANE_H - 4))}
              {project.audio.filter((a) => a.dis).map((a) => {
                const d = disAt(project, { kind: 'audio', id: a.id });
                return d ? xfBlock({ kind: 'audio', id: a.id }, a.start, d, 3 + (lanes.get(a.id) ?? 0) * AUDIO_LANE_H, AUDIO_LANE_H - 4) : null;
              })}
              {dropHint && dropHint.lane !== null && (
                <div className="drop-ghost audio" style={{ left: HEAD + dropHint.t * zoom, width: Math.max(4, dropHint.dur * zoom), top: 3 + Math.min(dropHint.lane, aLanes) * AUDIO_LANE_H, height: dropHint.lane >= aLanes ? NEW_LANE_H - 2 : AUDIO_LANE_H - 4 }}>
                  <span>A{dropHint.lane + 1} · {dropHint.name}</span>
                </div>
              )}
            </div>
          </div>
          <PlayheadLine zoom={zoom} scrollRef={scrollRef} />
          <MarkerTip />
          <div className="cut-line" ref={cutLineRef} />
          {(() => {
            // how far the edit has moved, in frames, right at the edit (red = roll, yellow = ripple)
            const f = project.settings.fps;
            let at = 0, n = 0, len: number | null = null, roll = false;
            if (drag?.kind === 'roll') {
              const i = project.clips.findIndex((x) => x.id === drag.b);
              if (i < 0) return null;
              roll = true; n = project.clips[i].in - drag.inB0; at = starts[i] + xfadeAt(project, i) / 2;
            } else if (drag?.kind === 'lroll') {
              const b = project.vclips.find((x) => x.id === drag.b);
              if (!b) return null;
              roll = true; n = b.in - drag.bIn0; at = b.start;
            } else if (drag?.kind === 'groll') {
              const i = project.clips.findIndex((x) => x.id === drag.id);
              const c = project.clips[i];
              if (!c) return null;
              roll = true; n = drag.edge === 'l' ? c.in - drag.in0 : c.out - drag.out0;
              at = drag.edge === 'l' ? starts[i] : starts[i] + clipDur(c); len = clipDur(c);
            } else if (drag?.kind === 'trim' && drag.lim) {
              const v = project.vclips.find((x) => x.id === drag.id);
              if (!v) return null;
              roll = true; n = drag.edge === 'l' ? v.in - drag.in0 : v.duration - drag.dur0;
              at = drag.edge === 'l' ? v.start : v.start + v.duration; len = v.duration;
            } else if (drag?.kind === 'gapTrim' && drag.layer) {
              const v = project.vclips.find((x) => x.id === drag.id);
              if (!v) return null;
              len = v.start - drag.layer.pe;
              n = len - drag.g0;
              at = drag.side === 'r' ? v.start : drag.layer.pe;
            } else if (drag?.kind === 'gapTrim') {
              const i = project.clips.findIndex((x) => x.id === drag.id);
              const c = project.clips[i];
              if (!c) return null;
              n = (c.gap ?? 0) - drag.g0;
              at = drag.side === 'r' ? starts[i] : starts[i] - (c.gap ?? 0);
              len = c.gap ?? 0;
            } else if (drag?.kind === 'trimClip') {
              const i = project.clips.findIndex((x) => x.id === drag.id);
              const c = project.clips[i];
              if (!c) return null;
              n = drag.edge === 'l' ? c.in - drag.in0 : c.out - drag.out0;
              at = drag.edge === 'l' ? starts[i] : starts[i] + clipDur(c);
              len = clipDur(c);
            } else if (drag?.kind === 'trim' && drag.rip) {
              const v = project.vclips.find((x) => x.id === drag.id);
              if (!v) return null;
              n = drag.edge === 'l' ? v.in - drag.in0 : v.duration - drag.dur0;
              at = drag.edge === 'l' ? v.start : v.start + v.duration;
              len = v.duration;
            } else return null;
            const fr = Math.round(n * f);
            const sync = !roll && syncTrim;
            const rip = drag.kind === 'trimClip' || drag.kind === 'trim' || drag.kind === 'gapTrim' ? drag.rip : undefined;
            const short = drag.kind === 'gapTrim' ? -n : drag.kind === 'trimClip' || drag.kind === 'trim' ? (drag.edge === 'l' ? n : -n) : 0; // how much shorter
            const stop = !!rip?.sb && short > -1e-6 && short >= rip.room - 1e-6; // another video track is in the way
            return (
              <div className={`trim-tag ${roll ? 'roll' : 'ripple'} ${sync && stop ? 'stop' : ''}`} style={{ left: HEAD + at * zoom }} title={sync && stop ? 'Sync lock: shorter would push a clip on another video track onto the next one' : undefined}>
                {roll ? 'Roll' : 'Ripple'} {fr > 0 ? '+' : fr < 0 ? '−' : '±'}{Math.abs(fr)} fr
                {len !== null && <i> · {fmtTime(len, f)}</i>}
                {sync && <i> · {stop ? 'sync stop ⟂' : 'sync'}</i>}
                {!roll && nDesync > 0 && <i className="desync-note" title="Sync lock is off: these stay where they are while the rest moves"> · ⚠ {nDesync} out of sync</i>}
              </div>
            );
          })()}
          {(landing || dropHint) && (() => {
            // the drop cursor: a playhead-like line with its timecode, exactly where the clip will start
            const c = landing ?? dropHint!;
            return (
              <div className={`drop-cursor ${c.ins ? 'ins' : ''}`} style={{ left: HEAD + c.t * zoom }}>
                <span>{fmtTime(c.t, project.settings.fps)}</span>
              </div>
            );
          })()}
          {drag?.kind === 'marquee' && (Math.abs(drag.x1 - drag.x0) > 3 || Math.abs(drag.y1 - drag.y0) > 3) && (
            <div className="marquee" style={{ left: Math.min(drag.x0, drag.x1), top: Math.min(drag.y0, drag.y1), width: Math.abs(drag.x1 - drag.x0), height: Math.abs(drag.y1 - drag.y0) }} />
          )}
        </div>
      </div>
      {menu && <EdgeMenu menu={menu} project={project} onClose={() => setMenu(null)} />}
      {desync && (
        // the items that stay put while the rest moves: a quiet outline, so it doesn't go unnoticed
        <style>{`${[...desync].map((id) => `.timeline [data-sid="${id}"]`).join(',')} { box-shadow: inset 0 0 0 1.5px #ff9f43, 0 0 0 1px #ff9f4366 !important; }`}</style>
      )}
      {cutMenu && <CutMenu menu={cutMenu} fps={project.settings.fps} onClose={() => setCutMenu(null)} />}
    </div>
  );
}

function fmtMark(t: number) {
  return fmtTime(t, getState().project.settings.fps);
}

function FadeRamps({ fadeIn, fadeOut, zoom }: { fadeIn: number; fadeOut: number; zoom: number }) {
  return (
    <>
      {fadeIn > 0 && <div className="fade in" style={{ width: fadeIn * zoom }} />}
      {fadeOut > 0 && <div className="fade out" style={{ width: fadeOut * zoom }} />}
    </>
  );
}

const DURS = [0.25, 0.5, 1, 2];

/** Right-click menu on an item edge: fade (and cross dissolve between main-track clips) with a length. */
function EdgeMenu({ menu, project, onClose }: { menu: { x: number; y: number; target: EdgeTarget; dissolve: boolean }; project: Project; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const t = menu.target;
  const [custom, setCustom] = useState('1.5');
  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, []);
  // current values
  let fade = 0;
  let xf = 0;
  if (t.kind === 'clip') {
    const i = project.clips.findIndex((c) => c.id === t.id);
    const c = project.clips[i];
    fade = t.edge === 'in' ? c?.fadeIn ?? 0 : c?.fadeOut ?? 0;
    const nb = t.edge === 'in' ? c : project.clips[i + 1];
    const d = nb && disAt(project, { kind: 'v1', id: nb.id });
    xf = d ? d.l + d.r : 0;
  } else {
    const list = (t.kind === 'vclip' ? project.vclips : t.kind === 'audio' ? project.audio : project.overlays) as { id: string; fadeIn: number; fadeOut: number }[];
    const o = list.find((x) => x.id === t.id);
    fade = (t.edge === 'in' ? o?.fadeIn : o?.fadeOut) ?? 0;
  }
  const apply = (how: 'fade' | 'dissolve', d: number) => {
    setEdgeFade(t, how, d);
    onClose();
  };
  // offline media under the click (and in the selection): find where the files went
  const offline = useStore((s) => s.offline);
  const ownMedia = (t.kind === 'clip' ? project.clips : t.kind === 'vclip' ? project.vclips ?? [] : t.kind === 'audio' ? project.audio : project.overlays)
    .find((x: { id: string }) => x.id === t.id) as { mediaId?: string } | undefined;
  const offIds = [...new Set([ownMedia?.mediaId, ...selMediaIds()])].filter((id): id is string => !!id && !!offline[id]);
  const isMain = t.kind === 'clip';
  const fadeLabel = isMain ? (t.edge === 'in' ? 'Fade from black' : 'Fade to black') : t.edge === 'in' ? 'Fade in' : 'Fade out';
  const left = Math.min(menu.x, window.innerWidth - 250);
  const top = Math.min(menu.y, window.innerHeight - (menu.dissolve ? 230 : 150) - (offIds.length ? 100 : 0));
  const row = (how: 'fade' | 'dissolve', cur: number) => (
    <div className="em-durs">
      {DURS.map((d) => (
        <button key={d} className={Math.abs(cur - d) < 1e-3 ? 'on' : ''} onClick={() => apply(how, d)}>{d}s</button>
      ))}
    </div>
  );
  return (
    <div className="edge-menu" ref={ref} style={{ left, top }} onContextMenu={(e) => e.preventDefault()}>
      {offIds.length > 0 && (
        <div className="em-relink">
          <div className="em-head off">{offIds.length === 1 ? 'Media offline' : `${offIds.length} files offline`}</div>
          <button onClick={() => { onClose(); findMedia(offIds); }} title="Show where one file is now; the others are looked for next to it"><Icon name="folderopen" size={13} /> Find media…</button>
          <button onClick={() => { onClose(); findMediaInFolder(offIds); }} title="Pick one or more folders (drives, cards, a NAS): every offline file is looked for inside them"><Icon name="folder" size={13} /> Search folders…</button>
        </div>
      )}
      <div className="em-head">{t.edge === 'in' ? 'Clip start' : 'Clip end'}</div>
      {menu.dissolve && (
        <>
          <div className="em-title"><Icon name="xfade" size={13} /> Cross dissolve{xf > 0 ? ` · ${+xf.toFixed(2)}s` : ''}</div>
          {row('dissolve', xf)}
        </>
      )}
      <div className="em-title"><Icon name="fade" size={13} /> {fadeLabel}{fade > 0 ? ` · ${+fade.toFixed(2)}s` : ''}</div>
      {row('fade', fade)}
      <div className="em-custom">
        <input type="number" min={0.05} step={0.05} value={custom} onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') apply(menu.dissolve ? 'dissolve' : 'fade', Math.max(0, Number(custom) || 0)); }} />
        <span>s</span>
        {menu.dissolve && <button onClick={() => apply('dissolve', Math.max(0, Number(custom) || 0))}>Dissolve</button>}
        <button onClick={() => apply('fade', Math.max(0, Number(custom) || 0))}>Fade</button>
      </div>
      {(fade > 0 || xf > 0) && (
        <button className="em-remove" onClick={() => { if (xf > 0) setEdgeFade(t, 'dissolve', 0); if (fade > 0) setEdgeFade(t, 'fade', 0); onClose(); }}>Remove transition</button>
      )}
    </div>
  );
}

type CutMenuState = { x: number; y: number; t: number; pair?: CutPair; xf: number };

/**
 * Right-click menu on a cut: a plain list of what can be done there (more can join it). Dissolve where two clips
 * touch, black on every track. Lengths are the house defaults — fine-tune by dragging or in the Inspector.
 */
function CutMenu({ menu, fps, onClose }: { menu: CutMenuState; fps: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, []);
  const go = (fn: () => void) => () => {
    fn();
    onClose();
  };
  const items: { icon: string; label: string; meta?: string; on: () => void; off?: string; danger?: boolean }[] = [];
  if (menu.pair) {
    const snd = menu.pair.kind === 'audio';
    if (menu.xf > 0) items.push({ icon: 'x', label: menu.pair.edge ? 'Remove fade' : snd ? 'Remove crossfade' : 'Remove dissolve', meta: `${+menu.xf.toFixed(2)}s`, on: () => setCutDissolve(menu.pair!, 0), danger: true });
    else items.push({ icon: 'xfade', label: snd ? 'Crossfade' : 'Cross dissolve', meta: `${DISSOLVE_DUR}s`, on: () => setCutDissolve(menu.pair!, DISSOLVE_DUR) });
  }
  items.push({
    icon: 'plus', label: 'Insert black', meta: `${BLACK_DUR}s`, on: () => insertBlack(menu.t, BLACK_DUR),
  });
  return (
    <div className="ctx-menu" ref={ref} style={{ left: Math.min(menu.x, window.innerWidth - 230), top: Math.min(menu.y, window.innerHeight - 40 - items.length * 30) }} onContextMenu={(e) => e.preventDefault()}>
      <div className="ctx-head">Cut · {fmtTime(menu.t, fps)}</div>
      {items.map((it) => (
        <button key={it.label} className={`ctx-item ${it.danger ? 'danger' : ''}`} disabled={!!it.off} title={it.off} onClick={go(it.on)}>
          <Icon name={it.icon} size={13} />
          <span>{it.label}</span>
          {it.meta && <em>{it.meta}</em>}
        </button>
      ))}
    </div>
  );
}

function tilesFor(m: MediaInfo | undefined, inT: number, w: number, zoom: number, height: number) {
  const tiles = [];
  if (m?.thumbs) {
    const n = m.thumbCount || 12;
    const aspect = m.width && m.height ? m.width / m.height : 16 / 9;
    const tw = Math.max(20, height * aspect);
    const count = Math.min(80, Math.ceil(w / tw));
    for (let k = 0; k < count; k++) {
      const t = inT + ((k + 0.5) * tw) / zoom;
      const fi = m.kind === 'image' ? 0 : Math.max(0, Math.min(n - 1, Math.floor((t / Math.max(0.01, m.duration)) * n)));
      tiles.push(
        <div key={k} className="tile" style={{ left: k * tw, width: tw, backgroundImage: `url("${mediaUrl(m.thumbs)}")`, backgroundSize: m.kind === 'image' ? 'cover' : `${n * 100}% 100%`, backgroundPosition: m.kind === 'image' ? 'center' : `${(fi / Math.max(1, n - 1)) * 100}% 0` }} />,
      );
    }
  }
  return tiles;
}

/** Where (and with which keys) a drag is over a track — kept so a refused ⌘ drop can still be placed. */

function LayerView({ v, project, zoom, trim, selected, sync, lift, onDown, onEdge, onMenu }: {
  v: LayerClip; project: Project; zoom: number; selected: boolean; sync?: number;
  /** drawn this many px to the right (ripple from the head, while dragging) */
  trim?: { edge: 'l' | 'r'; mode: 'ripple' | 'roll' };
  /** being dragged: vertical offset from its row (null = not dragged) */
  lift: number | null;
  onDown: (e: React.PointerEvent) => void; onEdge: (e: React.PointerEvent, edge: 'l' | 'r') => void; onMenu: (e: React.MouseEvent) => void;
}) {
  const m = project.media.find((x) => x.id === v.mediaId);
  const off = useStore((s) => !!s.offline[v.mediaId]);
  const w = Math.max(4, v.duration * zoom);
  return (
    <div className={`item clip layer ${off ? 'offline' : ''} ${selected ? 'sel' : ''} ${lift !== null ? 'dragging' : ''}`} data-sid={v.id} data-sk="vclip" style={{ left: HEAD + v.start * zoom, width: w, top: 3, height: LAYER_H, transform: lift ? `translateY(${lift}px)` : undefined }} onPointerDown={onDown} onContextMenu={onMenu}>
      <div className="tiles">{tilesFor(m, v.in, w, zoom, LAYER_H)}</div>
      <ClipMarks markers={m?.markers} owner={v.mediaId} a={v.in} b={v.in + v.duration} start={v.start} zoom={zoom} />
      <span className="item-label clip-label">{off ? <span className="off-tag" title="The file is not where it was. Right-click → Find media…">Offline</span> : null}{v.detached ? <Icon name="link" size={11} /> : v.muted ? '🔇 ' : ''}{m?.name}</span>
      {sync ? <SyncBadge n={-sync} /> : null}
      <div className={`edge l ${trim?.edge === 'l' ? `active ${trim.mode}` : ''}`} onPointerDown={(e) => onEdge(e, 'l')} title="Ripple trim: the clips after it on this track move along" />
      <div className={`edge r ${trim?.edge === 'r' ? `active ${trim.mode}` : ''}`} onPointerDown={(e) => onEdge(e, 'r')} title="Ripple trim: the clips after it on this track move along" />
    </div>
  );
}

/** Hover card of the marker under the pointer (one for the whole timeline). */
type Tip = { x: number; y: number; k: Marker; owner: string; t: number };
let showTip: (v: Tip | null) => void = () => {};
function MarkerTip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const media = useStore((s) => s.project.media);
  const fps = useStore((s) => s.project.settings.fps);
  useEffect(() => {
    showTip = setTip;
    return () => void (showTip = () => {});
  }, []);
  if (!tip) return null;
  const m = tip.owner === TL ? null : media.find((x) => x.id === tip.owner);
  return (
    <div className={`src-mk-card tl-mk-card mk-${tip.k.color ?? 'red'}`} style={{ left: tip.x, top: tip.y }}>
      <i />
      <b>{fmtTime(tip.t, fps)}</b>
      {tip.k.note ? <span>{tip.k.note}</span> : <em>no note</em>}
      <kbd>{m ? `${m.name} · ${fmtTime(tip.k.t, fps)}` : 'timeline'}</kbd>
    </div>
  );
}

/** One marker flag: click = playhead there; hover = the card. */
function MarkFlag({ k, owner, t, left, cls }: { k: Marker; owner: string; t: number; left: number; cls: string }) {
  return (
    <i
      className={`${cls} mk-${k.color ?? 'red'}`}
      style={{ left }}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.button === 0) seekTimeline(t);
      }}
      onPointerEnter={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        showTip({ x: r.left + r.width / 2, y: r.top, k, owner, t });
      }}
      onPointerLeave={() => showTip(null)}
    />
  );
}

/** The file's markers that fall inside a clip's used part, as tiny flags on its top edge. */
function ClipMarks({ markers, owner, a, b, start, zoom }: { markers?: Marker[]; owner: string; a: number; b: number; start: number; zoom: number }) {
  const ks = markers?.filter((k) => k.t >= a - 1e-6 && k.t < b - 1e-6);
  if (!ks?.length) return null;
  return <>{ks.map((k) => <MarkFlag key={k.id} k={k} owner={owner} t={start + k.t - a} left={(k.t - a) * zoom} cls="tmk" />)}</>;
}

function ClipView({ clip, at, project, left, zoom, selected, sync, dragging, lift, xfade, trim, onDown, onEdge, onMenu }: {
  clip: VideoClip; at: number; project: Project; left: number; zoom: number; selected: boolean; sync?: number; dragging: boolean; lift: number; xfade: number;
  /** edge being trimmed right now: ripple (yellow) or roll (red) */
  trim?: { edge: 'l' | 'r'; mode: 'ripple' | 'roll' };
  onDown: (e: React.PointerEvent) => void; onEdge: (e: React.PointerEvent, edge: 'l' | 'r') => void; onMenu: (e: React.MouseEvent) => void;
}) {
  const m = project.media.find((x) => x.id === clip.mediaId);
  const off = useStore((s) => !!s.offline[clip.mediaId]);
  const w = Math.max(4, clipDur(clip) * zoom);
  return (
    <div className={`item clip ${off ? 'offline' : ''} ${selected ? 'sel' : ''} ${dragging ? 'dragging' : ''}`} data-sid={clip.id} data-sk="clip" style={{ left, width: w, top: 3, height: VIDEO_H, transform: lift ? `translateY(${lift}px)` : undefined }} onPointerDown={onDown} onContextMenu={onMenu}>
      <div className="tiles">{tilesFor(m, clip.in, w, zoom, VIDEO_H)}</div>
      <ClipMarks markers={m?.markers} owner={clip.mediaId} a={clip.in} b={clip.out} start={at} zoom={zoom} />
      <span className="item-label clip-label" style={xfade > 0 ? { marginLeft: xfade * zoom + 4 } : undefined}>{off ? <span className="off-tag" title="The file is not where it was. Right-click → Find media…">Offline</span> : null}{clip.detached ? <Icon name="link" size={11} /> : clip.muted ? '🔇 ' : ''}{m?.name}</span>
      {sync ? <SyncBadge n={-sync} /> : null}
      <div className={`edge l ${trim?.edge === 'l' ? `active ${trim.mode}` : ''}`} onPointerDown={(e) => onEdge(e, 'l')} title="Ripple trim: the clips after it move along" />
      <div className={`edge r ${trim?.edge === 'r' ? `active ${trim.mode}` : ''}`} onPointerDown={(e) => onEdge(e, 'r')} title="Ripple trim: the clips after it move along" />
    </div>
  );
}

/** Red box with how many frames a linked sound is shifted against its picture. */
function SyncBadge({ n, sound }: { n: number; sound?: boolean }) {
  const a = Math.abs(n);
  const what = sound ? `Sound is ${a} frame${a === 1 ? '' : 's'} ${n > 0 ? 'later' : 'earlier'} than its picture` : `Picture is ${a} frame${a === 1 ? '' : 's'} ${n > 0 ? 'later' : 'earlier'} than its sound`;
  return <span className="sync-badge" title={`Out of sync: ${what}. Select the sound → Inspector → Put back in sync`}>{n > 0 ? '+' : '−'}{a}</span>;
}

function PlayheadLine({ zoom, scrollRef }: { zoom: number; scrollRef: React.RefObject<HTMLDivElement | null> }) {
  const time = usePlayhead((p) => p.time);
  const playing = usePlayhead((p) => p.playing);
  const x = HEAD + time * zoom;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !playing) return;
    if (x > el.scrollLeft + el.clientWidth - 40 || x < el.scrollLeft + HEAD) el.scrollLeft = x - HEAD - 20;
  }, [x, playing]);
  // scrolled out to the left: it would show over the track names, so it's hidden there
  const [left, setLeft] = useState(0);
  const box = scrollRef.current; // the scroller can be replaced (new project): follow whichever is there
  useEffect(() => {
    const el = box;
    if (!el) return;
    const on = () => setLeft(el.scrollLeft);
    on();
    el.addEventListener('scroll', on, { passive: true });
    return () => el.removeEventListener('scroll', on);
  }, [box]);
  if (x < left + HEAD) return null;
  return <div className="playhead" style={{ left: x }} />;
}

/** Small dropdown under a toolbar button; closes on outside click / Escape. */
function PopMenu({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.parentElement?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, []);
  return <div className="pop-menu" ref={ref}>{children}</div>;
}
