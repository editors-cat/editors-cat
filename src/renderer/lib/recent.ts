/**
 * Recently opened / saved projects for the start screen (localStorage, newest first).
 * Each entry keeps enough to describe the project without opening it.
 */
import type { Project } from '../../shared/types';
import { totalDuration } from './timeline';

export interface RecentProject {
  path: string;
  /** last opened or saved (ms) */
  at: number;
  w: number;
  h: number;
  fps: number;
  /** timeline length in seconds */
  dur: number;
  clips: number;
}

const KEY = 'recentProjects';
const MAX = 12;

export function getRecent(): RecentProject[] {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(r) ? r.filter((x) => x && typeof x.path === 'string') : [];
  } catch {
    return [];
  }
}

const put = (list: RecentProject[]) => localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));

export function noteRecent(path: string, p: Project) {
  const s = p.settings;
  let dur = 0;
  try {
    dur = totalDuration(p);
  } catch { /* an odd project still goes on the list */ }
  const entry: RecentProject = { path, at: Date.now(), w: s.width, h: s.height, fps: s.fps, dur, clips: p.clips.length + (p.vclips?.length ?? 0) };
  put([entry, ...getRecent().filter((r) => r.path !== path)]);
}

export function forgetRecent(path: string) {
  put(getRecent().filter((r) => r.path !== path));
}

export const projectName = (path: string) => (path.split(/[\\/]/).pop() || path).replace(/\.mep$/i, '');

/** Folder of a project, with the home folder shortened to ~ */
export const projectFolder = (path: string) =>
  path.replace(/[\\/][^\\/]*$/, '').replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Z]:\\Users\\[^\\]+/i, '~');

export function ago(t: number, now = Date.now()) {
  const m = Math.round((now - t) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return 'yesterday';
  if (d < 14) return `${d} days ago`;
  return new Date(t).toLocaleDateString();
}
