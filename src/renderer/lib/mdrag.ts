import { useSyncExternalStore } from 'react';
import type { MediaInfo } from '../../shared/types';
import { moveToFolder } from './folders';
import { makeDragGhost } from './source';
import type { SrcRange } from './timeline';

/**
 * Media dragged from the source viewer or the bin is moved by the app itself, not by the system's drag & drop:
 * on macOS ⌘ during a system drag turns it into an operation Chromium refuses, so an insert bounced back.
 * Here ⌘ just switches insert / overwrite, live, and letting go always does the drop.
 */
export type MPt = { clientX: number; clientY: number; metaKey: boolean; ctrlKey: boolean; el: HTMLElement };
export type TrackZone = { over(track: string, pt: MPt): void; leave(): void; drop(track: string, pt: MPt): void };

let trackZone: TrackZone | null = null;
/** The timeline says where media lands (`[data-drop-track]` rows); null when it unmounts. */
export function setTrackZone(z: TrackZone | null) {
  trackZone = z;
}

// which bin folder is under the pointer ('<top>' = back to all media), for its highlight
let folderOver: string | null = null;
const subs = new Set<() => void>();
function setFolderOver(k: string | null) {
  if (k === folderOver) return;
  folderOver = k;
  subs.forEach((f) => f());
}
export function useFolderOver() {
  return useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => folderOver);
}

let endedAt = 0;
/** True right after a drag ended — the click that follows the release is not a click. */
export const justDragged = () => performance.now() - endedAt < 250;

/** Media being dragged right now (the timeline reads it for the ghost's length and the drop). */
export const dragMedia: { cur: { id: string; range: SrcRange | null } | null } = { cur: null };

/**
 * Call from pointerdown: once the pointer moves a few pixels it becomes a drag of `m` (just `range` of it if
 * marked). `ids` are what a bin folder takes (the whole bin selection); `onBegin` runs when the drag starts.
 */
export function armMediaDrag(e: React.PointerEvent, m: MediaInfo, range: SrcRange | null, ids: () => string[], onBegin?: () => void) {
  if (e.button !== 0) return;
  const x0 = e.clientX, y0 = e.clientY;
  let on = false;
  let ghost: HTMLElement | null = null;
  let gw = 0, gh = 0;
  let cur: { kind: 'track' | 'folder'; key: string; el: HTMLElement } | null = null;
  let x = x0, y = y0, meta = e.metaKey, ctrl = e.ctrlKey;
  const pt = (el: HTMLElement): MPt => ({ clientX: x, clientY: y, metaKey: meta, ctrlKey: ctrl, el });

  const hit = () => {
    if (ghost) {
      ghost.style.transform = `translate(${x - gw - 10}px, ${y - gh - 10}px)`;
    }
    const t = document.elementFromPoint(x, y);
    const tr = t?.closest<HTMLElement>('[data-drop-track]');
    const fo = tr ? null : t?.closest<HTMLElement>('[data-drop-folder]');
    const nxt = tr ? { kind: 'track' as const, key: tr.dataset.dropTrack!, el: tr } : fo ? { kind: 'folder' as const, key: fo.dataset.dropFolder!, el: fo } : null;
    if (cur?.kind === 'track' && nxt?.kind !== 'track') trackZone?.leave();
    cur = nxt;
    setFolderOver(cur?.kind === 'folder' ? cur.key : null);
    if (cur?.kind === 'track') trackZone?.over(cur.key, pt(cur.el));
    ghost?.classList.toggle('over-track', cur?.kind === 'track'); // the timeline draws it at its real size there
  };
  const begin = () => {
    on = true;
    onBegin?.();
    dragMedia.cur = { id: m.id, range };
    ghost = makeDragGhost(m, range);
    ghost.classList.add('live');
    document.body.appendChild(ghost);
    gw = ghost.offsetWidth;
    gh = ghost.offsetHeight;
    document.body.classList.add('mdragging');
  };
  const end = () => {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', cancel, true);
    window.removeEventListener('keydown', key, true);
    window.removeEventListener('keyup', key, true);
    window.removeEventListener('blur', cancel);
    if (!on) return;
    endedAt = performance.now();
    ghost?.remove();
    document.body.classList.remove('mdragging');
    setFolderOver(null);
    dragMedia.cur = null;
  };
  const move = (ev: PointerEvent) => {
    x = ev.clientX;
    y = ev.clientY;
    meta = ev.metaKey;
    ctrl = ev.ctrlKey;
    if (!on) {
      if (Math.hypot(x - x0, y - y0) < 5) return;
      begin();
    }
    hit();
  };
  const up = (ev: PointerEvent) => {
    if (on) {
      x = ev.clientX;
      y = ev.clientY;
      meta = ev.metaKey;
      ctrl = ev.ctrlKey;
      hit();
      const c = cur;
      if (c?.kind === 'track') trackZone?.drop(c.key, pt(c.el));
      else if (c?.kind === 'folder') moveToFolder(ids(), c.key === '<top>' ? null : c.key);
    }
    end();
  };
  const cancel = () => {
    if (cur?.kind === 'track') trackZone?.leave();
    end();
  };
  const key = (ev: KeyboardEvent) => {
    if (!on) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      cancel();
      return;
    }
    if (ev.key !== 'Meta' && ev.key !== 'Control') return;
    meta = ev.metaKey; // ⌘ pressed or let go mid-drag: insert ↔ overwrite right away
    ctrl = ev.ctrlKey;
    hit();
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', cancel, true);
  window.addEventListener('keydown', key, true);
  window.addEventListener('keyup', key, true);
  window.addEventListener('blur', cancel);
}
