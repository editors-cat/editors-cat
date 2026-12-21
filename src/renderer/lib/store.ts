import { useSyncExternalStore, useRef } from 'react';
import type { MediaInfo, Project } from '../../shared/types';
import type { Api } from '../../preload/preload';
import { partnersOf, quantize, syncLinks } from './timeline';

declare global {
  interface Window {
    api: Api;
  }
}
export const api = window.api;

export type SelItem = { kind: 'clip' | 'vclip' | 'overlay' | 'audio'; id: string };
export type Selection = SelItem | null;
import type { CutPair } from './timeline';
export type { CutPair };
export type Tool = 'select' | 'rect' | 'ellipse' | 'lasso';
/** Timeline tool: select/move, or cut (click a clip to split it there). */
export type TlTool = 'select' | 'cut';
export type DialogButton = { label: string; value: string; kind?: 'primary' | 'danger' };
export type Dialog = { title: string; text: string; buttons: DialogButton[]; cat?: string; resolve: (v: string) => void };

export interface State {
  project: Project;
  /** primary item (shown in the Inspector when it is the only one) */
  selection: Selection;
  /** everything selected on the timeline (includes `selection`); >1 = bulk edit */
  multi: SelItem[];
  /** selected media in the bin */
  binSel: string[];
  /** which panel the last click went to (Delete acts there) */
  focus: 'bin' | 'timeline';
  tlTool: TlTool;
  dialog: Dialog | null;
  projectPath?: string;
  dirty: boolean;
  proxyProgress: Record<string, number>;
  tool: Tool;
  zoom: number; // px per second
  toast?: { text: string; kind: 'info' | 'error'; id: number };
  exportOpen: boolean;
  tracking: { itemId: string; reqId: string; progress: number } | null;
  snap: boolean;
  /** clicking a clip also selects its linked sound (and vice versa) */
  linkedSel: boolean;
  /** sync trim (Avid's sync lock): a ripple trim moves everything right of it on every track */
  syncTrim: boolean;
  /** media file open in the monitor (source viewer) instead of the timeline */
  source: string | null;
  /** In/Out chosen in the source viewer, per media file (seconds in the file) */
  srcMarks: Record<string, { in?: number; out?: number }>;
  /** source viewer shuttle speed (0 = stopped or normal play via Space) */
  srcRate: number;
  /** part of the source file used by the timeline clip it was opened from */
  srcUsed: { in: number; out: number } | null;
  /** while trimming: timeline time the monitor shows instead of the playhead */
  peek: { t: number; edge: 'in' | 'out'; src: number } | null;
  /** Editor's Cat Fake Cut "working" show */
  fakeCut: { line: string; p: number } | null;
  settingsOpen: boolean;
  /** the start screen (recent projects / new project format) */
  startOpen: boolean;
  /** folder open in the media panel (null = top level) */
  binFolder: string | null;
  /** a selected cross dissolve (a thing of its own on the cut, like in Resolve); selecting anything else clears it */
  xfSel?: CutPair | null;
  /** more dissolves picked with ⌘ (edited together with xfSel) */
  xfMore?: CutPair[];
  /** media whose original file is not on disk right now (moved, renamed, drive unplugged): id → true */
  offline: Record<string, true>;
}

export const emptyProject = (): Project => ({
  version: 1,
  settings: { width: 1920, height: 1080, fps: 30, bg: '#000000' },
  media: [],
  clips: [],
  vclips: [],
  overlays: [],
  audio: [],
});

let state: State = {
  project: emptyProject(),
  selection: null,
  multi: [],
  binSel: [],
  focus: 'timeline',
  tlTool: 'select',
  dialog: null,
  dirty: false,
  proxyProgress: {},
  tool: 'select',
  zoom: 60,
  exportOpen: false,
  tracking: null,
  snap: false, // snapping while ⌘ is held; the magnet makes it permanent
  linkedSel: true,
  syncTrim: false,
  source: null,
  srcMarks: {},
  srcRate: 0,
  srcUsed: null,
  peek: null,
  fakeCut: null,
  settingsOpen: false,
  startOpen: localStorage.getItem('startScreen') !== 'off',
  binFolder: null,
  offline: {},
};

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function getState() {
  return state;
}

/** Timeline zoom keeps the playhead where it is on screen; set `skip` before a zoom that scrolls by itself (Fit). */
export const zoomAnchor = { skip: false };

export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  // setting the primary selection alone means "select just this"
  if ('selection' in p && !('multi' in p)) p.multi = p.selection ? withPartners(p.selection, p.linkedSel ?? state.linkedSel) : [];
  if ('multi' in p && !('selection' in p)) p.selection = p.multi!.length ? p.multi![p.multi!.length - 1] : null;
  if (!('xfSel' in p) && ('selection' in p || 'multi' in p)) p.xfSel = null;
  if ('xfSel' in p && !('xfMore' in p)) p.xfMore = [];
  state = { ...state, ...p };
  emit();
}

/** An item plus its linked clip/sound when linked selection is on (the item itself last = primary). */
export function withPartners(it: SelItem, linked = state.linkedSel): SelItem[] {
  if (!linked || (it.kind !== 'clip' && it.kind !== 'vclip' && it.kind !== 'audio')) return [it];
  return [...partnersOf(state.project, it.id), it];
}

/** Number of separate things selected: a clip and its own sound count as one. */
export function selCount(s: State = state) {
  const ids = new Set(s.multi.map((m) => m.id));
  return s.multi.filter((m) => {
    if (m.kind !== 'audio') return true;
    const a = s.project.audio.find((x) => x.id === m.id);
    return !(a?.link && ids.has(a.link));
  }).length;
}

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useStore<T>(sel: (s: State) => T): T {
  const selRef = useRef(sel);
  selRef.current = sel;
  return useSyncExternalStore(subscribe, () => selRef.current(state));
}

// ---------- history ----------
/** called once per undoable edit (the tracker counts them) */
export const editHooks = new Set<() => void>();
const undoStack: Project[] = [];
const redoStack: Project[] = [];
let txBase: Project | null = null;

function clone<T>(v: T): T {
  return structuredClone(v);
}

/** Mutate a copy of the project. History is recorded unless inside a transaction (drag). */
export function update(fn: (p: Project) => void, opts: { history?: boolean } = {}) {
  const next = clone(state.project);
  fn(next);
  quantize(next); // everything stays on whole frames of the project fps
  syncLinks(next, state.project);
  quantize(next);
  if (pendingMedia.size)
    next.media = next.media.map((m) => {
      const pm = pendingMedia.get(m.id);
      if (!pm) return m;
      pendingMedia.delete(m.id);
      return { ...m, ...pm };
    });
  if (opts.history !== false && !txBase) {
    editHooks.forEach((h) => h());
    undoStack.push(state.project);
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
  }
  state = { ...state, project: next, dirty: true };
  emit();
}

export function beginTx() {
  if (!txBase) txBase = state.project;
}

export function endTx() {
  if (txBase && txBase !== state.project) {
    editHooks.forEach((h) => h());
    undoStack.push(txBase);
    redoStack.length = 0;
  }
  txBase = null;
}

/** Drop a running transaction: the project goes back to how it was when it began, nothing is recorded (Esc mid-drag). */
export function cancelTx() {
  if (!txBase) return;
  const base = txBase;
  txBase = null;
  if (base === state.project) return;
  state = { ...state, project: base, ...validSel(base, state.multi) };
  emit();
}

export function undo() {
  const prev = undoStack.pop();
  if (!prev) return;
  redoStack.push(state.project);
  state = { ...state, project: prev, dirty: true, ...validSel(prev, state.multi) };
  emit();
}

export function redo() {
  const next = redoStack.pop();
  if (!next) return;
  undoStack.push(state.project);
  state = { ...state, project: next, dirty: true, ...validSel(next, state.multi) };
  emit();
}

export function resetHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
}

export function itemExists(p: Project, s: SelItem) {
  const list: { id: string }[] = s.kind === 'clip' ? p.clips : s.kind === 'vclip' ? p.vclips : s.kind === 'overlay' ? p.overlays : p.audio;
  return list.some((x) => x.id === s.id);
}

function validSel(p: Project, multi: SelItem[]): { multi: SelItem[]; selection: Selection } {
  const m = multi.filter((s) => itemExists(p, s));
  const prim = state.selection && m.some((s) => s.id === state.selection!.id) ? state.selection : m[m.length - 1] ?? null;
  return { multi: m, selection: prim };
}

/** Modal question; resolves with the clicked button's value ('' when dismissed). */
export function ask(title: string, text: string, buttons: DialogButton[], cat?: string): Promise<string> {
  return new Promise((resolve) => {
    setState({
      dialog: {
        title, text, buttons, cat,
        resolve: (v) => {
          setState({ dialog: null });
          resolve(v);
        },
      },
    });
  });
}

/** Media metadata updates (thumbs, proxies) are not undoable edits. */
const pendingMedia = new Map<string, Partial<MediaInfo>>();
export function patchMedia(id: string, patch: Partial<MediaInfo>) {
  const p = state.project;
  if (!p.media.some((m) => m.id === id)) {
    // media not registered yet (import still in flight) — apply when it arrives
    pendingMedia.set(id, { ...pendingMedia.get(id), ...patch });
    return;
  }
  state = { ...state, project: { ...p, media: p.media.map((m) => (m.id === id ? { ...m, ...patch } : m)) } };
  const fix = (list: Project[]) => list.forEach((pp, i) => {
    if (pp.media.some((m) => m.id === id)) list[i] = { ...pp, media: pp.media.map((m) => (m.id === id ? { ...m, ...patch } : m)) };
  });
  fix(undoStack);
  fix(redoStack);
  emit();
}

let toastId = 0;
export function toast(text: string, kind: 'info' | 'error' = 'info') {
  const id = ++toastId;
  setState({ toast: { text, kind, id } });
  setTimeout(() => getState().toast?.id === id && setState({ toast: undefined }), kind === 'error' ? 6000 : 2500);
}

export const uid = () => Math.random().toString(36).slice(2, 10);

export function mediaUrl(p: string) {
  return `app://local/media?p=${encodeURIComponent(p)}`;
}

// ---------- playhead (high-frequency, separate store) ----------
/** rate: shuttle speed while playing (1 = normal, 2/3/5/8 = faster, negative = backwards, 0.25 = slow) */
type PH = { time: number; playing: boolean; rate: number };
let ph: PH = { time: 0, playing: false, rate: 1 };
const phListeners = new Set<() => void>();
export const playhead = {
  get: () => ph,
  set(p: Partial<PH>) {
    ph = { ...ph, ...p };
    phListeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    phListeners.add(l);
    return () => phListeners.delete(l);
  },
};
export function usePlayhead<T>(sel: (p: PH) => T): T {
  const selRef = useRef(sel);
  selRef.current = sel;
  return useSyncExternalStore(playhead.subscribe, () => selRef.current(ph));
}
