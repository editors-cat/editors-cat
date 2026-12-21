import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

/**
 * Where the media cache and autosaves live.
 * A custom cache folder gets its own subfolder, so clearing never touches the user's other files.
 * Earlier cache folders stay readable (no re-render after a move) until they are cleared.
 */
interface Prefs { cacheRoot?: string; oldDirs?: string[]; proxyRoot?: string; proxyOldDirs?: string[]; projectsDir?: string }
const prefsFile = () => path.join(app.getPath('userData'), 'storage.json');
let prefs: Prefs | null = null;
function load(): Prefs {
  if (prefs) return prefs;
  try { prefs = JSON.parse(readFileSync(prefsFile(), 'utf8')); } catch { prefs = {}; }
  return prefs!;
}
function store(p: Prefs) {
  prefs = p;
  writeFileSync(prefsFile(), JSON.stringify(p, null, 1));
}

/**
 * Two stores, each with its own folder setting:
 *  - cache: scrub copies, filmstrips, waveforms (small, rebuilt in seconds)
 *  - proxy: preview copies of formats the player cannot play (big, slow to make: worth a big drive)
 * Proxies made before the split still sit in the cache folders and are found there.
 */
export type Store = 'cache' | 'proxy';
const KIND: Record<Store, { root: 'cacheRoot' | 'proxyRoot'; old: 'oldDirs' | 'proxyOldDirs'; sub: string; def: string; files: RegExp }> = {
  cache: { root: 'cacheRoot', old: 'oldDirs', sub: "Editor's Cat Media Cache", def: 'media-cache', files: /^(scrub|strip|strip_exact|wave|wave_st)$/ },
  proxy: { root: 'proxyRoot', old: 'proxyOldDirs', sub: "Editor's Cat Proxies", def: 'proxies', files: /^proxy$/ },
};
const storeOf = (type: string): Store => (KIND.proxy.files.test(type) ? 'proxy' : 'cache');
const defaultDir = (k: Store) => path.join(app.getPath('userData'), KIND[k].def);
const made: Record<Store, string> = { cache: '', proxy: '' };
export function storeDir(k: Store) {
  const root = load()[KIND[k].root];
  const d = root && existsSync(root) ? path.join(root, KIND[k].sub) : defaultDir(k); // unplugged drive → fall back
  if (made[k] !== d) { mkdirSync(d, { recursive: true }); made[k] = d; }
  return d;
}
export const cacheDir = () => storeDir('cache');
/** earlier folders of a store; proxies also look in the cache folders (where they lived before the split) */
function olderDirs(k: Store) {
  const p = load();
  const dirs = [...(p[KIND[k].old] ?? [])];
  if (k === 'proxy') dirs.push(storeDir('cache'), ...(p.oldDirs ?? []));
  return [...new Set(dirs)].filter((d) => d !== storeDir(k));
}

const OURS = /^([0-9a-f]{16})_(proxy|scrub|strip|strip_exact|wave|wave_st)(\.part)?\.(mp4|m4a|jpg|png)$/;

/** Existing file from the current or an earlier folder of its store, else where a new one goes. */
export function cached(name: string) {
  const k = storeOf(OURS.exec(name)?.[2] ?? '');
  const cur = path.join(storeDir(k), name);
  if (existsSync(cur)) return cur;
  for (const d of olderDirs(k)) {
    const p = path.join(d, name);
    if (existsSync(p)) return p;
  }
  return cur;
}

function scan(dir: string, k: Store, keep?: Set<string>) {
  let bytes = 0, files = 0, unused = 0;
  if (!existsSync(dir)) return { bytes, files, unused };
  for (const f of readdirSync(dir)) {
    const m = OURS.exec(f);
    if (!m || storeOf(m[2]) !== k) continue;
    try {
      const s = statSync(path.join(dir, f)).size;
      bytes += s;
      files++;
      if (keep && !keep.has(m[1])) unused += s;
    } catch { /* gone meanwhile */ }
  }
  return { bytes, files, unused };
}

export function cacheInfo(keepIds: string[], k: Store = 'cache') {
  const keep = new Set(keepIds);
  const dir = storeDir(k);
  const root = load()[KIND[k].root];
  const old = olderDirs(k).filter((d) => existsSync(d)).map((d) => ({ dir: d, ...scan(d, k, keep) })).filter((o) => o.files > 0);
  return { dir, custom: !!root, offline: !!root && !existsSync(root), ...scan(dir, k, keep), old, autosaveDir: autosaveDir() };
}

export function setCacheRoot(root: string | null, k: Store = 'cache') {
  const before = storeDir(k);
  const p = load();
  const after = root ? path.join(root, KIND[k].sub) : defaultDir(k);
  if (after === before) return;
  const old = new Set([before, ...(p[KIND[k].old] ?? [])]);
  old.delete(after);
  store(adopt({ ...p, [KIND[k].root]: root ?? undefined, [KIND[k].old]: [...old].filter((d) => scan(d, k).files > 0) }, [before]));
}

/** A cache folder that is dropped from the list may still hold proxies from before the split: keep finding them. */
function adopt(p: Prefs, dirs: string[]): Prefs {
  const extra = dirs.filter((d) => existsSync(d) && scan(d, 'proxy').files > 0 && !(p.proxyOldDirs ?? []).includes(d));
  return extra.length ? { ...p, proxyOldDirs: [...(p.proxyOldDirs ?? []), ...extra] } : p;
}

/** Delete a store's files: those not used by the open project (keepIds), or all of them, or (only) just these media ids. Partial renders are always left alone. */
export function clearCache(keepIds: string[] | null, k: Store = 'cache', only?: string[]) {
  const keep = new Set(keepIds ?? []);
  const pick = only ? new Set(only) : null;
  let freed = 0;
  for (const d of [storeDir(k), ...olderDirs(k)]) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) {
      const m = OURS.exec(f);
      if (!m || m[3] || storeOf(m[2]) !== k || keep.has(m[1]) || (pick && !pick.has(m[1]))) continue;
      const fp = path.join(d, f);
      try { freed += statSync(fp).size; unlinkSync(fp); } catch { /* in use or gone */ }
    }
  }
  const p = load();
  const before = p[KIND[k].old] ?? [];
  store(adopt({ ...p, [KIND[k].old]: before.filter((d) => scan(d, k).files > 0) }, k === 'cache' ? before : []));
  return freed;
}

// ---------- autosave ----------
export const autosaveDir = () => path.join(app.getPath('userData'), 'Auto-Save');
const safe = (s: string) => s.replace(/[^\w\- .]+/g, '_').slice(0, 60) || 'Untitled';

/** Write a timestamped copy and keep only the newest `keep` copies of this project. */
export function writeAutosave(base: string, json: string, keep: number) {
  const dir = autosaveDir();
  mkdirSync(dir, { recursive: true });
  const b = safe(base);
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`;
  const file = path.join(dir, `${b} — ${stamp}.mep`);
  writeFileSync(`${file}.tmp`, json);
  renameSync(`${file}.tmp`, file);
  const mine = readdirSync(dir).filter((f) => f.startsWith(`${b} — `) && f.endsWith('.mep')).sort();
  for (const f of mine.slice(0, Math.max(0, mine.length - keep))) {
    try { unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
  }
  return file;
}

// ---------- projects folder: one place for all projects (the start screen lists it) ----------
export const defaultProjectsDir = () => path.join(app.getPath('documents'), "Editor's Cat Projects");
export const projectsDir = () => process.env.MINI_PROJECTS_DIR || load().projectsDir || defaultProjectsDir(); // env: tests
export function setProjectsDir(dir: string | null) {
  const p = { ...load() };
  if (dir) p.projectsDir = dir;
  else delete p.projectsDir;
  store(p);
}

export interface ProjectEntry { path: string; mtime: number; w: number; h: number; fps: number; dur: number; clips: number }

/** Rough timeline length from a project file (main track back to back, everything else by its end). */
function estimate(p: any) {
  const tl = (p.timelines?.find((t: any) => t.id === p.activeTimeline) ?? p) as any;
  const main = (tl.clips ?? []).reduce((s: number, c: any) => s + Math.max(0, (c.out ?? 0) - (c.in ?? 0)), 0);
  const ends = [...(tl.vclips ?? []), ...(tl.overlays ?? []), ...(tl.audio ?? [])].map((x: any) => (x.start ?? 0) + (x.duration ?? 0));
  return Math.max(main, ...ends, 0);
}

/** Projects (.mep) in the projects folder and one level of subfolders, newest first. */
export function listProjects() {
  const dir = projectsDir();
  const out: ProjectEntry[] = [];
  const look = (d: string, depth: number) => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (n.startsWith('.')) continue;
      const f = path.join(d, n);
      let st;
      try { st = statSync(f); } catch { continue; }
      if (st.isDirectory()) {
        if (depth < 1) look(f, depth + 1);
      } else if (n.toLowerCase().endsWith('.mep')) {
        try {
          const p = JSON.parse(readFileSync(f, 'utf8'));
          const s = p.settings ?? {};
          out.push({ path: f, mtime: st.mtimeMs, w: s.width ?? 1920, h: s.height ?? 1080, fps: s.fps ?? 30, dur: estimate(p), clips: (p.clips?.length ?? 0) + (p.vclips?.length ?? 0) });
        } catch { /* not a readable project: leave it out */ }
      }
    }
  };
  look(dir, 0);
  return { dir, custom: !!load().projectsDir, exists: existsSync(dir), projects: out.sort((a, b) => b.mtime - a.mtime) };
}

/** A free file name in the projects folder: "Name.mep", "Name 2.mep", … (the folder is created when needed). */
export function newProjectFile(name: string) {
  const dir = projectsDir();
  mkdirSync(dir, { recursive: true });
  const base = name.replace(/[\\/:*?"<>|]+/g, '_').replace(/\.mep$/i, '').trim().slice(0, 80) || 'Untitled';
  for (let i = 1; ; i++) {
    const f = path.join(dir, `${base}${i > 1 ? ` ${i}` : ''}.mep`);
    if (!existsSync(f)) return f;
  }
}

/** Atomic overwrite of the project file (a crash mid-write never leaves half a project). */
export function writeAtomic(file: string, data: string) {
  writeFileSync(`${file}.tmp`, data);
  renameSync(`${file}.tmp`, file);
}

// ---------- custom thumbnails (kept apart from the cache: clearing the cache never loses them) ----------
export function writePoster(id: string, frame: number, data: ArrayBuffer) {
  if (!/^[0-9a-z]+$/i.test(id)) throw new Error('bad id');
  const dir = path.join(app.getPath('userData'), 'Posters');
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (f.startsWith(`${id}_`)) try { unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
  const file = path.join(dir, `${id}_${Math.max(0, Math.round(frame))}.jpg`);
  writeFileSync(file, Buffer.from(data));
  return file;
}
