import type { MediaInfo, Project } from '../../shared/types';
import { allTimelineData } from './timelines';
import { engine } from './engine';
import { api, getState, setState, toast, update } from './store';

/**
 * Offline media: the original file of a media item is not on disk any more (moved, renamed,
 * drive unplugged). The project keeps the item; the timeline, the monitor and the media panel
 * mark it, and "Find media…" points it at the file's new place (one by hand, the rest by name).
 */

export const isOffline = (id: string) => !!getState().offline[id];

const dirOf = (p: string) => p.replace(/[\\/][^\\/]*$/, '');

/** Look on disk for every media file of the project; marks the missing ones offline (and back online when they return). */
export async function checkOffline() {
  const media = getState().project.media;
  const ok = media.length ? await api.exists(media.map((m) => m.path)) : [];
  const next: Record<string, true> = {};
  media.forEach((m, i) => !ok[i] && (next[m.id] = true));
  const prev = getState().offline;
  const keys = Object.keys(next);
  if (keys.length === Object.keys(prev).length && keys.every((k) => prev[k])) return keys.length;
  // a file that came back: drop the players that gave up on it, so they open it again
  const back = Object.keys(prev).filter((k) => !next[k]);
  const gone = keys.filter((k) => !prev[k]);
  const byId = new Map(getState().project.media.map((m) => [m.id, m]));
  engine.forget([...back, ...gone].map((id) => byId.get(id)).filter((m): m is MediaInfo => !!m));
  setState({ offline: next });
  engine.requestRender();
  return keys.length;
}

let watching = false;
/** Keep checking while the app is in front (and the moment it comes back to the front). */
export function watchOffline() {
  if (watching) return;
  watching = true;
  setInterval(() => document.visibilityState === 'visible' && checkOffline(), 3000);
  window.addEventListener('focus', () => checkOffline());
}

/** Media used by any timeline of the project. */
export function usedMediaIds(p: Project) {
  const ids = new Set<string>();
  for (const d of allTimelineData(p)) {
    d.clips.forEach((c) => ids.add(c.mediaId));
    d.audio.forEach((a) => ids.add(a.mediaId));
    (d.vclips ?? []).forEach((v) => ids.add(v.mediaId));
    d.overlays.forEach((o) => o.type === 'image' && ids.add(o.mediaId));
  }
  return ids;
}

/** Offline media the timelines use (export can't be made without them). */
export function usedOffline(p: Project = getState().project) {
  const used = usedMediaIds(p);
  return p.media.filter((m) => used.has(m.id) && isOffline(m.id));
}

/** How far into the file the timelines reach (a new file must be at least this long). */
function neededLength(p: Project, id: string) {
  let need = 0;
  for (const d of allTimelineData(p)) {
    d.clips.forEach((c) => c.mediaId === id && (need = Math.max(need, c.out)));
    d.audio.forEach((a) => a.mediaId === id && (need = Math.max(need, a.in + a.duration)));
    (d.vclips ?? []).forEach((v) => v.mediaId === id && (need = Math.max(need, v.in + v.duration)));
  }
  return need;
}

/** Point every reference at new media ids (old id → new id), in all timelines. */
export function remapMediaIds(p: Project, idMap: Map<string, string>) {
  if (!idMap.size) return;
  const re = (id: string) => idMap.get(id) ?? id;
  for (const d of allTimelineData(p)) {
    d.clips.forEach((c) => (c.mediaId = re(c.mediaId)));
    d.audio.forEach((a) => (a.mediaId = re(a.mediaId)));
    d.overlays.forEach((o) => o.type === 'image' && (o.mediaId = re(o.mediaId)));
    (d.vclips ?? []).forEach((v) => (v.mediaId = re(v.mediaId)));
  }
}

/** Trailing folder names two paths share: picks the right one of several files with the same name. */
function likeness(oldPath: string, cand: string) {
  const a = oldPath.split(/[\\/]/).reverse();
  const b = cand.split(/[\\/]/).reverse();
  let n = 0;
  while (n < a.length && n < b.length && a[n].toLowerCase() === b[n].toLowerCase()) n++;
  return n;
}

/** Same file as before? Same kind, length within a frame or two, same picture size. */
function sameFile(m: MediaInfo, f: { kind: string; duration: number; width: number; height: number } | null) {
  if (!f || f.kind !== m.kind) return false;
  if (m.kind !== 'image' && Math.abs(f.duration - m.duration) > Math.max(0.08, 2 / (m.fps || 25))) return false;
  return m.kind === 'audio' || !m.width || (f.width === m.width && f.height === m.height);
}

/**
 * Pick, for each offline item, the found file that is really it: of the files with its name, the one whose
 * folders look most like the old place AND that matches it (kind, length, size). Camera cards all have a C0001.MP4;
 * this keeps card A's clip from being linked to card B's. Files found by name that don't match are reported.
 */
async function match(list: MediaInfo[], found: Record<string, string[]>, taken: Set<string>) {
  const cands = new Map(list.map((m) => [m.id, (found[m.name.toLowerCase()] ?? []).filter((c) => !taken.has(c)).sort((x, y) => likeness(m.path, y) - likeness(m.path, x))]));
  const all = [...new Set([...cands.values()].flat())];
  const info = new Map<string, Awaited<ReturnType<typeof api.peekMedia>>[number]>();
  if (all.length) (await api.peekMedia(all)).forEach((x, i) => info.set(all[i], x));
  const pairs: { m: MediaInfo; path: string }[] = [];
  const differ: string[] = [];
  for (const m of list) {
    const cs = cands.get(m.id) ?? [];
    const c = cs.find((x) => !taken.has(x) && sameFile(m, info.get(x) ?? null));
    if (c) {
      taken.add(c);
      pairs.push({ m, path: c });
    } else if (cs.length) differ.push(m.name);
  }
  return { pairs, differ };
}

/** The offline items a right-click is about: these ids if any is offline, else nothing. */
export function offlineOf(ids: string[]) {
  const p = getState().project;
  return [...new Set(ids)].map((id) => p.media.find((m) => m.id === id)).filter((m): m is MediaInfo => !!m && isOffline(m.id));
}

/**
 * Find media: the user shows where the first file is now; every other offline file is then
 * looked for by name next to it (its folder and the folders around it), like a moved card or drive.
 */
export async function findMedia(ids: string[], at?: string) {
  await checkOffline();
  const targets = offlineOf(ids);
  if (!targets.length) return toast('That media is online. Nothing to find.');
  const first = targets[0];
  const picked = at ?? (await api.locateMedia(first.name, dirOf(first.path)));
  if (!picked) return;
  const rest = getState().project.media.filter((m) => isOffline(m.id) && m.id !== first.id);
  const taken = new Set([picked]);
  let differ: string[] = [];
  const pairs: { m: MediaInfo; path: string }[] = [{ m: first, path: picked }];
  if (rest.length) {
    const here = dirOf(picked);
    toast(`Looking for ${rest.length} more next to it…`);
    const r = await api.searchMedia([dirOf(here)], rest.map((m) => m.name), 4);
    const got = await match(rest, r.found, taken);
    pairs.push(...got.pairs);
    differ = got.differ;
  }
  await relink(pairs, differ);
}

/**
 * Find in folders: look for every offline file by name anywhere inside one or more folders (and their
 * subfolders): files scattered over cards, drives and a NAS come back in one go.
 */
export async function findMediaInFolder(ids?: string[], at?: string | string[]) {
  await checkOffline();
  const all = getState().project.media.filter((m) => isOffline(m.id));
  if (!all.length) return toast('All media is online. Nothing to find.');
  const targets = ids?.length ? offlineOf(ids) : all;
  const dirs = at ? [at].flat() : await api.pickFolders(`Where to look for ${all.length === 1 ? `“${all[0].name}”` : `${all.length} offline files`}?`);
  if (!dirs.length) return;
  // the ones asked about first, then any other offline file that happens to be there too
  const order = [...targets, ...all.filter((m) => !targets.includes(m))];
  toast(`Searching ${dirs.length === 1 ? dirs[0].split(/[\\/]/).pop() || dirs[0] : `${dirs.length} folders`}…`);
  const r = await api.searchMedia(dirs, order.map((m) => m.name), 10);
  const { pairs, differ } = await match(order, r.found, new Set());
  if (!pairs.length)
    return toast(differ.length
      ? `Found files named like ${differ.slice(0, 2).join(', ')}${differ.length > 2 ? '…' : ''}, but they are different clips (length or size). Nothing relinked.`
      : `None of the offline files are in ${dirs.length === 1 ? dirs[0].split(/[\\/]/).pop() || 'that folder' : 'those folders'}${r.complete ? '' : ' (search stopped: too many files, pick a smaller folder)'}.`, 'error');
  await relink(pairs, differ);
}

/** Point offline media at new files (probed first: same kind, long enough), keeping folder, favourite, thumbnail and markers. */
async function relink(pairs: { m: MediaInfo; path: string }[], differ: string[] = []) {
  const fps = getState().project.settings.fps || 25;
  const fresh = (await api.probe(pairs.map((x) => x.path))) as (MediaInfo | { error: string; path: string })[];
  const ok: { old: MediaInfo; f: MediaInfo }[] = [];
  const bad: string[] = [];
  pairs.forEach((x, i) => {
    const f = fresh[i];
    if (!f || 'error' in f) return bad.push(`${x.m.name}: that file can't be read`);
    if (f.kind !== x.m.kind) return bad.push(`${x.m.name}: picked a ${f.kind === 'audio' ? 'sound' : f.kind} file, the clip needs ${x.m.kind === 'audio' ? 'sound' : `a ${x.m.kind}`}`);
    if (x.m.kind !== 'image' && f.duration + 1 / fps < neededLength(getState().project, x.m.id))
      return bad.push(`${x.m.name}: the new file is shorter than the part the timeline uses`);
    ok.push({ old: x.m, f });
  });
  if (ok.length) {
    const idMap = new Map<string, string>();
    update((p) => {
      const have = new Set(p.media.map((m) => m.id));
      const added = new Set<string>();
      p.media = p.media.flatMap((m) => {
        const r = ok.find((o) => o.old.id === m.id);
        if (!r) return [m];
        idMap.set(m.id, r.f.id);
        // the same file is in the project already (or two offline items found one file): keep one item
        if ((have.has(r.f.id) && r.f.id !== m.id) || added.has(r.f.id)) return [];
        added.add(r.f.id);
        return [{ ...r.f, folder: m.folder, fav: m.fav, poster: m.poster, posterPath: m.posterPath, markers: m.markers }];
      });
      remapMediaIds(p, idMap);
    });
    const s = getState();
    const re = (id: string) => idMap.get(id) ?? id;
    setState({
      source: s.source ? re(s.source) : s.source,
      binSel: [...new Set(s.binSel.map(re))],
      srcMarks: Object.fromEntries(Object.entries(s.srcMarks).map(([k, v]) => [re(k), v])),
    });
  }
  const left = await checkOffline();
  if (differ.length) bad.push(`${differ.join(', ')}: a file with that name was found, but it is a different clip`);
  const msg = `Relinked ${ok.length} file${ok.length === 1 ? '' : 's'}${left ? `. ${left} still offline${differ.length ? '' : ': right-click → Search folders… to search other places'}` : ''}${bad.length ? `. Skipped: ${bad.join('; ')}` : ''}`;
  toast(msg, bad.length || (left && !ok.length) ? 'error' : 'info');
}

/** Media ids of what is selected on the timeline (clips, layers, sounds, graphics). */
export function selMediaIds() {
  const s = getState();
  const p = s.project;
  return s.multi.flatMap((it) => {
    const list = it.kind === 'clip' ? p.clips : it.kind === 'vclip' ? p.vclips ?? [] : it.kind === 'audio' ? p.audio : it.kind === 'overlay' ? p.overlays : [];
    const x = (list as { id: string; mediaId?: string }[]).find((o) => o.id === it.id);
    return x?.mediaId ? [x.mediaId] : [];
  });
}

/** Offline media the open timeline uses (what an export of it would need). */
export function timelineOffline(p: Project = getState().project) {
  const ids = new Set<string>([
    ...p.clips.map((c) => c.mediaId),
    ...p.audio.map((a) => a.mediaId),
    ...(p.vclips ?? []).map((v) => v.mediaId),
    ...p.overlays.flatMap((o) => (o.type === 'image' ? [o.mediaId] : [])),
  ]);
  return p.media.filter((m) => ids.has(m.id) && isOffline(m.id));
}
