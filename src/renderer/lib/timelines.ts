/**
 * Several timelines per project (e.g. versions of the cut). Media is shared; the open timeline's items
 * live in the project's top-level fields, the others are parked in `timelines[i].data`.
 */
import type { Project, TimelineData, TimelineEntry } from '../../shared/types';
import { engine } from './engine';
import { ask, getState, playhead, setState, toast, uid, update } from './store';
import { totalDuration } from './timeline';
import { closeSource } from './source';

const take = (p: Project): TimelineData => ({ clips: p.clips, vclips: p.vclips, overlays: p.overlays, audio: p.audio, marks: p.marks, markers: p.markers, tracksOff: p.tracksOff, trackNames: p.trackNames, look: p.look });
const put = (p: Project, d: TimelineData) => {
  p.clips = d.clips;
  p.vclips = d.vclips;
  p.overlays = d.overlays;
  p.audio = d.audio;
  p.marks = d.marks;
  p.markers = d.markers;
  p.tracksOff = d.tracksOff;
  p.trackNames = d.trackNames;
  p.look = d.look;
};
const empty = (): TimelineData => ({ clips: [], vclips: [], overlays: [], audio: [] });

/** The project's timelines (an older project has one, created here on the fly). */
export function timelinesOf(p: Project): { list: TimelineEntry[]; active: string } {
  if (p.timelines?.length && p.activeTimeline && p.timelines.some((t) => t.id === p.activeTimeline)) return { list: p.timelines, active: p.activeTimeline };
  return { list: [{ id: 'main', name: 'Timeline 1' }], active: 'main' };
}

function ensure(p: Project) {
  const { list, active } = timelinesOf(p);
  p.timelines = list;
  p.activeTimeline = active;
  return p.timelines;
}

/** Every timeline's items, the open one included (for media clean-up and id remapping). */
export function allTimelineData(p: Project): TimelineData[] {
  return [p, ...(p.timelines ?? []).filter((t) => t.id !== p.activeTimeline && t.data).map((t) => t.data!)];
}

export function timelineDuration(p: Project, t: TimelineEntry) {
  if (t.id === timelinesOf(p).active) return totalDuration(p);
  return t.data ? totalDuration({ ...p, ...t.data }) : 0;
}

function uniqueName(list: TimelineEntry[], base: string) {
  const names = new Set(list.map((t) => t.name));
  if (!names.has(base)) return base;
  const stem = base.replace(/\s+(v)?\d+$/i, '');
  const v = /\sv\d+$/i.test(base) ? ' v' : ' ';
  for (let i = 2; ; i++) if (!names.has(`${stem}${v}${i}`)) return `${stem}${v}${i}`;
}

/** Park the open timeline and open `id` (undoable). */
function activate(p: Project, id: string) {
  const list = ensure(p);
  const cur = list.find((t) => t.id === p.activeTimeline)!;
  cur.data = take(p);
  cur.t = playhead.get().time;
  const next = list.find((t) => t.id === id)!;
  put(p, next.data ?? empty());
  delete next.data;
  p.activeTimeline = id;
  return next.t ?? 0;
}

function afterSwitch(t: number) {
  closeSource();
  setState({ selection: null, multi: [], peek: null });
  engine.seek(t);
}

export function openTimeline(id: string) {
  const p = getState().project;
  if (timelinesOf(p).active === id) return;
  engine.pause();
  let t = 0;
  update((pp) => void (t = activate(pp, id)));
  afterSwitch(t);
}

export function newTimeline() {
  engine.pause();
  const id = uid();
  update((pp) => {
    const list = ensure(pp);
    list.push({ id, name: uniqueName(list, `Timeline ${list.length + 1}`), data: empty() });
    activate(pp, id);
  });
  afterSwitch(0);
}

/** New timeline named after `base`, filled by `build` (one undo step). Returns its name. */
export function newTimelineWith(base: string, build: (p: Project) => void) {
  engine.pause();
  const id = uid();
  let name = base;
  update((pp) => {
    const list = ensure(pp);
    name = uniqueName(list, base);
    list.push({ id, name, data: empty() });
    activate(pp, id);
    build(pp);
  });
  afterSwitch(0);
  return name;
}

/** New ids for a copied timeline (a sound's link follows its clip). */
function reId(d: TimelineData) {
  const map = new Map<string, string>();
  for (const list of [d.clips, d.vclips, d.overlays, d.audio] as { id: string }[][])
    for (const it of list) {
      const n = uid();
      map.set(it.id, n);
      it.id = n;
    }
  for (const a of d.audio) if (a.link) a.link = map.get(a.link) ?? a.link;
  return d;
}

/** Copy of a timeline to try another version of the cut. */
export function duplicateTimeline(id: string) {
  engine.pause();
  const nid = uid();
  let t = 0;
  update((pp) => {
    const list = ensure(pp);
    const i = list.findIndex((x) => x.id === id);
    const src = list[i];
    const data = reId(structuredClone(src.id === pp.activeTimeline ? take(pp) : src.data ?? empty()));
    list.splice(i + 1, 0, { id: nid, name: uniqueName(list, /\sv\d+$/i.test(src.name) ? src.name : `${src.name} v2`), data, t: src.id === pp.activeTimeline ? playhead.get().time : src.t });
    t = activate(pp, nid);
  });
  afterSwitch(t);
  toast("A new version of the cut. Every editor deserves their own.");
}

export function renameTimeline(id: string, name: string) {
  const n = name.trim();
  if (!n) return;
  update((pp) => {
    const t = ensure(pp).find((x) => x.id === id);
    if (t) t.name = n;
  });
}

export async function deleteTimeline(id: string) {
  const p = getState().project;
  const { list, active } = timelinesOf(p);
  if (list.length < 2) return;
  const t = list.find((x) => x.id === id)!;
  const d = id === active ? take(p) : t.data ?? empty();
  const n = d.clips.length + d.vclips.length + d.overlays.length + d.audio.length;
  if (n) {
    const r = await ask(`Delete “${t.name}”?`, `It has ${n} ${n === 1 ? 'item' : 'items'}. The media stay in the project. You can undo this.`, [{ label: 'Cancel', value: '' }, { label: 'Delete', value: 'del', kind: 'danger' }]);
    if (r !== 'del') return;
  }
  engine.pause();
  let tt: number | null = null;
  update((pp) => {
    const l = ensure(pp);
    if (id === pp.activeTimeline) {
      const i = l.findIndex((x) => x.id === id);
      const next = l[i + 1] ?? l[i - 1];
      tt = activate(pp, next.id);
    }
    pp.timelines = pp.timelines!.filter((x) => x.id !== id);
  });
  if (tt !== null) afterSwitch(tt);
}
