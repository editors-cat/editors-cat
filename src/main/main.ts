import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } from 'electron';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ExportJob, MediaInfo, TrackRequest } from '../shared/types';
import { GITHUB_REPO } from '../shared/links';
import { buildProxy, buildScrub, keyframeInterval, scrubOk, scrubPath, encoderCaps, makeThumbs, stripCount, makeWaveform, needsProxy, probe, proxyPath } from './ffmpeg';
import { cancelExport, runExport } from './export';
import { cancelTrack, runTrack } from './tracker';
import { autosaveDir, cacheInfo, clearCache, listProjects, newProjectFile, projectsDir, setCacheRoot, setProjectsDir, type Store, writeAtomic, writeAutosave, writePoster } from './storage';

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

let win: BrowserWindow | null = null;

const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.map': 'application/json',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/webm',
  '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac', '.opus': 'audio/ogg',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
};

/** Serve a local file with HTTP range support (needed for smooth <video> seeking). */
function serveFile(file: string, req: Request): Response {
  if (!existsSync(file)) return new Response('Not found', { status: 404 });
  const size = statSync(file).size;
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.get('range');
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m?.[1] ? parseInt(m[1], 10) : 0;
    let end = m?.[2] ? parseInt(m[2], 10) : size - 1;
    if (!m?.[1] && m?.[2]) {
      start = size - parseInt(m[2], 10);
      end = size - 1;
    }
    end = Math.min(end, size - 1);
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    const stream = Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream;
    return new Response(stream, {
      status: 206,
      headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' },
    });
  }
  const stream = Readable.toWeb(createReadStream(file)) as unknown as ReadableStream;
  return new Response(stream, { headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
}

let allowClose = false;
let quitting = false;
app.on('before-quit', () => (quitting = true));

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#111214',
    title: "Editor's Cat",
    icon: app.isPackaged ? undefined : path.join(__dirname, '../build/icon.png'),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    show: false, // appears once the splash has painted (no empty dark window first)
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.loadURL('app://local/index.html');
  const w = win;
  w.once('ready-to-show', () => w.show());
  setTimeout(() => !w.isDestroyed() && !w.isVisible() && w.show(), 3000);
  // closing with unsaved work: the window asks first (the renderer replies with app:close)
  allowClose = false;
  win.on('close', (e) => {
    if (allowClose || win!.webContents.isCrashed()) return;
    e.preventDefault();
    send('app:close-request', null);
  });
  if (process.env.MINI_IMPORT) {
    const paths = process.env.MINI_IMPORT.split('|');
    win.webContents.once('did-finish-load', () => setTimeout(() => send('dev:import', paths), 300));
  }
  if (process.env.MINI_DEVTOOLS) win.webContents.openDevTools({ mode: 'detach' });
}

function send(channel: string, payload: unknown) {
  win?.webContents.send(channel, payload);
}

const proxyBusy = new Set<string>();

async function postProcessMedia(m: MediaInfo, proxyOnly = false) {
  const thumbCount = stripCount(m);
  if (!proxyOnly) {
  const [thumbs, waveform] = await Promise.all([
    makeThumbs(m, (exact) => send('media:update', { id: m.id, thumbs: exact, thumbCount })).catch(() => undefined),
    makeWaveform(m).catch(() => undefined),
  ]);
  send('media:update', { id: m.id, thumbs, thumbCount: thumbs ? thumbCount : 0, waveform });
  }
  if (m.proxyState === 'building') {
    try {
      const p = await buildProxy(m, (progress) => send('media:proxy', { id: m.id, progress }));
      send('media:update', { id: m.id, previewPath: p, proxyState: 'ready' });
    } catch (e) {
      send('media:update', { id: m.id, proxyState: 'failed' });
      console.error('proxy failed', e);
    }
  }
  if (!proxyOnly && m.kind === 'video') {
    const had = m.scrubPath;
    scrubQueue = scrubQueue.then(async () => {
      if (had) {
        // there's a copy already: make sure it decodes (a broken one is thrown away and built again)
        if (await scrubOk(had, m.duration)) return;
        send('media:update', { id: m.id, scrubPath: null }); // null: drop it (undefined wouldn't survive IPC)
      } else if (m.previewPath === m.path && (await keyframeInterval(m)) <= 0.2) return; // dense keyframes seek instantly anyway
      const p = await buildScrub(m).catch(() => undefined);
      if (p) send('media:update', { id: m.id, scrubPath: p });
    });
  }
}
let scrubQueue: Promise<void> = Promise.resolve();

function setupIpc() {
  ipcMain.handle('media:open', async () => {
    const r = await dialog.showOpenDialog(win!, {
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Media', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'mts', 'm2ts', 'mxf', 'mpg', 'mpeg', 'wmv', 'flv', '3gp', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'aif', 'aiff', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'tif', 'tiff'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    return r.canceled ? [] : r.filePaths;
  });

  /** lazy: a missing proxy is not made now (project open): the renderer asks for it once the clip is used */
  ipcMain.handle('media:probe', async (_e, paths: string[], lazy?: boolean) => {
    const out: (MediaInfo | { error: string; path: string })[] = [];
    for (const p of paths) {
      try {
        const m = await probe(p);
        if (needsProxy(m)) {
          const pp = proxyPath(m);
          if (existsSync(pp)) {
            m.previewPath = pp;
            m.proxyState = 'ready';
          } else m.proxyState = lazy ? 'later' : 'building';
        } else m.previewPath = m.path;
        if (m.kind === 'video' && existsSync(scrubPath(m))) m.scrubPath = scrubPath(m);
        out.push(m);
      } catch (e: any) {
        out.push({ error: e.message || String(e), path: p });
      }
    }
    // start thumbnails/waveforms/proxies only after the renderer has received the media list
    setTimeout(() => out.forEach((m) => 'id' in m && postProcessMedia(m)), 50);
    return out;
  });

  ipcMain.handle('text:open', async (_e, exts: string[]) => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Subtitles', extensions: exts }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return readFileSync(r.filePaths[0], 'utf8');
  });

  // ---- LUT library: imported .cube files are copied here, so projects keep working if the original moves ----
  const lutDir = () => path.join(app.getPath('userData'), 'LUTs');
  const listLuts = () => {
    const d = lutDir();
    if (!existsSync(d)) return [];
    return readdirSync(d).filter((n) => /\.cube$/i.test(n)).sort((a, b) => a.localeCompare(b)).map((n) => ({ name: n.replace(/\.cube$/i, ''), path: path.join(d, n) }));
  };
  ipcMain.handle('luts:list', () => listLuts());
  ipcMain.handle('luts:import', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Import LUTs', properties: ['openFile', 'multiSelections'], filters: [{ name: '3D LUT', extensions: ['cube'] }] });
    const added: string[] = [];
    const bad: string[] = [];
    if (!r.canceled) {
      mkdirSync(lutDir(), { recursive: true });
      for (const f of r.filePaths) {
        const name = path.basename(f);
        try {
          const head = readFileSync(f, 'utf8').slice(0, 20000);
          if (!/^\s*LUT_3D_SIZE\s+\d+/m.test(head)) { bad.push(name); continue; }
          let dest = path.join(lutDir(), name);
          for (let k = 2; existsSync(dest) && path.resolve(dest) !== path.resolve(f); k++) dest = path.join(lutDir(), name.replace(/(\.cube)$/i, ` ${k}$1`));
          if (path.resolve(dest) !== path.resolve(f)) copyFileSync(f, dest);
          added.push(dest);
        } catch {
          bad.push(name);
        }
      }
    }
    return { added, bad, list: listLuts() };
  });
  // renamed LUTs: old path → new path, so projects that still point at the old name keep their look
  const aliasFile = () => path.join(lutDir(), '.renamed.json');
  const aliases = (): Record<string, string> => {
    try { return JSON.parse(readFileSync(aliasFile(), 'utf8')); } catch { return {}; }
  };
  const resolveLut = (file: string) => {
    const a = aliases();
    for (let k = 0; k < 20 && !existsSync(file) && a[file]; k++) file = a[file];
    return file;
  };
  const inLutDir = (file: string) => typeof file === 'string' && path.dirname(path.resolve(file)) === path.resolve(lutDir()) && /\.cube$/i.test(file);
  ipcMain.handle('luts:read', (_e, file: string) => {
    try { return readFileSync(resolveLut(file), 'utf8'); } catch { return null; }
  });
  ipcMain.handle('luts:rename', (_e, file: string, name: string) => {
    const clean = String(name ?? '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\.cube$/i, '').trim();
    if (!inLutDir(file) || !existsSync(file)) return { error: 'LUT not found' };
    if (!clean) return { error: 'Give it a name' };
    const dest = path.join(lutDir(), `${clean}.cube`);
    if (path.resolve(dest) === path.resolve(file)) return { path: file, list: listLuts() };
    if (existsSync(dest) && dest.toLowerCase() !== file.toLowerCase()) return { error: `“${clean}” already exists` };
    renameSync(file, dest);
    const a = aliases();
    a[file] = dest;
    writeFileSync(aliasFile(), JSON.stringify(a, null, 1));
    return { path: dest, list: listLuts() };
  });
  ipcMain.handle('luts:delete', async (_e, file: string) => {
    if (!inLutDir(file) || !existsSync(file)) return { error: 'LUT not found', list: listLuts() };
    try { await shell.trashItem(file); } catch (e: any) { return { error: e.message, list: listLuts() }; }
    return { list: listLuts() };
  });
  ipcMain.handle('luts:reveal', () => {
    mkdirSync(lutDir(), { recursive: true });
    return shell.openPath(lutDir());
  });

  ipcMain.handle('project:save', async (_e, json: string, current?: string) => {
    let file = current;
    if (!file) {
      const r = await dialog.showSaveDialog(win!, { defaultPath: newProjectFile('Untitled'), filters: [{ name: "Editor's Cat Project", extensions: ['mep'] }] });
      if (r.canceled || !r.filePath) return null;
      file = r.filePath;
    }
    writeAtomic(file, json);
    return file;
  });

  ipcMain.handle('project:open', async (_e, fromAutosave?: boolean) => {
    const r = await dialog.showOpenDialog(win!, {
      ...(fromAutosave ? { defaultPath: autosaveDir(), title: 'Restore an autosave' } : {}),
      properties: ['openFile'],
      filters: [{ name: "Editor's Cat Project", extensions: ['mep'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return { path: r.filePaths[0], json: readFileSync(r.filePaths[0], 'utf8') };
  });

  // start screen: open a recent project without a dialog, and see which recent files still exist
  ipcMain.handle('project:read', (_e, file: string) => {
    if (typeof file !== 'string' || !file.toLowerCase().endsWith('.mep') || !existsSync(file)) return null;
    return { path: file, json: readFileSync(file, 'utf8') };
  });
  ipcMain.handle('projects:list', () => listProjects());
  ipcMain.handle('projects:choose', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Projects folder', buttonLabel: 'Keep projects here', defaultPath: projectsDir(), properties: ['openDirectory', 'createDirectory'] });
    if (!r.canceled && r.filePaths[0]) setProjectsDir(r.filePaths[0]);
    return listProjects();
  });
  ipcMain.handle('projects:default', () => {
    setProjectsDir(null);
    return listProjects();
  });
  /** a new project goes straight into the projects folder under the name it was given */
  ipcMain.handle('projects:create', (_e, name: string, json: string) => {
    const file = newProjectFile(String(name ?? ''));
    writeAtomic(file, json);
    return file;
  });
  ipcMain.handle('projects:reveal', () => {
    mkdirSync(projectsDir(), { recursive: true });
    return shell.openPath(projectsDir());
  });
  ipcMain.handle('media:make-proxy', (_e, m: MediaInfo) => {
    if (proxyBusy.has(m.id)) return;
    proxyBusy.add(m.id);
    send('media:update', { id: m.id, proxyState: 'building' });
    postProcessMedia({ ...m, proxyState: 'building', thumbs: undefined } as MediaInfo, true).finally(() => proxyBusy.delete(m.id));
  });
  ipcMain.handle('fs:exists', (_e, paths: string[]) => paths.map((p) => typeof p === 'string' && existsSync(p)));

  // ---- offline media: find a moved file by hand, or look for many by name ----
  ipcMain.handle('media:locate', async (_e, name: string, dir?: string) => {
    const r = await dialog.showOpenDialog(win!, {
      title: `Find “${name}”`,
      message: `Where is “${name}” now? The other offline files are then looked for next to it.`,
      buttonLabel: 'Use this file',
      defaultPath: dir && existsSync(dir) ? dir : undefined,
      properties: ['openFile'],
    });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  });
  ipcMain.handle('media:pick-folders', async (_e, title: string) => {
    const r = await dialog.showOpenDialog(win!, {
      title,
      message: `${title} Pick one or more folders (⌘-click); everything inside them is searched.`,
      buttonLabel: 'Search here',
      properties: ['openDirectory', 'multiSelections'],
    });
    return r.canceled ? [] : r.filePaths;
  });
  /** Files with one of these names (any case) under the roots, `depth` folders deep: name (lower case) → paths. */
  ipcMain.handle('media:search', async (_e, roots: string[], names: string[], depth: number) => {
    const want = new Set(names.map((n) => n.toLowerCase()));
    const out: Record<string, string[]> = {};
    const seen = new Set<string>();
    let budget = 400000; // entries read in all: a huge drive must not search forever
    const skip = /^(\.|node_modules$|Library$|System$|\$RECYCLE\.BIN$)|\.(app|photoslibrary|fcpbundle|lrlibrary)$/i;
    const walk = async (dir: string, d: number): Promise<void> => {
      if (budget <= 0 || seen.has(dir)) return;
      seen.add(dir);
      let list: import('node:fs').Dirent[];
      try {
        list = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      budget -= list.length;
      for (const f of list) if (f.isFile() && want.has(f.name.toLowerCase())) (out[f.name.toLowerCase()] ??= []).push(path.join(dir, f.name));
      if (d <= 0) return;
      for (const f of list) if (f.isDirectory() && !skip.test(f.name)) await walk(path.join(dir, f.name), d - 1);
    };
    // a folder inside another picked folder is searched once
    const rs = [...new Set(roots.filter((r) => typeof r === 'string' && existsSync(r)).map((r) => path.resolve(r)))];
    for (const r of rs) await walk(r, Math.max(0, Math.min(10, depth)));
    return { found: out, complete: budget > 0 };
  });
  /** Just what a file is (no thumbnails, no proxy): tells apart files with the same name. */
  ipcMain.handle('media:peek', async (_e, paths: string[]) => {
    const out: ({ kind: string; duration: number; width: number; height: number } | null)[] = [];
    for (const p of paths.slice(0, 300)) {
      try {
        const m = await probe(p);
        out.push({ kind: m.kind, duration: m.duration, width: m.width, height: m.height });
      } catch {
        out.push(null);
      }
    }
    return out;
  });

  ipcMain.handle('export:caps', () => encoderCaps());

  ipcMain.handle('cache:info', (_e, keep: string[], k?: Store) => cacheInfo(keep, k));
  ipcMain.handle('media:poster', (_e, id: string, frame: number, data: ArrayBuffer) => writePoster(id, frame, data));
  ipcMain.handle('cache:choose', async (_e, keep: string[], k?: Store) => {
    const r = await dialog.showOpenDialog(win!, { title: k === 'proxy' ? 'Proxy location' : 'Media cache location', buttonLabel: 'Use this folder', properties: ['openDirectory', 'createDirectory'] });
    if (!r.canceled && r.filePaths[0]) setCacheRoot(r.filePaths[0], k);
    return cacheInfo(keep, k);
  });
  ipcMain.handle('cache:default', (_e, keep: string[], k?: Store) => {
    setCacheRoot(null, k);
    return cacheInfo(keep, k);
  });
  ipcMain.handle('cache:clear', (_e, keep: string[] | null, k?: Store, only?: string[]) => clearCache(keep, k, only));
  ipcMain.handle('autosave:write', (_e, base: string, json: string, keep: number) => writeAutosave(base, json, keep));
  ipcMain.handle('autosave:overwrite', (_e, file: string, json: string) => {
    if (!file.endsWith('.mep') || !existsSync(file)) throw new Error('bad path');
    writeAtomic(file, json);
  });

  /** Default export file: last used folder (or Movies/Videos), with a name that doesn't overwrite anything. */
  ipcMain.handle('export:suggest', (_e, name: string, dir?: string) => {
    let d = dir && existsSync(dir) ? dir : process.env.MINI_EXPORT_DIR || app.getPath('videos') || app.getPath('desktop');
    if (!existsSync(d)) d = app.getPath('desktop');
    const ext = path.extname(name);
    const base = name.slice(0, name.length - ext.length);
    let out = path.join(d, name);
    for (let i = 2; existsSync(out) && i < 1000; i++) out = path.join(d, `${base} ${i}${ext}`);
    return out;
  });

  ipcMain.handle('export:chooseOutput', async (_e, name: string, ext: string, current?: string) => {
    if (process.env.MINI_EXPORT_DIR && !current) return path.join(process.env.MINI_EXPORT_DIR, name); // dev/testing
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: current || path.join(app.getPath('videos') || app.getPath('desktop'), name),
      ...(ext === 'folder' ? { title: 'Image sequence folder', buttonLabel: 'Create folder' } : { filters: [{ name: ext.toUpperCase(), extensions: [ext] }] }),
    });
    return r.canceled ? null : r.filePath;
  });

  ipcMain.handle('export:prepare', () => {
    const dir = path.join(os.tmpdir(), `minieditor-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    mkdirSync(dir, { recursive: true });
    return dir;
  });

  ipcMain.handle('export:writeFile', (_e, dir: string, name: string, data: ArrayBuffer) => {
    if (!path.basename(dir).startsWith('minieditor-') || name.includes('/') || name.includes('\\')) throw new Error('bad path');
    writeFileSync(path.join(dir, name), Buffer.from(data));
  });

  ipcMain.handle('export:start', async (_e, job: ExportJob) => {
    const res = await runExport(job, (p) => send('export:progress', p));
    if (!process.env.MINI_KEEP_TMP) rmSync(job.tmpDir, { recursive: true, force: true });
    return res;
  });

  ipcMain.handle('export:cancel', (_e, jobId: string) => cancelExport(jobId));
  ipcMain.handle('track:run', (_e, req: TrackRequest) => runTrack(req, (p) => send('track:progress', { id: req.id, progress: p })));
  ipcMain.handle('track:cancel', (_e, id: string) => cancelTrack(id));
  /** Work report: HTML from the renderer, printed to an A4 PDF in a hidden window. */
  ipcMain.handle('report:pdf', async (_e, html: string, name: string) => {
    const r = await dialog.showSaveDialog(win!, {
      title: 'Save work report',
      defaultPath: path.join(app.getPath('documents'), `${name.replace(/[\\/:*?"<>|]/g, '-')}.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (r.canceled || !r.filePath) return null;
    const tmp = path.join(os.tmpdir(), `ec-report-${Date.now()}.html`);
    writeFileSync(tmp, html);
    const w = new BrowserWindow({ show: false, width: 794, height: 1123, webPreferences: { javascript: false } });
    try {
      await w.loadFile(tmp);
      const pdf = await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } });
      writeFileSync(r.filePath, pdf);
      return r.filePath;
    } finally {
      w.destroy();
      rmSync(tmp, { force: true });
    }
  });
  ipcMain.handle('shell:open', (_e, p: string) => shell.openPath(p));
  ipcMain.handle('shell:external', (_e, url: string) => {
    if (/^https:\/\//.test(url)) return shell.openExternal(url); // web pages only
  });
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('app:check-update', async () => {
    const current = app.getVersion();
    try {
      const r = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'EditorsCat' }, signal: AbortSignal.timeout(8000) });
      if (r.status === 404) return { current, state: 'none' as const };
      if (!r.ok) return { current, state: 'error' as const };
      const j = (await r.json()) as { tag_name?: string; html_url?: string };
      const latest = String(j.tag_name ?? '').replace(/^v/, '');
      return { current, latest, url: j.html_url, state: newer(latest, current) ? ('update' as const) : ('current' as const) };
    } catch {
      return { current, state: 'error' as const };
    }
  });
  ipcMain.handle('shell:reveal', (_e, p: string) => shell.showItemInFolder(p));
  ipcMain.handle('app:close', (_e, ok: boolean) => {
    if (!ok) return void (quitting = false);
    allowClose = true;
    if (quitting) app.quit();
    else win?.close();
  });
}

function setupMenu() {
  const isMac = process.platform === 'darwin';
  const cmd = (c: string) => () => send('menu', c);
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: cmd('new') },
        { label: 'Start Screen…', accelerator: 'CmdOrCtrl+Shift+N', click: cmd('start') },
        { type: 'separator' },
        { label: 'Import Media…', accelerator: 'CmdOrCtrl+I', click: cmd('import') },
        { label: 'Import Subtitles (SRT)…', click: cmd('srt') },
        { type: 'separator' },
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: cmd('open') },
        { label: 'Save Project', accelerator: 'CmdOrCtrl+S', click: cmd('save') },
        { label: 'Save Project As…', accelerator: 'CmdOrCtrl+Shift+S', click: cmd('saveAs') },
        { type: 'separator' },
        { label: 'Export…', accelerator: 'CmdOrCtrl+E', click: cmd('export') },
        ...(isMac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: cmd('undo') },
        { label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', click: cmd('redo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { label: 'Paste Insert', accelerator: 'CmdOrCtrl+B', click: cmd('pasteInsert') },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: cmd('selectAll') },
      ],
    },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  if (!app.isPackaged && process.platform === 'darwin') {
    const icon = path.join(__dirname, '../build/icon.png');
    if (existsSync(icon)) app.dock?.setIcon(icon);
  }
  // headless export test: MINI_EXPORT_TEST=/path/job.json
  if (process.env.MINI_EXPORT_TEST) {
    const job = JSON.parse(readFileSync(process.env.MINI_EXPORT_TEST, 'utf8')) as ExportJob;
    const r = await runExport(job, (p) => process.stdout.write(`\r${p.stage} ${(p.progress * 100).toFixed(0)}%   `));
    console.log('\nRESULT', JSON.stringify(r));
    app.exit(r.ok ? 0 : 1);
    return;
  }
  // headless tracking test: MINI_TRACK_TEST=/path/req.json
  if (process.env.MINI_TRACK_TEST) {
    const req = JSON.parse(readFileSync(process.env.MINI_TRACK_TEST, 'utf8')) as TrackRequest;
    const t0 = Date.now();
    const r = await runTrack(req, (p) => process.stdout.write(`\rtracking ${(p * 100).toFixed(0)}%   `));
    console.log('\nSECONDS', (Date.now() - t0) / 1000);
    writeFileSync(process.env.MINI_TRACK_TEST + '.out.json', JSON.stringify(r));
    console.log('RESULT', r.ok, r.error ?? '', 'frames', r.d.length / 2, 'lost', r.lost);
    app.exit(r.ok ? 0 : 1);
    return;
  }
  const root = __dirname;
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    if (u.pathname === '/media') {
      const p = u.searchParams.get('p');
      return p ? serveFile(p, req) : new Response('bad', { status: 400 });
    }
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root)) return new Response('forbidden', { status: 403 });
    return serveFile(file, req);
  });
  setupIpc();
  setupMenu();
  createWindow();
  encoderCaps(); // warm up
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/** 1.10.0 > 1.9.2: compare dotted numbers, ignoring any -beta suffix */
function newer(a: string, b: string) {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}
