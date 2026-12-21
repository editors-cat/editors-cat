import { api, getState, setState } from './store';
import { getStats, statsForSave } from './tracker';
import type { Project } from '../../shared/types';

/**
 * Autosave: every N minutes, only when something changed since the last one.
 * 'copy' keeps timestamped copies in the Auto-Save folder (the project file is untouched);
 * 'file' writes into the project file itself (untitled projects still get a copy).
 * One JSON.stringify and one IPC write per interval: nothing runs between ticks.
 */
export type AutosaveMode = 'copy' | 'file';
export interface AutosavePrefs { min: number; mode: AutosaveMode; keep: number }
export const AUTOSAVE_STEPS = [0, 1, 2, 5, 10, 15, 30];

export function autosavePrefs(): AutosavePrefs {
  const min = Number(localStorage.getItem('autosaveMin') ?? 5);
  return {
    min: AUTOSAVE_STEPS.includes(min) ? min : 5,
    mode: localStorage.getItem('autosaveMode') === 'file' ? 'file' : 'copy',
    keep: Number(localStorage.getItem('autosaveKeep')) || 10,
  };
}

let timer: ReturnType<typeof setInterval> | undefined;
let lastProject: Project | null = null;
let last: { at: number; file: string } | null = null;
const listeners = new Set<() => void>();

export const lastAutosave = () => last;
export function subscribeAutosave(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function setAutosavePrefs(p: Partial<AutosavePrefs>) {
  const n = { ...autosavePrefs(), ...p };
  localStorage.setItem('autosaveMin', String(n.min));
  localStorage.setItem('autosaveMode', n.mode);
  localStorage.setItem('autosaveKeep', String(n.keep));
  startAutosave();
}

export function startAutosave() {
  clearInterval(timer);
  const { min } = autosavePrefs();
  if (min > 0) timer = setInterval(() => void runAutosave(), min * 60_000);
}

export async function runAutosave(force = false) {
  const st = getState();
  const p = st.project;
  if (!force && (!st.dirty || p === lastProject)) return; // nothing new
  if (!p.media.length) return; // empty project: nothing worth keeping
  const { mode, keep } = autosavePrefs();
  const stats = getStats();
  try {
    let file: string;
    if (mode === 'file' && st.projectPath) {
      file = st.projectPath;
      await api.autosaveOver(file, JSON.stringify({ ...p, tracker: stats }, null, 1));
      statsForSave(file);
      // only clear "unsaved" if nothing changed while writing
      if (getState().project === p) setState({ dirty: false });
    } else {
      const base = st.projectPath?.split(/[\\/]/).pop()?.replace(/\.mep$/i, '') || 'Untitled';
      file = await api.autosave(base, JSON.stringify({ ...p, tracker: stats, autosave: { of: st.projectPath ?? null } }), keep);
    }
    lastProject = p;
    last = { at: Date.now(), file };
    listeners.forEach((f) => f());
  } catch (e) {
    console.warn('autosave failed', e);
  }
}
