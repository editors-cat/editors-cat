import { useEffect, useMemo, useState } from 'react';
import type { ProjectsInfo } from '../../preload/preload';
import { newProjectInFolder, openProject } from '../lib/actions';
import { pick } from '../lib/cat';
import { ago, forgetRecent, getRecent, projectFolder, projectName } from '../lib/recent';
import { api, getState, setState } from '../lib/store';
import { fmtDur } from '../lib/timeline';
import { PixelCat } from './Cat';
import { IntroStage } from './Intro';
import { Icon } from './Icon';
import { bugReportUrl, LINKS } from '../../shared/links';

type Size = { w: number; h: number; label: string };
const ASPECTS: { id: string; a: number; hint: string; sizes: Size[]; def: number }[] = [
  { id: '16:9', a: 16 / 9, hint: 'Landscape', def: 1, sizes: [{ w: 1280, h: 720, label: '720p' }, { w: 1920, h: 1080, label: '1080p' }, { w: 2560, h: 1440, label: '1440p' }, { w: 3840, h: 2160, label: '4K UHD' }] },
  { id: '9:16', a: 9 / 16, hint: 'Reels', def: 1, sizes: [{ w: 720, h: 1280, label: '720p' }, { w: 1080, h: 1920, label: '1080p' }, { w: 2160, h: 3840, label: '4K' }] },
  { id: '1:1', a: 1, hint: 'Square', def: 0, sizes: [{ w: 1080, h: 1080, label: '1080' }, { w: 2160, h: 2160, label: '2160' }] },
  { id: '4:5', a: 4 / 5, hint: 'Portrait', def: 0, sizes: [{ w: 1080, h: 1350, label: '1080' }, { w: 2160, h: 2700, label: '2160' }] },
  { id: '4:3', a: 4 / 3, hint: 'Classic', def: 1, sizes: [{ w: 960, h: 720, label: '720' }, { w: 1440, h: 1080, label: '1080' }] },
  { id: '2.39:1', a: 2.39, hint: 'Scope', def: 0, sizes: [{ w: 1920, h: 804, label: 'HD' }, { w: 3840, h: 1608, label: 'UHD' }] },
];
const FPS = [23.976, 24, 25, 29.97, 30, 50, 60];

const LINES = [
  'Every great film started as an empty timeline. So did every terrible one.',
  'Kill your darlings. Gently. With a dissolve.',
  'The audience never sees the cut. They only feel it.',
  'Two frames tighter. It is always two frames tighter.',
  'Coverage is a state of mind.',
  'Fix it in the edit. That is, here.',
];

interface Prefs { aspect: string; size: number; fps: number }
function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem('startNew') || '');
    if (ASPECTS.some((a) => a.id === p.aspect) && FPS.includes(p.fps)) return p;
  } catch { /* first run */ }
  return { aspect: '16:9', size: 1, fps: 25 };
}

/** A frame drawn at the given aspect inside a box (aspect cards and recent rows). */
function Frame({ a, box = 30 }: { a: number; box?: number }) {
  const w = a >= 1 ? box : Math.round(box * a);
  const h = a >= 1 ? Math.round(box / a) : box;
  return <span className="st-frame" style={{ width: w, height: h }} />;
}

/** Shown at launch (and from File ▸ Start Screen): pick a recent project, open one, or set up a new one. */
export function StartScreen() {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [recent, setRecent] = useState(getRecent);
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [lib, setLib] = useState<ProjectsInfo | null>(null);
  const [tab, setTab] = useState<'projects' | 'recent'>(() => (localStorage.getItem('startTab') === 'recent' ? 'recent' : 'projects'));
  const [name, setName] = useState('');
  const [atLaunch, setAtLaunch] = useState(localStorage.getItem('startScreen') !== 'off');
  const [busy, setBusy] = useState(false);
  const quip = useMemo(() => pick(LINES), []);
  const [caption, setCaption] = useState<string | null>(null);
  const line = caption || quip;

  const aspect = ASPECTS.find((a) => a.id === prefs.aspect)!;
  const size = aspect.sizes[Math.min(prefs.size, aspect.sizes.length - 1)];
  const set = (p: Partial<Prefs>) => {
    const n = { ...prefs, ...p };
    localStorage.setItem('startNew', JSON.stringify(n));
    setPrefs(n);
  };

  useEffect(() => void api.projects().then(setLib), []);
  /** subfolder of a project inside the projects folder ('' = top level) */
  const sub = (f: string) => (lib ? f.slice(lib.dir.length + 1).replace(/[\\/]?[^\\/]*$/, '') : '');
  const pickTab = (t: typeof tab) => {
    localStorage.setItem('startTab', t);
    setTab(t);
  };

  useEffect(() => {
    if (!recent.length) return;
    api.exists(recent.map((r) => r.path)).then((ok) => setMissing(new Set(recent.filter((_, i) => !ok[i]).map((r) => r.path))));
  }, [recent]);

  const close = () => setState({ startOpen: false });
  const run = async (fn: () => Promise<boolean>) => {
    if (busy) return;
    setBusy(true);
    try {
      if (await fn()) close();
    } finally {
      setBusy(false);
    }
  };
  const create = () => run(() => newProjectInFolder(name.trim(), { width: size.w, height: size.h, fps: prefs.fps }));
  const open = (file?: string) => run(() => openProject(false, file));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (getState().dialog) return;
      const inField = !!(e.target as HTMLElement).closest?.('input, select, textarea');
      if (inField && e.key !== 'Enter') return;
      if (e.key === 'Escape') close();
      else if (e.key === 'Enter') create();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  return (
    <div className="start">
      <div className="start-card">
        <StartCorner />
        <header className="start-brand">
          <IntroStage onCaption={setCaption} />
          <div className="start-head">
            <div className="start-name">Editor's Cat</div>
            <div className="start-line" key={line}>{line}</div>
          </div>
        </header>

        <div className="start-cols">
          <section className="start-new">
            <h3>New project</h3>
            <input className="st-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Untitled" spellCheck={false} aria-label="Project name" />
            <div className="st-aspects">
              {ASPECTS.map((a) => (
                <button key={a.id} className={`st-aspect ${a.id === prefs.aspect ? 'on' : ''}`} onClick={() => set({ aspect: a.id, size: a.def })} title={a.hint}>
                  <span className="st-frame-box"><Frame a={a.a} box={20} /></span>
                  <b>{a.id}</b>
                  <small>{a.hint}</small>
                </button>
              ))}
            </div>
            <div className="st-row">
              <span className="st-label">Resolution</span>
              <div className="st-chips">
                {aspect.sizes.map((s, i) => (
                  <button key={s.label} className={`st-chip ${s === size ? 'on' : ''}`} onClick={() => set({ size: i })} title={`${s.w} × ${s.h}`}>{s.label}</button>
                ))}
              </div>
            </div>
            <div className="st-row">
              <span className="st-label">Frame rate</span>
              <div className="st-chips">
                {FPS.map((f) => <button key={f} className={`st-chip ${f === prefs.fps ? 'on' : ''}`} onClick={() => set({ fps: f })}>{f}</button>)}
              </div>
            </div>
            <div className="st-go">
              <span className="st-sum">{size.w} × {size.h} · {prefs.fps} fps</span>
              <button className="primary" onClick={create} disabled={busy}>Create project <kbd>↵</kbd></button>
            </div>
            <p className="st-hint">Saved straight into your projects folder. Format can be changed later in Settings.</p>
          </section>

          <section className="start-recent">
            <h3>
              <span className="st-tabs">
                <button className={tab === 'projects' ? 'on' : ''} onClick={() => pickTab('projects')}>Projects{lib?.projects.length ? <i>{lib.projects.length}</i> : null}</button>
                <button className={tab === 'recent' ? 'on' : ''} onClick={() => pickTab('recent')}>Recent</button>
              </span>
              <button className="ghost small" onClick={() => open()} disabled={busy}><Icon name="folder" /> Open…</button>
            </h3>
            {tab === 'projects' ? (
              <>
                <div className="st-folder">
                  <span title={lib?.dir}>{lib ? projectFolder(lib.dir + '/x') : '…'}</span>
                  <button className="link" onClick={() => api.chooseProjectsDir().then(setLib)}>Change…</button>
                  {lib?.custom && <button className="link" onClick={() => api.defaultProjectsDir().then(setLib)} title="Back to Documents/Editor's Cat Projects">Default</button>}
                  {lib?.exists && <button className="link" onClick={() => api.revealProjects()}>Show</button>}
                </div>
                {lib?.projects.length ? (
                  <ul className="st-list">
                    {lib.projects.map((p) => <Row key={p.path} path={p.path} w={p.w} h={p.h} fps={p.fps} dur={p.dur} at={p.mtime} busy={busy} onOpen={open} where={sub(p.path)} />)}
                  </ul>
                ) : (
                  <div className="st-empty">
                    <PixelCat pose="sleep" scale={2} />
                    <p>{lib ? 'No projects in this folder yet. Create one on the left and it will live here.' : 'Looking…'}</p>
                  </div>
                )}
              </>
            ) : recent.length ? (
              <ul className="st-list">
                {recent.map((r) => (
                  <Row key={r.path} path={r.path} w={r.w} h={r.h} fps={r.fps} dur={r.dur} at={r.at} busy={busy} gone={missing.has(r.path)} onOpen={open}
                    onForget={() => { forgetRecent(r.path); setRecent(getRecent()); }} />
                ))}
              </ul>
            ) : (
              <div className="st-empty">
                <PixelCat pose="sleep" scale={2} />
                <p>Nothing here yet. Projects you save or open will wait for you here.</p>
              </div>
            )}
            <button className="link st-auto" onClick={() => run(() => openProject(true))} disabled={busy}>Restore an autosave…</button>
          </section>
        </div>

        <footer className="start-foot">
          <label className="check">
            <input type="checkbox" checked={atLaunch} onChange={(e) => { setAtLaunch(e.target.checked); localStorage.setItem('startScreen', e.target.checked ? 'on' : 'off'); }} />
            Show at launch
          </label>
          <span>⇧⌘N brings it back · Esc to skip</span>
        </footer>
      </div>
    </div>
  );
}

/** One project in the Projects / Recent list. */
function Row({ path, w, h, fps, dur, at, busy, gone, onOpen, onForget, where }: {
  where?: string; path: string; w: number; h: number; fps: number; dur: number; at: number; busy: boolean; gone?: boolean; onOpen: (f: string) => void; onForget?: () => void;
}) {
  return (
    <li className={gone ? 'gone' : ''}>
      <button className="st-item" onClick={() => !gone && onOpen(path)} disabled={busy || gone} title={gone ? `Not found: ${path}` : path}>
        <span className="st-frame-box small"><Frame a={w / h} box={22} /></span>
        <span className="st-item-text">
          <span className="st-item-name">{projectName(path)}</span>
          <span className="st-item-meta">
            {gone ? 'File not found' : `${w}×${h} · ${fps} fps${dur ? ` · ${fmtDur(dur)}` : ''}`}
            <span className="st-dot">·</span>{ago(at)}
          </span>
          {where === undefined ? <span className="st-item-path">{projectFolder(path)}</span> : where && <span className="st-item-path">{where}</span>}
        </span>
      </button>
      {onForget && (
        <button className="ghost icon small st-forget" title="Remove from this list (the file stays)" onClick={onForget}>
          <Icon name="x" />
        </button>
      )}
    </li>
  );
}

/** Top right of the start card: who made it, where to find help and the others, and whether there is a newer cat. */
function StartCorner() {
  const [version, setVersion] = useState('');
  const [upd, setUpd] = useState<{ state: 'idle' | 'checking' | 'update' | 'current' | 'none' | 'error'; latest?: string; url?: string }>({ state: 'idle' });
  useEffect(() => void api.version().then(setVersion), []);
  const check = async () => {
    setUpd({ state: 'checking' });
    const r = await api.checkUpdate();
    setUpd({ state: r.state, latest: r.latest, url: r.url });
  };
  const open = (url: string) => (e: React.MouseEvent) => { e.preventDefault(); api.openExternal(url); };
  const msg = {
    idle: null,
    checking: <span className="sc-dim">Checking…</span>,
    current: <span className="sc-ok">Up to date. Purring.</span>,
    none: <span className="sc-dim">No releases yet.</span>,
    error: <span className="sc-dim">Can’t reach GitHub.</span>,
    update: <a href={upd.url ?? LINKS.releases} onClick={open(upd.url ?? LINKS.releases)} className="sc-new">v{upd.latest} is out — get it</a>,
  }[upd.state];
  return (
    <aside className="start-corner">
      <div className="sc-love">Made with <span className="sc-heart">♥</span> by editors, for editors.</div>
      <div className="sc-links">
        <span className="sc-give">
          <a href={LINKS.donate} onClick={open(LINKS.donate)}>Donate</a>
          <span className="sc-give-card" role="tooltip">
            <img src="assets/cat-at-work.gif" width={240} height={122} alt="" draggable={false} />
            <b>The cat works on Editor's Cat around the clock.</b>
            <span>Your support pays for Apple certification, a signed Windows build and the features editors vote for. Same app either way.</span>
            <span className="sc-give-pick">
              <a href={LINKS.donate} onClick={open(LINKS.donate)}>€3 once</a>
              <span className="sc-sep">·</span>
              <a href={LINKS.donateMonthly} onClick={open(LINKS.donateMonthly)}>Monthly supporter</a>
            </span>
          </span>
        </span>
        <span className="sc-sep">·</span>
        <a href={LINKS.community} onClick={open(LINKS.community)} title="Ideas, questions and cat pictures">GitHub community</a>
        <span className="sc-sep">·</span>
        <a href={LINKS.bug} onClick={open(bugReportUrl(version, api.platform))} className="sc-bug" title="Opens a new GitHub issue with the app version filled in. You write what happened.">Report a bug</a>
      </div>
      <div className="sc-ver">
        <span>v{version}</span>
        <span className="sc-sep">·</span>
        {msg ?? <button className="sc-check" onClick={check}>Check for updates</button>}
      </div>
    </aside>
  );
}
