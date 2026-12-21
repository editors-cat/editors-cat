import { checkOffline } from './offline';
import type { AudioItem, BlurItem, CutDis, GrainItem, LayerClip, MediaInfo, OverlayItem, Project, VideoClip, ProjectSettings, TextItem, TrackRequest, TrackResult } from '../../shared/types';
import { pick, QUIPS } from './cat';
import { noteRecent } from './recent';
import { allTimelineData } from './timelines';
import { exportClips } from './exporter';
import { engine } from './engine';
import { parseSubtitles } from './srt';
import { api, ask, emptyProject, getState, playhead, resetHistory, setState, toast, uid, update, type SelItem } from './store';
import { getStats, loadStats, resetStats, statsForSave, trackCut, trackSave, untrackSave } from './tracker';
import { cutInfo, fitDis, samePair, type CutPair, audioLanes, insertOnTrack, insertTime, openTimeV1, overwriteAudio, overwriteOnTrack, overwriteV1, shiftOverlay, attachSound, clipSpan, clipDur, clipStarts, compactTracks, extractClips, liftClips, removeMap, syncAfterV1Edit, syncApply, syncBase, syncFits, DEFAULT_TEXT, fmtTime, quantize, newAudio, newAudioLane, newClip, placeClip, splitAt, SUBTITLE_TEXT, totalDuration, trackOffset } from './timeline';

const evenRound = (n: number) => Math.max(2, Math.round(n / 2) * 2);

export async function importPaths(paths: string[], target?: 'auto' | 'bin') {
  if (!paths.length) return [];
  const res = (await api.probe(paths)) as (MediaInfo | { error: string; path: string })[];
  const ok = res.filter((r): r is MediaInfo => !('error' in r));
  res.filter((r) => 'error' in r).forEach((r: any) => toast(r.error, 'error'));
  if (!ok.length) return [];
  update((p) => {
    const folder = getState().binFolder;
    const into = folder && p.folders?.some((f) => f.id === folder) ? folder : undefined; // into the open folder
    for (const m of ok) {
      if (!p.media.some((x) => x.id === m.id)) p.media.push(into ? { ...m, folder: into } : m);
    }
    if (target !== 'bin') {
      // first video defines project format
      if (!p.clips.length) {
        const v = ok.find((m) => m.kind === 'video');
        if (v && v.width && v.height) {
          p.settings.width = evenRound(v.width);
          p.settings.height = evenRound(v.height);
          p.settings.fps = Math.round(v.fps * 100) / 100 || 30;
        }
      }
      for (const m of ok) {
        if (m.kind === 'video') placeClip(p, m);
        else if (m.kind === 'audio') p.audio.push({ ...newAudio(m, 0), lane: newAudioLane(p) }); // each on a track of its own
        else if (m.kind === 'image') {
          if (!p.clips.length) p.clips.push(newClip(m));
          else addImageOverlay(p, m, playhead.get().time);
        }
      }
    }
  });
  return ok;
}

export function addImageOverlay(p: Project, m: MediaInfo, t: number) {
  const it = {
    id: uid(),
    type: 'image' as const,
    mediaId: m.id,
    start: t,
    duration: 5,
    fadeIn: 0,
    fadeOut: 0,
    x: 0.85,
    y: 0.15,
    scale: 0.18,
    opacity: 1,
  };
  p.overlays.push(it);
  return it;
}

export async function importDialog() {
  const paths = await api.openMedia();
  await importPaths(paths);
}

export function addText() {
  const t = playhead.get().time;
  const it: TextItem = { id: uid(), type: 'text', text: 'Your title', start: t, duration: 3, fadeIn: 0, fadeOut: 0, x: 0.5, y: 0.5, style: { ...DEFAULT_TEXT } };
  update((p) => void p.overlays.push(it));
  setState({ selection: { kind: 'overlay', id: it.id }, tool: 'select' });
}

export function addBlur() {
  const t = playhead.get().time;
  const p = getState().project;
  const dur = Math.max(1, Math.min(5, (totalDuration(p) || 5) - t));
  const it: BlurItem = { id: uid(), type: 'blur', start: t, duration: dur, fadeIn: 0, fadeOut: 0, shapes: [], mode: 'blur', strength: 24, feather: 8, invert: false };
  update((pp) => void pp.overlays.push(it));
  setState({ selection: { kind: 'overlay', id: it.id }, tool: 'rect' });
  toast('Draw the area to blur in the preview');
}

export async function importSubtitles() {
  const txt = await api.openText(['srt', 'vtt']);
  if (!txt) return;
  const cues = parseSubtitles(txt);
  if (!cues.length) return toast('No subtitles found in file', 'error');
  update((p) => {
    for (const c of cues)
      p.overlays.push({ id: uid(), type: 'text', text: c.text, start: c.start, duration: c.end - c.start, fadeIn: 0, fadeOut: 0, x: 0.5, y: 0.88, style: { ...SUBTITLE_TEXT } });
  });
  toast(`Imported ${cues.length} subtitles`);
}

/** ⌫ removes the selection and closes up Video 1 behind it (ripple); `lift` (Delete) leaves black where it was. */
export function deleteSelection(lift = false) {
  const st = getState();
  if (st.focus === 'bin' && st.binSel.length) return deleteMedia(st.binSel);
  if (!st.multi.length && st.xfSel) {
    for (const x of [st.xfSel, ...(st.xfMore ?? [])]) setCutDissolve(x, 0);
    return setState({ xfSel: null });
  }
  const items = st.multi;
  if (!items.length) return;
  const ids = new Set(items.map((s) => s.id));
  let kept = 0;
  update((p) => {
    if (lift) liftClips(p, ids); // nothing moves: Video 1 keeps a black gap
    else if (st.syncTrim) {
      // Sync lock: each clip comes out of every track at once (right to left); where another video track
      // has a clip over it that would be pushed onto the next one, Video 1 keeps black instead (lift)
      for (const c of [...p.clips].reverse()) {
        if (!ids.has(c.id)) continue;
        const i = p.clips.indexOf(c);
        const a = clipStarts(p)[i];
        const b = syncBase(p, { v1: true, except: ids });
        const map = removeMap(a, a + clipDur(c));
        if (syncFits(p, b, map)) {
          extractClips(p, new Set([c.id]));
          syncApply(p, b, map);
        } else {
          liftClips(p, new Set([c.id]));
          kept++;
        }
      }
    }
    extractClips(p, ids); // ripple, but black gaps in front of them stay
    p.vclips = p.vclips.filter((c) => !ids.has(c.id));
    p.overlays = p.overlays.filter((c) => !ids.has(c.id));
    p.audio = p.audio.filter((c) => !ids.has(c.id));
    compactTracks(p);
  });
  setState({ selection: null, tool: 'select' });
  engine.seek(playhead.get().time);
  if (kept) toast(`Sync lock: ${kept === 1 ? 'one clip was' : `${kept} clips were`} left as black — another video track has a clip over ${kept === 1 ? 'it' : 'them'}`);
}

/** Remove media from the project (never from disk), with the timeline items that use them. */
export async function deleteMedia(mediaIds: string[]) {
  const p = getState().project;
  const ids = new Set(mediaIds);
  const used = allTimelineData(p).reduce((n, d) => n +
    d.clips.filter((c) => ids.has(c.mediaId)).length +
    d.vclips.filter((c) => ids.has(c.mediaId)).length +
    d.audio.filter((c) => ids.has(c.mediaId)).length +
    d.overlays.filter((o) => o.type === 'image' && ids.has(o.mediaId)).length, 0);
  if (used) {
    const n = mediaIds.length;
    const r = await ask(
      `Remove ${n} ${n === 1 ? 'file' : 'files'} from the project?`,
      `${used} ${used === 1 ? 'item on the timeline uses' : 'items on the timelines use'} ${n === 1 ? 'it' : 'them'} and will be removed too. The files stay on your disk.`,
      [{ label: 'Cancel', value: '' }, { label: 'Remove', value: 'remove', kind: 'danger' }],
    );
    if (r !== 'remove') return;
  }
  update((pp) => {
    pp.media = pp.media.filter((m) => !ids.has(m.id));
    for (const d of allTimelineData(pp)) {
      d.clips = d.clips.filter((c) => !ids.has(c.mediaId));
      d.vclips = d.vclips.filter((c) => !ids.has(c.mediaId));
      d.audio = d.audio.filter((c) => !ids.has(c.mediaId));
      d.overlays = d.overlays.filter((o) => !(o.type === 'image' && ids.has(o.mediaId)));
    }
    compactTracks(pp);
  });
  setState({ binSel: [], selection: null });
  engine.seek(playhead.get().time);
}

export function selectAll() {
  const p = getState().project;
  setState({
    focus: 'timeline',
    multi: [
      ...p.clips.map((c) => ({ kind: 'clip' as const, id: c.id })),
      ...p.vclips.map((c) => ({ kind: 'vclip' as const, id: c.id })),
      ...p.overlays.map((c) => ({ kind: 'overlay' as const, id: c.id })),
      ...p.audio.map((c) => ({ kind: 'audio' as const, id: c.id })),
    ],
  });
}

/** With linked selection on, a click on a clip's sound acts on the clip (and so on both). */
function linkTarget(id: string | undefined) {
  const st = getState();
  const a = id ? st.project.audio.find((x) => x.id === id) : undefined;
  return st.linkedSel && a?.link ? a.link : id;
}

/** Cut tool: split one item (and its linked sound) at time t. */
export function cutAt(id: string, t: number) {
  let did = false;
  const linked = getState().linkedSel;
  update((p) => {
    did = splitAt(p, t, linkTarget(id), linked);
  });
  if (did) trackCut();
  else toast('Too close to the edge to cut');
  return did;
}

/** Move an older clip's built-in sound onto the Audio track as a linked item. */
export function separateAudio(id: string) {
  update((p) => {
    const c = p.clips.find((x) => x.id === id) ?? p.vclips.find((x) => x.id === id);
    const m = c && p.media.find((x) => x.id === c.mediaId);
    if (c && m) attachSound(p, c, m);
  });
}

/** Line a linked sound up with its picture again (moves it; slips its source if it can't move far enough). */
export function resyncAudio(id: string) {
  update((p) => {
    const a = p.audio.find((x) => x.id === id);
    const s = a?.link && a.lk ? clipSpan(p, a.link) : null;
    if (!a || !a.lk || !s) return;
    const slip = a.lk.slip;
    if (a.start + slip >= 0) a.start += slip;
    else {
      const m = p.media.find((x) => x.id === a.mediaId);
      a.in = Math.max(0, Math.min((m?.duration ?? 1e9) - a.duration, a.in - slip));
    }
  });
}

/** In/Out marks for exporting part of the timeline (I / O, ⌥X clears). */
export function setMark(which: 'in' | 'out' | 'clear', t = playhead.get().time) {
  update(
    (p) => {
      const m = { ...(p.marks ?? {}) };
      if (which === 'clear') {
        delete p.marks;
        return;
      }
      m[which] = t;
      if (m.in !== undefined && m.out !== undefined && m.out <= m.in) {
        if (which === 'in') delete m.out;
        else delete m.in;
      }
      p.marks = m;
    },
    { history: false },
  );
}

/** The marked range, if it is usable (falls back to the timeline start/end for a missing mark). */
export function markedRange(p: Project): { start: number; end: number } | null {
  const mk = p.marks;
  if (!mk || (mk.in === undefined && mk.out === undefined)) return null;
  const total = totalDuration(p);
  const start = Math.max(0, mk.in ?? 0);
  const end = Math.min(total, mk.out ?? total);
  return end - start > 0.05 ? { start, end } : null;
}

export function addGrain() {
  const p = getState().project;
  const total = totalDuration(p);
  const it: GrainItem = { id: uid(), type: 'grain', start: 0, duration: Math.max(1, total || 5), fadeIn: 0, fadeOut: 0, amount: 0.25, size: 1 };
  update((pp) => void pp.overlays.push(it));
  setState({ selection: { kind: 'overlay', id: it.id }, tool: 'select' });
}

/** Start an empty project; asks to save unsaved changes first. */
/** Ask to save unsaved work first. Resolves false when the user cancels (or cancels the save). */
export async function confirmUnsaved(what: string): Promise<boolean> {
  const st = getState();
  const p = st.project;
  const hasContent = p.media.length || p.clips.length || p.overlays.length || p.audio.length || p.vclips.length;
  if (!st.dirty || !hasContent) return true;
  const name = st.projectPath ? st.projectPath.split(/[\\/]/).pop() : 'Untitled';
  const r = await ask(
    `Save changes before ${what}?`,
    `“${name}” has changes that are not saved. If you don't save, they will be lost.`,
    [{ label: "Don't save", value: 'discard', kind: 'danger' }, { label: 'Cancel', value: '' }, { label: 'Save', value: 'save', kind: 'primary' }],
    pick(QUIPS.unsaved),
  );
  if (!r) return false;
  if (r === 'save') {
    await saveProject();
    if (getState().dirty) return false; // save was cancelled
  }
  return true;
}

/** Close the project (asking to save first) and go back to the start screen. */
export async function closeProject(): Promise<boolean> {
  if (!(await newProject(undefined, 'closing the project'))) return false;
  setState({ startOpen: true });
  return true;
}

export async function newProject(settings?: Partial<ProjectSettings>, what = 'starting a new project'): Promise<boolean> {
  if (!(await confirmUnsaved(what))) return false;
  engine.pause();
  const project = emptyProject();
  if (settings) Object.assign(project.settings, settings);
  setState({ project, projectPath: undefined, dirty: false, selection: null, binSel: [], tool: 'select', tlTool: 'select', binFolder: null });
  resetHistory();
  resetStats();
  engine.seek(0);
  return true;
}

/** New project saved straight into the projects folder under `name` (the start screen's Create). */
export async function newProjectInFolder(name: string, settings: Partial<ProjectSettings>): Promise<boolean> {
  if (!(await newProject(settings))) return false;
  try {
    const p = getState().project;
    const file = await api.createProject(name || 'Untitled', JSON.stringify({ ...p, tracker: getStats() }, null, 1));
    statsForSave(file);
    setState({ projectPath: file, dirty: false });
    noteRecent(file, p);
    toast(`“${file.split(/[\\/]/).pop()}” is in your projects folder`);
  } catch (e: any) {
    toast(`Could not save into the projects folder: ${e.message}`, 'error');
  }
  return true;
}

export function split() {
  const t = playhead.get().time;
  let did = false;
  const linked = getState().linkedSel;
  update((p) => {
    did = splitAt(p, t, linkTarget(getState().selection?.id), linked);
  });
  if (did) trackCut();
  else toast('Nothing to split at the playhead');
}

export function duplicateSelection() {
  const sel = getState().selection;
  if (!sel || sel.kind === 'clip') return;
  update((p) => {
    if (sel.kind === 'vclip') {
      const v = p.vclips.find((x) => x.id === sel.id);
      if (v) {
        const copy = { ...structuredClone(v), id: uid(), start: v.start + v.duration };
        p.vclips.push(copy);
        for (const a of p.audio.filter((x) => x.link === v.id)) p.audio.push({ ...structuredClone(a), id: uid(), link: copy.id });
      }
    } else if (sel.kind === 'overlay') {
      const o = p.overlays.find((x) => x.id === sel.id);
      if (o) p.overlays.push({ ...structuredClone(o), id: uid(), start: o.start + o.duration });
    } else {
      const a = p.audio.find((x) => x.id === sel.id);
      if (a) p.audio.push({ ...structuredClone(a), id: uid(), start: a.start + a.duration });
    }
  });
}

// ---------- project files ----------
export async function saveProject(as = false) {
  const st = getState();
  // the tracker's numbers travel with the file (this save already counted)
  trackSave();
  const json = JSON.stringify({ ...st.project, tracker: getStats() }, null, 1);
  const file = await api.saveProject(json, as ? undefined : st.projectPath);
  if (!file) untrackSave(); // dialog cancelled
  if (file) {
    statsForSave(file);
    setState({ projectPath: file, dirty: false });
    noteRecent(file, getState().project);
    toast('Project saved');
  }
}

/** Open a project: from the Open dialog, an autosave, or straight from a path (start screen). True when it loaded. */
export async function openProject(fromAutosave = false, file?: string): Promise<boolean> {
  if (!(await confirmUnsaved(fromAutosave ? 'restoring an autosave' : 'opening another project'))) return false;
  const r = file ? await api.readProject(file) : await api.openProject(fromAutosave);
  if (!r) {
    if (file) toast('That project file is no longer there', 'error');
    return false;
  }
  try {
    const p = JSON.parse(r.json) as Project;
    if (p.version !== 1) throw new Error('Unknown project version');
    engine.pause();
    const fresh = (await api.probe(p.media.map((m) => m.path), true)) as (MediaInfo | { error: string; path: string })[];
    // refreshed media may get new ids (file changed); remap references
    const idMap = new Map<string, string>();
    p.media = p.media.map((m) => {
      const f = fresh.find((x) => !('error' in x) && x.path === m.path) as MediaInfo | undefined;
      if (!f) return m;
      idMap.set(m.id, f.id);
      return { ...f, folder: m.folder, fav: m.fav, poster: m.poster, posterPath: m.posterPath, markers: m.markers }; // keep its folder, favourite mark, thumbnail and markers
    });
    const re = (id: string) => idMap.get(id) ?? id;
    p.vclips ??= [];
    for (const d of allTimelineData(p)) {
      d.clips.forEach((c) => (c.mediaId = re(c.mediaId)));
      d.audio.forEach((a) => (a.mediaId = re(a.mediaId)));
      d.overlays.forEach((o) => o.type === 'image' && (o.mediaId = re(o.mediaId)));
      (d.vclips ?? []).forEach((v) => (v.mediaId = re(v.mediaId)));
    }
    // an autosave copy belongs to its original project file (or to an untitled one)
    const auto = (p as Project & { autosave?: { of: string | null } }).autosave;
    delete (p as { autosave?: unknown }).autosave;
    const path = auto ? auto.of ?? undefined : r.path;
    loadStats(p.tracker, path);
    delete p.tracker; // kept by the tracker, not in the editing state
    const loaded = { ...emptyProject(), ...p };
    quantize(loaded); // older projects: put everything on whole frames
    setState({ project: loaded, projectPath: path, dirty: !!auto, selection: null, binSel: [], binFolder: null });
    if (auto) toast(`Autosave restored${auto.of ? ' — Save to put it back into the project file' : ''}`);
    resetHistory();
    engine.seek(0);
    if (path) noteRecent(path, loaded);
    setState({ offline: {} });
    const off = await checkOffline();
    if (off) toast(`${off} media file${off === 1 ? ' is' : 's are'} offline. Right-click a red clip → Find media…`, 'error');
    return true;
  } catch (e: any) {
    toast(`Cannot open project: ${e.message}`, 'error');
    return false;
  }
}

/** Follow the object under a blur item's shapes through the video and store the motion on the item. */
export async function trackBlur(itemId: string) {
  if (getState().tracking) return;
  const p = getState().project;
  const it = p.overlays.find((o) => o.id === itemId) as BlurItem | undefined;
  if (!it || it.type !== 'blur') return;
  if (!it.shapes.length) return toast('Draw a shape around the object first');
  if (!p.clips.length) return toast('There is no video to track', 'error');
  const fps = p.settings.fps;
  const total = totalDuration(p);
  const end = Math.min(total, it.start + it.duration);
  let anchor = playhead.get().time;
  if (anchor < it.start || anchor >= end) anchor = it.start;
  engine.pause();
  // the shapes as they are on screen at the anchor become the new reference
  const [dx, dy] = trackOffset(it, anchor);
  const shapes = it.shapes.map((s) => ({ ...s, pts: s.pts.map((v, i) => v + (i % 2 ? dy : dx)) }));
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const s of shapes)
    for (let i = 0; i < s.pts.length; i += 2) {
      x0 = Math.min(x0, s.pts[i]);
      x1 = Math.max(x1, s.pts[i]);
      y0 = Math.min(y0, s.pts[i + 1]);
      y1 = Math.max(y1, s.pts[i + 1]);
    }
  const req: TrackRequest = {
    id: uid(), clips: exportClips(p), total, width: p.settings.width, height: p.settings.height, fps, bg: p.settings.bg,
    start: it.start, end, anchor, box: [Math.max(0, x0), Math.max(0, y0), Math.min(1, x1), Math.min(1, y1)],
  };
  setState({ tracking: { itemId, reqId: req.id, progress: 0 } });
  const off = api.on('track:progress', (m: { id: string; progress: number }) => {
    const tr = getState().tracking;
    if (tr && m.id === tr.reqId) setState({ tracking: { ...tr, progress: m.progress } });
  });
  let r: TrackResult;
  try {
    r = (await api.track(req)) as TrackResult;
  } finally {
    off();
    setState({ tracking: null });
  }
  if (!r.ok) {
    if (r.error !== 'Cancelled') toast(`Tracking failed: ${r.error}`, 'error');
    return;
  }
  update((pp) => {
    const o = pp.overlays.find((q) => q.id === itemId) as BlurItem | undefined;
    if (!o) return;
    o.shapes = shapes;
    o.track = { t0: r.t0, fps: r.fps, d: r.d, anchor };
  });
  toast(r.lost !== undefined ? `Tracked · the object was lost around ${fmtTime(r.lost, fps)}, check the mask there` : 'Tracked · the mask now follows the object');
}

export function cancelTracking() {
  const tr = getState().tracking;
  if (tr) api.cancelTrack(tr.reqId);
}

/** Remove the motion; the shapes stay where they are at the playhead. */
export function clearTrack(itemId: string) {
  update((p) => {
    const o = p.overlays.find((q) => q.id === itemId) as BlurItem | undefined;
    if (!o?.track) return;
    const [dx, dy] = trackOffset(o, playhead.get().time);
    o.shapes = o.shapes.map((s) => ({ ...s, pts: s.pts.map((v, i) => v + (i % 2 ? dy : dx)) }));
    delete o.track;
  });
}

/** Fade / cross dissolve on an item edge (from the timeline's right-click menu). */
export type EdgeTarget = { kind: 'clip' | 'vclip' | 'overlay' | 'audio'; id: string; edge: 'in' | 'out' };

export function setEdgeFade(t: EdgeTarget, how: 'fade' | 'dissolve', dur: number) {
  if (how === 'dissolve' && t.kind === 'clip') {
    const p = getState().project;
    const i = p.clips.findIndex((c) => c.id === t.id);
    const b = t.edge === 'in' ? p.clips[i] : p.clips[i + 1];
    if (b) setCutDissolve({ kind: 'v1', id: b.id }, dur);
    return;
  }
  let msg: string | null = null;
  update((p) => {
    if (t.kind === 'clip') {
      if (getState().syncTrim) {
        const prev = getState().project; // a dissolve overlaps the clips: Sync lock keeps the rest in step
        setEdgeFadeClip(p, t, how, dur);
        msg = syncAfterV1Edit(p, prev);
        return;
      }
      setEdgeFadeClip(p, t, how, dur);
      return;
    }
    edgeFadeOther(p, t, dur);
  });
  if (msg) toast(msg);
}

function setEdgeFadeClip(p: Project, t: EdgeTarget, how: 'fade' | 'dissolve', dur: number) {
  {
      const i = p.clips.findIndex((c) => c.id === t.id);
      if (i < 0) return;
      const c = p.clips[i];
      if (how === 'dissolve') {
        // a dissolve belongs to the later clip of the pair
        const later = t.edge === 'in' ? c : p.clips[i + 1];
        if (later) later.xfade = dur;
        if (dur > 0) {
          if (t.edge === 'in') c.fadeIn = 0;
          else c.fadeOut = 0;
        }
      } else {
        if (t.edge === 'in') {
          c.fadeIn = dur;
          if (dur > 0) c.xfade = 0;
        } else {
          c.fadeOut = dur;
          const nx = p.clips[i + 1];
          if (nx && dur > 0) nx.xfade = 0;
        }
      }
  }
}

function edgeFadeOther(p: Project, t: EdgeTarget, dur: number) {
  {
    const list = (t.kind === 'vclip' ? p.vclips : t.kind === 'audio' ? p.audio : p.overlays) as { id: string; fadeIn: number; fadeOut: number; duration: number }[];
    const o = list.find((x) => x.id === t.id);
    if (!o) return;
    const d = Math.min(dur, o.duration);
    if (t.edge === 'in') o.fadeIn = d;
    else o.fadeOut = d;
  }
}

// ---------- copy / paste on the timeline ----------

/** What ⌘C took: copies of the items, with where they were (their times relative to `t0`). */
let board: { t0: number; dur: number; clips: { c: VideoClip; s: number }[]; vclips: LayerClip[]; overlays: OverlayItem[]; audio: AudioItem[] } | null = null;

/** Black put in at a cut: the length it gets unless another is picked. */
export const BLACK_DUR = 5;
export const DISSOLVE_DUR = 1;

export type { CutPair };

/** Video cut ↔ the cuts of its linked sounds (and back): a dissolve on one goes on all of them, unless they're unlinked. */
export function linkedCuts(p: Project, pair: CutPair): CutPair[] {
  if (!getState().linkedSel) return []; // linking off: picture and sound each get their own
  const info = cutInfo(p, pair);
  if (!info) return [];
  const out: CutPair[] = [];
  if (pair.edge) {
    // a fade at an edge: the linked items whose same edge is in the same place
    const half = 0.5 / p.settings.fps;
    const at = (x: CutPair) => cutInfo(p, x)?.cut;
    const ids = pair.kind === 'audio' ? [p.audio.find((a) => a.id === pair.id)?.link].filter(Boolean) as string[] : [pair.id];
    const cand: CutPair[] = pair.kind === 'audio'
      ? ids.flatMap((id) => [{ kind: 'v1', id, edge: pair.edge }, { kind: 'layer', id, edge: pair.edge }] as CutPair[])
      : [];
    for (const v of ids) for (const a of p.audio) if (a.link === v && a.id !== pair.id) cand.push({ kind: 'audio', id: a.id, edge: pair.edge });
    for (const c of cand) {
      const t = at(c);
      if (t !== undefined && Math.abs(t - info.cut) < half) out.push(c);
    }
    return out;
  }
  const soundCuts = (clipA: string, clipB: string, skip?: string) => {
    for (const sb of p.audio) {
      if (sb.link !== clipB || sb.id === skip) continue;
      const ai = cutInfo(p, { kind: 'audio', id: sb.id });
      if (ai && p.audio.find((x) => x.id === ai.a)?.link === clipA) out.push({ kind: 'audio', id: sb.id });
    }
  };
  if (pair.kind !== 'audio') {
    soundCuts(info.a, info.b);
    return out;
  }
  const sa = p.audio.find((x) => x.id === info.a);
  const sb = p.audio.find((x) => x.id === info.b);
  if (!sa?.link || !sb?.link) return out;
  for (const kind of ['v1', 'layer'] as const) {
    const vi = cutInfo(p, { kind, id: sb.link });
    if (vi && vi.a === sa.link) out.push({ kind, id: sb.link });
  }
  if (out.length) soundCuts(sa.link, sb.link, sb.id);
  return out;
}

/** The dissolves picked (xfSel plus the ⌘-added ones), each once — a linked partner of one already in counts as in. */
export function pickedDissolves(p: Project, sel: CutPair | null | undefined, more: CutPair[] = []): CutPair[] {
  const out: CutPair[] = [];
  const seen: CutPair[] = [];
  for (const x of sel ? [sel, ...more] : more) {
    if (seen.some((y) => samePair(x, y)) || !cutInfo(p, x)) continue;
    out.push(x);
    seen.push(x, ...linkedCuts(p, x));
  }
  return out;
}

/** Where a dissolve stood when an edit of it began (with the cuts that move along), and how far it may reach. */
export type XfBase = { pairs: CutPair[]; cut: number; l: number; r: number; maxL: number; maxR: number };

export function dissolveBase(p: Project, pair: CutPair): XfBase | null {
  const info = cutInfo(p, pair);
  const d = fitDis(info);
  if (!info || !d) return null;
  const pairs = [pair, ...linkedCuts(p, pair)];
  let { maxL, maxR } = info;
  for (const x of pairs.slice(1)) {
    const o = cutInfo(p, x);
    if (o) {
      maxL = Math.min(maxL, o.maxL);
      maxR = Math.min(maxR, o.maxR);
    }
  }
  return { pairs, cut: info.cut, l: Math.min(d.l, maxL), r: Math.min(d.r, maxR), maxL, maxR };
}

type Faded = { dis?: CutDis; fadeIn: number; fadeOut: number; fadePre?: number; fadePost?: number };
function itemOf(p: Project, pair: CutPair): Faded | undefined {
  return pair.kind === 'v1' ? p.clips.find((c) => c.id === pair.id) : pair.kind === 'layer' ? p.vclips.find((v) => v.id === pair.id) : p.audio.find((a) => a.id === pair.id);
}

function putDis(p: Project, pairs: CutPair[], d: CutDis | null) {
  for (const x of pairs) {
    const it = itemOf(p, x);
    if (!it) continue;
    if (x.edge === 'in') {
      // a fade at an edge: inside the item it's the plain fade, past the edge the reach into empty space
      it.fadeIn = d?.r ?? 0;
      if (d?.l) it.fadePre = d.l;
      else delete it.fadePre;
    } else if (x.edge === 'out') {
      it.fadeOut = d?.l ?? 0;
      if (d?.r) it.fadePost = d.r;
      else delete it.fadePost;
    } else if (d) it.dis = { ...d };
    else delete it.dis;
  }
}

const frames = (t: number, fps: number) => Math.round(t * fps) / fps;

/** New length of a dissolve, growing or shrinking on both sides of where it is. Only the dissolve changes. */
export function dissolveLen(p: Project, base: XfBase, want: number) {
  const fps = p.settings.fps;
  const grow = (want - (base.l + base.r)) / 2;
  let l = Math.max(0, Math.min(base.maxL, frames(base.l + grow, fps)));
  let r = Math.max(0, Math.min(base.maxR, frames(base.r + grow, fps)));
  if (l + r < 1 / fps) [l, r] = base.r > 0 || base.maxR >= 1 / fps ? [l, 1 / fps] : [1 / fps, r];
  putDis(p, base.pairs, { l, r });
}

/** Slide a dissolve along its cut by `dt` (more of it after the cut, less before, or back). The cut stays where it is. */
export function dissolveMove(p: Project, base: XfBase, dt: number) {
  const k = Math.max(base.l - base.maxL, -base.r, Math.min(base.l, base.maxR - base.r, frames(dt, p.settings.fps)));
  putDis(p, base.pairs, { l: base.l - k, r: base.r + k });
}

/** Line a dissolve up with its cut: ending on it, centered on it, or starting on it (Resolve's alignment). */
export function alignDissolve(pair: CutPair, how: 'end' | 'center' | 'start') {
  const base = dissolveBase(getState().project, pair);
  if (!base) return;
  const d = base.l + base.r;
  const fps = getState().project.settings.fps;
  const l = how === 'end' ? Math.min(d, base.maxL) : how === 'start' ? 0 : Math.min(base.maxL, frames(d / 2, fps));
  const r = how === 'start' ? Math.min(d, base.maxR) : how === 'end' ? 0 : Math.min(base.maxR, d - l);
  if (l + r < 1 / fps) return toast('No spare frames on that side of the cut');
  update((p) => putDis(p, base.pairs, { l, r }));
}

/**
 * Put a cross dissolve on a cut (or take it off): centered on the cut, made of the spare frames past it on both
 * sides — like Resolve, nothing in the edit moves or changes length. Linked sounds get the same dissolve.
 */
export function setCutDissolve(c: CutPair, d: number) {
  const p0 = getState().project;
  const info = cutInfo(p0, c);
  if (!info) return;
  const pairs = [c, ...linkedCuts(p0, c)];
  if (d <= 0) return update((p) => putDis(p, pairs, null));
  let { maxL, maxR } = info;
  for (const x of pairs.slice(1)) {
    const o = cutInfo(p0, x);
    if (o) {
      maxL = Math.min(maxL, o.maxL);
      maxR = Math.min(maxR, o.maxR);
    }
  }
  const fps = p0.settings.fps;
  if (c.edge) {
    // a new fade at an edge sits inside the item (slide it out past the edge afterwards if there's room)
    const fl = (x: number) => Math.floor(x * fps + 1e-6) / fps;
    const k = Math.min(Math.round(d * fps) / fps, fl(c.edge === 'in' ? maxR : maxL));
    if (k < 1 / fps) return;
    update((p) => putDis(p, pairs, c.edge === 'in' ? { l: 0, r: k } : { l: k, r: 0 }));
    return;
  }
  const n = Math.round(d * fps); // whole frames: an odd count leans one frame past the cut
  const fl = (x: number) => Math.floor(x * fps + 1e-6) / fps;
  const l = Math.min(Math.floor(n / 2) / fps, fl(maxL));
  const r = Math.min((n - Math.floor(n / 2)) / fps, fl(maxR));
  if (l + r < 1 / fps) return toast('No spare frames past this cut — a dissolve needs a little extra media on the clips');
  update((p) => putDis(p, pairs, { l, r }));
  const got = l + r;
  const what = c.kind === 'audio' ? 'Crossfade' : 'Dissolve';
  toast(got < d - 1e-3 ? `${what} · ${+got.toFixed(2)}s — that's all the spare frames there are` : `${what} · ${+got.toFixed(2)}s${pairs.length > 1 && c.kind !== 'audio' ? ' (with its sound)' : ''}`);
}

/** Insert `d` seconds of black at `T` on every track (whatever lies across it is cut, the rest moves right). */
export function insertBlack(T: number, d = BLACK_DUR) {
  update((p) => insertTime(p, T, d));
  toast(`Inserted ${+d.toFixed(2)}s of black`);
}

/** ⌘C: copy the selected timeline items (with their sound when linked selection is on). */
export function copySelection(): boolean {
  const st = getState();
  const p = st.project;
  const ids = new Set(st.multi.map((x) => x.id));
  if (st.selection) ids.add(st.selection.id);
  if (!ids.size) return false;
  const starts = clipStarts(p);
  const clips = p.clips.flatMap((c, i) => (ids.has(c.id) ? [{ c: structuredClone(c), s: starts[i] }] : []));
  const vclips = p.vclips.filter((v) => ids.has(v.id)).map((v) => structuredClone(v));
  const overlays = p.overlays.filter((o) => ids.has(o.id)).map((o) => structuredClone(o));
  const pics = new Set([...clips.map((x) => x.c.id), ...vclips.map((v) => v.id)]);
  const lanes = audioLanes(p);
  const audio = p.audio
    .filter((a) => ids.has(a.id))
    .map((a) => {
      const c = structuredClone(a);
      c.lane = lanes.get(a.id) ?? 0;
      if (c.link && !pics.has(c.link)) {
        delete c.link; // its picture stays behind: pasted as free sound
        delete c.lk;
      }
      return c;
    });
  const spans = [
    ...clips.map((x) => [x.s, x.s + clipDur(x.c)]),
    ...vclips.map((v) => [v.start, v.start + v.duration]),
    ...overlays.map((o) => [o.start, o.start + o.duration]),
    ...audio.map((a) => [a.start, a.start + a.duration]),
  ];
  if (!spans.length) return false;
  const t0 = Math.min(...spans.map((x) => x[0]));
  // an insert makes room up to the end of the picture (sound hanging over an L cut doesn't count)
  const npic = clips.length + vclips.length;
  const dur = Math.max(...(npic ? spans.slice(0, npic) : spans).map((x) => x[1])) - t0;
  board = { t0, dur, clips, vclips, overlays, audio };
  const n = clips.length + vclips.length + overlays.length + audio.length;
  toast(`Copied ${n} item${n === 1 ? '' : 's'}`);
  return true;
}

/**
 * Paste what ⌘C took at the playhead, keeping its tracks and spacing.
 * Plain paste overwrites what is there; `insert` (⌘B) makes room first — on every track with Sync lock on,
 * otherwise on the tracks it lands on.
 */
export function pasteBoard(insert = false) {
  const b = board;
  if (!b) {
    toast('Nothing to paste: copy clips on the timeline with ⌘C first');
    return;
  }
  const T = playhead.get().time;
  const sel: SelItem[] = [];
  update((p) => {
    const at = (s: number) => Math.max(0, T + (s - b.t0));
    if (insert) {
      if (getState().syncTrim) insertTime(p, T, b.dur);
      else {
        if (b.clips.length) openTimeV1(p, T, b.dur);
        for (const tr of new Set(b.vclips.map((v) => v.track))) insertOnTrack(p, tr, T, b.dur);
      }
    }
    const ids = new Map<string, string>();
    for (const { c, s } of b.clips) {
      const n = structuredClone(c);
      n.id = uid();
      n.xfade = 0;
      delete n.gap;
      ids.set(c.id, n.id);
      overwriteV1(p, n, at(s));
      sel.push({ kind: 'clip', id: n.id });
    }
    for (const v of b.vclips) {
      const n = structuredClone(v);
      n.id = uid();
      n.start = at(v.start);
      ids.set(v.id, n.id);
      overwriteOnTrack(p, n.track, n.start, n.start + n.duration);
      p.vclips.push(n);
      sel.push({ kind: 'vclip', id: n.id });
    }
    for (const o of b.overlays) {
      const n = structuredClone(o);
      n.id = uid();
      shiftOverlay(n, at(o.start) - o.start);
      p.overlays.push(n);
      sel.push({ kind: 'overlay', id: n.id });
    }
    for (const a of b.audio) {
      const n = structuredClone(a);
      n.id = uid();
      n.start = at(a.start);
      if (n.link) n.link = ids.get(n.link);
      if (!n.link) {
        delete n.link;
        delete n.lk;
        if (!insert) overwriteAudio(p, n.lane ?? 0, n.start, n.start + n.duration);
      }
      p.audio.push(n);
      sel.push({ kind: 'audio', id: n.id });
    }
  });
  setState({ selection: sel[0] ?? null, multi: sel, focus: 'timeline' });
  engine.seek(T + b.dur); // like other editors: the playhead waits after what was pasted, ready for the next one
  toast(insert ? 'Pasted · insert' : 'Pasted · overwrite');
}
