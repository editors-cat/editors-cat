import { contextBridge, ipcRenderer, webUtils } from 'electron';

export interface ProjectEntry { path: string; mtime: number; w: number; h: number; fps: number; dur: number; clips: number }
export interface ProjectsInfo { dir: string; custom: boolean; exists: boolean; projects: ProjectEntry[] }
export type CacheKind = 'cache' | 'proxy';
export interface CacheUse { bytes: number; files: number; unused: number }
export interface CacheInfo extends CacheUse { dir: string; custom: boolean; offline: boolean; old: (CacheUse & { dir: string })[]; autosaveDir: string }

const api = {
  platform: process.platform,
  openMedia: (): Promise<string[]> => ipcRenderer.invoke('media:open'),
  probe: (paths: string[], lazy?: boolean) => ipcRenderer.invoke('media:probe', paths, lazy),
  makeProxy: (m: unknown) => ipcRenderer.invoke('media:make-proxy', m),
  openText: (exts: string[]): Promise<string | null> => ipcRenderer.invoke('text:open', exts),
  luts: (): Promise<{ name: string; path: string }[]> => ipcRenderer.invoke('luts:list'),
  importLuts: (): Promise<{ added: string[]; bad: string[]; list: { name: string; path: string }[] }> => ipcRenderer.invoke('luts:import'),
  readLut: (file: string): Promise<string | null> => ipcRenderer.invoke('luts:read', file),
  revealLuts: () => ipcRenderer.invoke('luts:reveal'),
  renameLut: (file: string, name: string): Promise<{ path?: string; error?: string; list?: { name: string; path: string }[] }> => ipcRenderer.invoke('luts:rename', file, name),
  deleteLut: (file: string): Promise<{ error?: string; list: { name: string; path: string }[] }> => ipcRenderer.invoke('luts:delete', file),
  saveProject: (json: string, current?: string): Promise<string | null> => ipcRenderer.invoke('project:save', json, current),
  openProject: (fromAutosave?: boolean): Promise<{ path: string; json: string } | null> => ipcRenderer.invoke('project:open', fromAutosave),
  readProject: (file: string): Promise<{ path: string; json: string } | null> => ipcRenderer.invoke('project:read', file),
  projects: (): Promise<ProjectsInfo> => ipcRenderer.invoke('projects:list'),
  chooseProjectsDir: (): Promise<ProjectsInfo> => ipcRenderer.invoke('projects:choose'),
  defaultProjectsDir: (): Promise<ProjectsInfo> => ipcRenderer.invoke('projects:default'),
  createProject: (name: string, json: string): Promise<string> => ipcRenderer.invoke('projects:create', name, json),
  revealProjects: () => ipcRenderer.invoke('projects:reveal'),
  exists: (paths: string[]): Promise<boolean[]> => ipcRenderer.invoke('fs:exists', paths),
  locateMedia: (name: string, dir?: string): Promise<string | null> => ipcRenderer.invoke('media:locate', name, dir),
  pickFolders: (title: string): Promise<string[]> => ipcRenderer.invoke('media:pick-folders', title),
  searchMedia: (roots: string[], names: string[], depth: number): Promise<{ found: Record<string, string[]>; complete: boolean }> => ipcRenderer.invoke('media:search', roots, names, depth),
  peekMedia: (paths: string[]): Promise<({ kind: string; duration: number; width: number; height: number } | null)[]> => ipcRenderer.invoke('media:peek', paths),
  writePoster: (id: string, frame: number, data: ArrayBuffer): Promise<string> => ipcRenderer.invoke('media:poster', id, frame, data),
  cacheInfo: (keep: string[], k: CacheKind = 'cache'): Promise<CacheInfo> => ipcRenderer.invoke('cache:info', keep, k),
  chooseCache: (keep: string[], k: CacheKind = 'cache'): Promise<CacheInfo> => ipcRenderer.invoke('cache:choose', keep, k),
  defaultCache: (keep: string[], k: CacheKind = 'cache'): Promise<CacheInfo> => ipcRenderer.invoke('cache:default', keep, k),
  clearCache: (keep: string[] | null, k: CacheKind = 'cache', only?: string[]): Promise<number> => ipcRenderer.invoke('cache:clear', keep, k, only),
  autosave: (base: string, json: string, keep: number): Promise<string> => ipcRenderer.invoke('autosave:write', base, json, keep),
  autosaveOver: (file: string, json: string): Promise<void> => ipcRenderer.invoke('autosave:overwrite', file, json),
  caps: () => ipcRenderer.invoke('export:caps'),
  chooseOutput: (name: string, ext: string, current?: string): Promise<string | null> => ipcRenderer.invoke('export:chooseOutput', name, ext, current),
  suggestOutput: (name: string, dir?: string): Promise<string> => ipcRenderer.invoke('export:suggest', name, dir),
  prepareExport: (): Promise<string> => ipcRenderer.invoke('export:prepare'),
  writeFile: (dir: string, name: string, data: ArrayBuffer) => ipcRenderer.invoke('export:writeFile', dir, name, data),
  startExport: (job: unknown) => ipcRenderer.invoke('export:start', job),
  cancelExport: (jobId: string) => ipcRenderer.invoke('export:cancel', jobId),
  reveal: (p: string) => ipcRenderer.invoke('shell:reveal', p),
  openPath: (p: string) => ipcRenderer.invoke('shell:open', p),
  openExternal: (url: string) => ipcRenderer.invoke('shell:external', url),
  version: () => ipcRenderer.invoke('app:version') as Promise<string>,
  checkUpdate: () => ipcRenderer.invoke('app:check-update') as Promise<{ current: string; latest?: string; url?: string; state: 'update' | 'current' | 'none' | 'error' }>,
  reportPdf: (html: string, name: string) => ipcRenderer.invoke('report:pdf', html, name) as Promise<string | null>,
  closeWindow: (ok: boolean) => ipcRenderer.invoke('app:close', ok),
  track: (req: unknown) => ipcRenderer.invoke('track:run', req),
  cancelTrack: (id: string) => ipcRenderer.invoke('track:cancel', id),
  pathForFile: (f: File) => webUtils.getPathForFile(f),
  on: (channel: string, cb: (payload: any) => void) => {
    const h = (_e: unknown, p: any) => cb(p);
    ipcRenderer.on(channel, h);
    return () => void ipcRenderer.removeListener(channel, h);
  },
};

contextBridge.exposeInMainWorld('api', api);
export type Api = typeof api;
