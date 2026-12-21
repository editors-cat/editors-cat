/**
 * Markers. One kind, two homes:
 * - clip markers live on the media file (M in the source viewer, or M on the timeline over a clip), so the
 *   source viewer, every clip cut from that file and the Markers tab all show the same marker;
 * - timeline markers (⇧M, or M over black) live on the open timeline and move with Sync lock like titles.
 * Undoable like any other edit.
 */
import type { Marker, MarkerColor, Project } from '../../shared/types';
import { getState, playhead, toast, update } from './store';
import { closeSource, openSource, srcEl } from './source';
import { clipStarts, isTrackOff, toFrame } from './timeline';
import { engine } from './engine';

/** Owner id of timeline markers (everything else is a media id). */
export const TL = '@timeline';

export const MARKER_COLORS: MarkerColor[] = ['red', 'yellow', 'green', 'blue', 'violet'];
let lastColor: MarkerColor = 'red';

const ADDED = ['Marked. Future you says thanks.', 'Pinned. That moment isn’t going anywhere.', 'Marker down. Very organised of you.', 'Noted. Like a proper assistant editor.'];

/** Marker at the source viewer's current frame (one per frame: pressing M again on it removes it). */
export function addMarkerAtSource(): Marker | null {
  const st = getState();
  const id = st.source;
  const el = srcEl.el;
  if (!id || !el) return null;
  const t = toFrame(el.currentTime, st.project.settings.fps);
  const m = st.project.media.find((x) => x.id === id);
  if (!m) return null;
  const same = m.markers?.find((k) => Math.abs(k.t - t) < 1e-3);
  if (same) {
    removeMarker(id, same.id);
    toast('Marker removed.');
    return null;
  }
  const mk: Marker = { id: Math.random().toString(36).slice(2, 10), t, color: lastColor };
  update((p) => {
    const x = p.media.find((y) => y.id === id);
    if (x) x.markers = [...(x.markers ?? []), mk].sort((a, b) => a.t - b.t);
  });
  if (!(m.markers?.length)) toast(ADDED[Math.floor(Math.random() * ADDED.length)]);
  return mk;
}

/** The list a marker lives in: a media file's, or the open timeline's. */
const home = (p: Project, owner: string): { markers?: Marker[] } | undefined => (owner === TL ? p : p.media.find((y) => y.id === owner));

function edit(mediaId: string, markerId: string, fn: (k: Marker) => void, history = true) {
  update((p) => {
    const k = home(p, mediaId)?.markers?.find((z) => z.id === markerId);
    if (k) fn(k);
  }, { history });
}

export function removeMarker(mediaId: string, markerId: string) {
  update((p) => {
    const x = home(p, mediaId);
    if (x?.markers) {
      x.markers = x.markers.filter((k) => k.id !== markerId);
      if (!x.markers.length) delete x.markers;
    }
  });
}

/** A marker as it sits on the open timeline. */
export type TlMarker = { k: Marker; owner: string; t: number; item?: string };

/**
 * Every marker that shows on the timeline: timeline markers, plus each clip marker inside the used part of
 * every clip (V1, upper tracks, free sound) — a file used twice shows its marker twice.
 */
export function timelineMarkers(p: Project): TlMarker[] {
  const out: TlMarker[] = (p.markers ?? []).map((k) => ({ k, owner: TL, t: k.t }));
  const add = (mediaId: string, item: string, start: number, a: number, b: number) => {
    const m = p.media.find((x) => x.id === mediaId);
    for (const k of m?.markers ?? []) if (k.t >= a - 1e-6 && k.t < b - 1e-6) out.push({ k, owner: mediaId, t: start + (k.t - a), item });
  };
  const st = clipStarts(p);
  p.clips.forEach((c, i) => add(c.mediaId, c.id, st[i], c.in, c.out));
  for (const v of p.vclips) add(v.mediaId, v.id, v.start, v.in, v.in + v.duration);
  for (const a of p.audio) if (!a.link) add(a.mediaId, a.id, a.start, a.in, a.in + a.duration);
  return out.sort((x, y) => x.t - y.t);
}

/** The clip a timeline marker goes on at `t`: the selected one if it's there, else the top visible picture, else free sound. */
function clipUnder(p: Project, t: number): { mediaId: string; src: number; name: string } | null {
  const sel = getState().selection;
  const st = clipStarts(p);
  const at = (s: number, d: number) => t >= s - 1e-6 && t < s + d - 1e-6;
  type C = { id: string; mediaId: string; s: number; in: number; d: number; pri: number };
  const cands: C[] = [];
  p.clips.forEach((c, i) => !isTrackOff(p, 'v1') && cands.push({ id: c.id, mediaId: c.mediaId, s: st[i], in: c.in, d: c.out - c.in, pri: 1 }));
  for (const v of p.vclips) if (!isTrackOff(p, `v${v.track}`)) cands.push({ id: v.id, mediaId: v.mediaId, s: v.start, in: v.in, d: v.duration, pri: v.track });
  for (const a of p.audio) if (!a.link) cands.push({ id: a.id, mediaId: a.mediaId, s: a.start, in: a.in, d: a.duration, pri: 0 });
  const here = cands.filter((c) => at(c.s, c.d) && p.media.find((m) => m.id === c.mediaId)?.kind !== 'image');
  const pick = here.find((c) => c.id === sel?.id) ?? here.sort((a, b) => b.pri - a.pri)[0];
  if (!pick) return null;
  const m = p.media.find((x) => x.id === pick.mediaId)!;
  return { mediaId: m.id, src: toFrame(pick.in + (t - pick.s), p.settings.fps), name: m.name };
}

/**
 * M on the timeline: a marker on the clip under the playhead (so it shows in the source viewer too),
 * or on the timeline itself over black. ⇧M: always on the timeline. Again on the same frame removes it.
 */
export function addMarkerAtPlayhead(onTimeline = false) {
  const p = getState().project;
  const fps = p.settings.fps;
  const t = toFrame(playhead.get().time, fps);
  const c = onTimeline ? null : clipUnder(p, t);
  const owner = c ? c.mediaId : TL;
  const at = c ? c.src : t;
  const same = home(p, owner)?.markers?.find((k) => Math.abs(k.t - at) < 0.5 / fps);
  if (same) {
    removeMarker(owner, same.id);
    toast('Marker removed.');
    return;
  }
  const mk: Marker = { id: Math.random().toString(36).slice(2, 10), t: at, color: lastColor };
  update((pp) => {
    const x = home(pp, owner);
    if (x) x.markers = [...(x.markers ?? []), mk].sort((a, b) => a.t - b.t);
  });
  toast(c ? `Marker on ${c.name}` : 'Timeline marker');
}

/** Playhead to a timeline moment (closes the source viewer). */
export function seekTimeline(t: number) {
  closeSource();
  engine.seek(t);
}

/** [ / ] on the timeline: previous / next marker of any kind. */
export function stepTimelineMarker(dir: -1 | 1) {
  const now = playhead.get().time;
  const ts = timelineMarkers(getState().project).map((m) => m.t);
  const t = dir > 0 ? ts.find((x) => x > now + 1e-3) : [...ts].reverse().find((x) => x < now - 1e-3);
  if (t !== undefined) engine.seek(t);
}

export const setMarkerNote = (mediaId: string, markerId: string, note: string) =>
  edit(mediaId, markerId, (k) => {
    if (note.trim()) k.note = note.trim();
    else delete k.note;
  });

export function cycleMarkerColor(mediaId: string, markerId: string) {
  edit(mediaId, markerId, (k) => {
    k.color = MARKER_COLORS[(MARKER_COLORS.indexOf(k.color ?? 'red') + 1) % MARKER_COLORS.length];
    lastColor = k.color;
  });
}

/** Open the marker's file in the source viewer, parked on the marker. */
export function goToMarker(mediaId: string, t: number) {
  if (getState().source === mediaId && srcEl.el) {
    srcEl.el.pause();
    srcEl.el.currentTime = t;
  } else openSource(mediaId, t);
}

/** Previous / next marker in the open source (Shift+← / Shift+→ would clash with 1 s steps: use [ and ]). */
export function stepMarker(dir: -1 | 1) {
  const st = getState();
  const m = st.project.media.find((x) => x.id === st.source);
  const el = srcEl.el;
  if (!m?.markers?.length || !el) return;
  const now = el.currentTime;
  const k = dir > 0 ? m.markers.find((x) => x.t > now + 1e-3) : [...m.markers].reverse().find((x) => x.t < now - 1e-3);
  if (k) {
    el.pause();
    el.currentTime = k.t;
  }
}
