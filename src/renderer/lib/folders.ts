/** Folders in the media panel. Media lives in at most one folder; the top level shows what is not filed. */
import { getState, setState, toast, uid, update } from './store';

export function openFolder(id: string | null) {
  if (getState().binFolder === id) return;
  setState({ binFolder: id, binSel: [] });
}

/** New folder (opened in place for renaming by the caller). */
export function newFolder() {
  const id = uid();
  update((p) => {
    const list = (p.folders ??= []);
    const names = new Set(list.map((f) => f.name));
    let n = list.length + 1;
    while (names.has(`Folder ${n}`)) n++;
    list.push({ id, name: `Folder ${n}` });
  });
  return id;
}

export function renameFolder(id: string, name: string) {
  const n = name.trim();
  if (!n) return;
  update((p) => {
    const f = p.folders?.find((x) => x.id === id);
    if (f && f.name !== n) f.name = n;
  });
}

/** Remove a folder; its media goes back to the top level (nothing is deleted). */
export function deleteFolder(id: string) {
  const p0 = getState().project;
  const f = p0.folders?.find((x) => x.id === id);
  if (!f) return;
  const n = p0.media.filter((m) => m.folder === id).length;
  update((p) => {
    p.folders = p.folders!.filter((x) => x.id !== id);
    if (!p.folders.length) delete p.folders;
    p.media = p.media.map((m) => (m.folder === id ? { ...m, folder: undefined } : m));
  });
  if (getState().binFolder === id) setState({ binFolder: null, binSel: [] });
  if (n) toast(`“${f.name}” removed · its ${n} file${n > 1 ? 's' : ''} moved to the top level.`);
}

/** Move media into a folder (null = top level). */
export function moveToFolder(ids: string[], folder: string | null) {
  const set = new Set(ids);
  const p0 = getState().project;
  if (!p0.media.some((m) => set.has(m.id) && (m.folder ?? null) !== folder)) return;
  update((p) => {
    p.media = p.media.map((m) => (set.has(m.id) ? { ...m, folder: folder ?? undefined } : m));
  });
  setState({ binSel: getState().binSel.filter((x) => !set.has(x)) });
}
