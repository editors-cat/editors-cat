import { useEffect, useState } from 'react';
import type { CacheInfo, CacheKind } from '../../preload/preload';
import { afterProxyCleanup, uncutIds } from '../lib/proxies';
import { openProject } from '../lib/actions';
import { AUTOSAVE_STEPS, autosavePrefs, lastAutosave, runAutosave, setAutosavePrefs, subscribeAutosave } from '../lib/autosave';
import { fakeCut, FAKE_STYLES, stopFakeCut, type FakeStyle } from '../lib/fakecut';
import { applySkin, currentSkin, SKINS, type SkinId } from '../lib/skins';
import { api, getState, setState, toast, useStore } from '../lib/store';
import { builtinLuts, deleteLut, importedLuts, importLuts, lutUses, refreshLuts, renameLut, useLuts } from '../lib/luts';
import { PixelCat } from './Cat';
import { Icon } from './Icon';
import { CatToggle, ProjectForm } from './Inspector';

type Tab = 'project' | 'look' | 'luts' | 'storage' | 'cat';

export const fakePrefs = () => ({
  style: (localStorage.getItem('fakeStyle') as FakeStyle) || 'trailer',
  len: Number(localStorage.getItem('fakeLen')) || 30,
});

/** Settings: project format & masks, interface skin, and the cat's corner (visits, Fake Cut). */
export function SettingsDialog() {
  const project = useStore((s) => s.project);
  const [tab, setTab] = useState<Tab>('project');
  const [skin, setSkin] = useState<SkinId>(currentSkin());
  const [fp, setFp] = useState(fakePrefs());
  const close = () => setState({ settingsOpen: false });
  const setF = (f: Partial<typeof fp>) => {
    const n = { ...fp, ...f };
    localStorage.setItem('fakeStyle', n.style);
    localStorage.setItem('fakeLen', String(n.len));
    setFp(n);
  };
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div className="modal settings">
        <div className="modal-head">
          <span>Settings</span>
          <button className="ghost icon small" onClick={close} title="Close (Esc)"><Icon name="x" /></button>
        </div>
        <div className="settings-body">
          <nav className="settings-nav">
            <button className={`ghost ${tab === 'project' ? 'active' : ''}`} onClick={() => setTab('project')}>Project</button>
            <button className={`ghost ${tab === 'look' ? 'active' : ''}`} onClick={() => setTab('look')}>Skin</button>
            <button className={`ghost ${tab === 'luts' ? 'active' : ''}`} onClick={() => setTab('luts')}>LUTs</button>
            <button className={`ghost ${tab === 'storage' ? 'active' : ''}`} onClick={() => setTab('storage')}>Proxies, Cache & Autosave</button>
            <button className={`ghost ${tab === 'cat' ? 'active' : ''}`} onClick={() => setTab('cat')}>Editor's Cat</button>
          </nav>
          <div className="settings-page">
            {tab === 'project' && (
              <>
                <p className="settings-note">Format, frame rate and masks of this project. Changing the frame rate puts every cut on the new frame grid.</p>
                <ProjectForm project={project} />
              </>
            )}
            {tab === 'look' && (
              <div className="skin-grid">
                {SKINS.map((k) => (
                  <button key={k.id} className={`skin-card ${skin === k.id ? 'on' : ''}`} onClick={() => { applySkin(k.id); setSkin(k.id); }}>
                    <span className="skin-sw">{k.sw.map((c) => <i key={c} style={{ background: c }} />)}</span>
                    <b>{k.name}</b>
                    <span className="skin-note">{k.note}</span>
                  </button>
                ))}
              </div>
            )}
            {tab === 'luts' && <LutsPage />}
            {tab === 'storage' && <StoragePage />}
            {tab === 'cat' && (
              <>
                <div className="section">
                  <CatToggle />
                </div>
                <div className="section fake-cut">
                  <div className="fake-head">
                    <PixelCat pose="sit" scale={2} blink />
                    <div>
                      <b>Editor's Cat Fake Cut</b>
                      <p>Builds a new timeline from random bits of your material, on whole frames, with sound. Looks like hours of work. Your real cut is never touched.</p>
                    </div>
                  </div>
                  <div className="fake-styles">
                    {FAKE_STYLES.map((s) => (
                      <button key={s.id} className={`skin-card ${fp.style === s.id ? 'on' : ''}`} onClick={() => setF({ style: s.id })}>
                        <b>{s.name}</b>
                        <span className="skin-note">{s.note}</span>
                      </button>
                    ))}
                  </div>
                  <div className="fake-go">
                    <select value={fp.len} onChange={(e) => setF({ len: Number(e.target.value) })}>
                      {[15, 30, 60, 90, 120].map((n) => <option key={n} value={n}>{n} s</option>)}
                    </select>
                    <button className="primary" onClick={() => { close(); fakeCut(fp.style, fp.len); }}><Icon name="dice" /> Fake a cut</button>
                  </div>
                  <p className="settings-note">Use responsibly near producers.</p>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The dice in the Media panel: pick a style, it starts cutting right away (length from Settings). */
export function FakeCutMenu() {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const go = (style: FakeStyle) => {
    localStorage.setItem('fakeStyle', style);
    setAt(null);
    fakeCut(style, fakePrefs().len);
  };
  const last = fakePrefs().style;
  return (
    <>
      <button
        className={`ghost icon small ${at ? 'active' : ''}`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 4 });
        }}
        title="Editor's Cat Fake Cut"
      >
        <Icon name="dice" />
      </button>
      {at && (
        <>
          <div className="pop-shield" onPointerDown={() => setAt(null)} />
          <div className="pop-menu fake-menu" style={{ left: at.x, top: at.y }}>
            {FAKE_STYLES.map((s) => (
              <button key={s.id} onClick={() => go(s.id)} className={s.id === last ? 'last' : ''} title={s.note}>{s.name}</button>
            ))}
          </div>
        </>
      )}
    </>
  );
}

/**
 * While the fake cut is being performed: a click-catcher (any click stops it) and a small corner HUD
 * with what the "editor" is doing right now. The editing itself happens in the real panels.
 */
export function FakeCutShow() {
  const fc = useStore((s) => s.fakeCut);
  if (!fc) return null;
  return (
    <div className="fake-block" onPointerDown={stopFakeCut} title="Click or Esc to stop pretending">
      <div className="fake-hud">
        <PixelCat pose="sit" scale={2} blink />
        <div className="fake-hud-text">
          <div className="fake-rec"><i /> Editor's Cat is cutting</div>
          <div className="fake-line" key={fc.line}>{fc.line}</div>
          <div className="fake-bar"><i style={{ transform: `scaleX(${fc.p})` }} /></div>
          <div className="fake-hint">Click or Esc to stop pretending</div>
        </div>
      </div>
    </div>
  );
}

const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const keepIds = () => getState().project.media.map((m) => m.id);
const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const STORES: Record<CacheKind, { title: string; note: string; all: string; folder: string }> = {
  proxy: {
    title: 'Proxies',
    note: 'Light H.264 copies of formats the preview cannot play directly (ProRes, DNxHD, MXF, MKV…). Slow to make and roughly 2 GB per hour of footage, so a big drive is a good home. Exports always use your originals.',
    all: 'Delete all proxies, including the ones this project uses right now?\nThey are made again when needed, which takes a while for long clips.',
    folder: 'Proxy location',
  },
  cache: {
    title: 'Media cache',
    note: 'Scrub copies, filmstrips and waveforms. Small and quick to rebuild; a fast internal SSD keeps scrubbing smooth.',
    all: 'Delete the whole media cache, including files this project uses right now?\nThey are rebuilt when needed; previews may stutter until then.',
    folder: 'Media cache location',
  },
};

/** One store (proxies or media cache): its folder, how much it holds, cleanup. */
function StoreSection({ kind }: { kind: CacheKind }) {
  const t = STORES[kind];
  const [info, setInfo] = useState<CacheInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncut, setUncut] = useState(0);
  const refresh = async () => {
    setInfo(await api.cacheInfo(keepIds(), kind));
    if (kind === 'proxy') {
      // bytes held by this project's clips that are not cut anywhere = the "used" part when only those are kept
      const c = await api.cacheInfo(uncutIds(), kind);
      setUncut(c.bytes - c.unused + c.old.reduce((a, o) => a + o.bytes - o.unused, 0));
    }
  };
  useEffect(() => void refresh(), [kind]);
  const clear = async (all: boolean, only?: string[]) => {
    if (all && !confirm(t.all)) return;
    setBusy(true);
    const freed = await api.clearCache(all ? [] : only ? [] : keepIds(), kind, only);
    if (kind === 'proxy') await afterProxyCleanup();
    await refresh();
    setBusy(false);
    toast(freed ? `Freed ${mb(freed)}. The SSD sends its regards.` : 'Nothing to clear');
  };
  const total = info ? info.bytes + info.old.reduce((a, o) => a + o.bytes, 0) : 0;
  const unused = info ? info.unused + info.old.reduce((a, o) => a + o.unused, 0) : 0;
  return (
    <div className="section">
      <div className="section-title">{t.title}</div>
      <p className="settings-note">{t.note}</p>
      <div className="store-path">
        <button className="ghost store-dir" title="Show in Finder" onClick={() => info && api.reveal(info.dir)}>{info?.dir ?? '…'}</button>
        {info?.offline && <span className="trk-note over">Chosen drive is offline — using the default for now</span>}
      </div>
      <div className="store-row">
        <button onClick={async () => setInfo(await api.chooseCache(keepIds(), kind))} title={t.folder}><Icon name="folder" size={13} /> Change location…</button>
        {info?.custom && <button className="ghost" onClick={async () => setInfo(await api.defaultCache(keepIds(), kind))}>Use default</button>}
      </div>
      {info && info.old.length > 0 && (
        <p className="settings-note">{mb(info.old.reduce((a, o) => a + o.bytes, 0))} still in an earlier location, used until you clear it — nothing gets rendered twice.</p>
      )}
      <div className="store-usage">
        <div><b>{info ? mb(total) : '…'}</b><span className="dim"> in {info ? info.files + info.old.reduce((a, o) => a + o.files, 0) : '…'} files</span></div>
        <div className="trk-len-bar"><i style={{ width: total ? `${((total - unused) / total) * 100}%` : 0 }} /></div>
        <div className="dim">{mb(total - unused)} used by this project · {mb(unused)} by others</div>
      </div>
      <div className="store-row">
        <button disabled={busy || !unused} onClick={() => clear(false)} title="Keeps everything the open project needs">Clear unused ({info ? mb(unused) : '…'})</button>
        {kind === 'proxy' && (
          <button disabled={busy || !uncut} onClick={() => clear(false, uncutIds())}
            title="Deletes proxies of this project's clips that are not cut into any of its timelines (they sit only in the media bin). Other projects are left alone; a proxy is made again if you use the clip.">
            Clear uncut clips ({mb(uncut)})
          </button>
        )}
        <button className="ghost" disabled={busy || !total} onClick={() => clear(true)}>Clear all</button>
      </div>
    </div>
  );
}

/** Proxies and media cache (each with its own folder), autosave interval and mode. */
function StoragePage() {
  const [info, setInfo] = useState<CacheInfo | null>(null);
  const [ap, setAp] = useState(autosavePrefs());
  const [, bump] = useState(0);
  useEffect(() => void api.cacheInfo(keepIds()).then(setInfo), []);
  useEffect(() => subscribeAutosave(() => bump((n) => n + 1)), []);
  const setA = (p: Partial<typeof ap>) => {
    setAutosavePrefs(p);
    setAp(autosavePrefs());
  };
  const la = lastAutosave();
  return (
    <>
      <StoreSection kind="proxy" />
      <StoreSection kind="cache" />

      <div className="section">
        <div className="section-title">Autosave</div>
        <label className="row">
          <span className="row-label">Every</span>
          <span className="row-ctl">
            <select value={ap.min} onChange={(e) => setA({ min: Number(e.target.value) })}>
              {AUTOSAVE_STEPS.map((m) => <option key={m} value={m}>{m ? `${m} min` : 'Off'}</option>)}
            </select>
          </span>
        </label>
        <label className="row">
          <span className="row-label">Save to</span>
          <span className="row-ctl">
            <select value={ap.mode} onChange={(e) => setA({ mode: e.target.value as 'copy' | 'file' })} disabled={!ap.min}>
              <option value="copy">Auto-Save folder (copies)</option>
              <option value="file">The project file itself</option>
            </select>
          </span>
        </label>
        {ap.mode === 'copy' && (
          <label className="row">
            <span className="row-label">Keep</span>
            <span className="row-ctl">
              <select value={ap.keep} onChange={(e) => setA({ keep: Number(e.target.value) })} disabled={!ap.min}>
                {[5, 10, 20, 50].map((n) => <option key={n} value={n}>last {n} per project</option>)}
              </select>
            </span>
          </label>
        )}
        <p className="settings-note">
          {ap.mode === 'copy'
            ? 'Timestamped copies; your project file only changes when you save. Runs only when something changed.'
            : 'Writes into the project file (untitled projects get a copy in the Auto-Save folder). Runs only when something changed.'}
          {' '}{la ? `Last autosave ${ago(la.at)}.` : ap.min ? 'No autosave yet this session.' : 'Living dangerously, I see.'}
        </p>
        <div className="store-row">
          <button onClick={() => { setState({ settingsOpen: false }); openProject(true); }}>Restore an autosave…</button>
          <button className="ghost" onClick={() => info && api.reveal(info.autosaveDir)}>Show folder</button>
          <button className="ghost" onClick={async () => { await runAutosave(true); toast(lastAutosave() ? 'Autosaved' : 'Nothing to save yet'); }}>Save now</button>
        </div>
      </div>
    </>
  );
}

/** The LUT library: imported .cube files live in the app's own folder and load on every start. */
function LutsPage() {
  useLuts();
  const project = useStore((s) => s.project);
  const [edit, setEdit] = useState<{ ref: string; name: string } | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => void refreshLuts(), []);
  const list = importedLuts();
  const doImport = async () => {
    const r = await importLuts();
    if (r.added.length) toast(`Imported ${r.added.length} LUT${r.added.length > 1 ? 's' : ''}`);
    if (r.bad.length) toast(`Not a 3D .cube LUT: ${r.bad.join(', ')}`);
  };
  const commit = async () => {
    if (!edit) return;
    const e = await renameLut(edit.ref, edit.name);
    setErr(e ?? '');
    if (!e) setEdit(null);
  };
  return (
    <div className="lut-page">
      <p className="settings-note">Imported LUTs are copied into Editor's Cat's own folder and are there on every start — in every project. Renaming keeps clips that use one working; deleting moves the file to the Trash.</p>
      <div className="lut-lib-bar">
        <button className="primary small" onClick={doImport}><Icon name="plus" size={12} /> Import .cube…</button>
        <button className="ghost small" onClick={() => api.revealLuts()}><Icon name="folderopen" size={12} /> Show folder</button>
        <span className="dim">{list.length} imported · {builtinLuts().length} built-in looks</span>
      </div>
      <div className="lut-lib">
        {!list.length && <div className="lut-empty dim">No LUTs imported yet. Import .cube files (3D LUTs) — they show up in the Color section of every clip and in Timeline look.</div>}
        {list.map((l) => {
          const uses = lutUses(project, l.ref);
          const editing = edit?.ref === l.ref;
          return (
            <div key={l.ref} className={`lut-row ${editing ? 'editing' : ''}`}>
              <Icon name="flame" size={13} />
              {editing ? (
                <input autoFocus value={edit.name} onChange={(e) => { setEdit({ ...edit, name: e.target.value }); setErr(''); }}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setEdit(null); setErr(''); } }} onBlur={commit} />
              ) : (
                <span className="lut-name" title={l.ref} onDoubleClick={() => setEdit({ ref: l.ref, name: l.name })}>{l.name}</span>
              )}
              <span className="dim lut-uses">{uses ? `used ${uses}×` : ''}</span>
              {ask === l.ref ? (
                <span className="lut-ask">
                  <span>{uses ? `Used ${uses}× here — ` : ''}Move to Trash?</span>
                  <button className="ghost small danger" onClick={async () => { setAsk(null); const e = await deleteLut(l.ref); if (e) toast(e); else toast(`“${l.name}” moved to the Trash`); }}>Delete</button>
                  <button className="ghost small" onClick={() => setAsk(null)}>Keep</button>
                </span>
              ) : (
                <span className="lut-acts">
                  <button className="ghost icon small" title="Rename" onClick={() => setEdit({ ref: l.ref, name: l.name })}><Icon name="text" size={12} /></button>
                  <button className="ghost icon small" title="Delete (moves it to the Trash)" onClick={() => setAsk(l.ref)}><Icon name="trash" size={12} /></button>
                </span>
              )}
            </div>
          );
        })}
      </div>
      {err && <p className="hint warn">{err}</p>}
    </div>
  );
}
