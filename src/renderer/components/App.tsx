import { watchOffline } from '../lib/offline';
import { useEffect, useState } from 'react';
import { addMarkerAtPlayhead, addMarkerAtSource, stepMarker, stepTimelineMarker } from '../lib/markers';
import { addBlur, addText, closeProject, confirmUnsaved, copySelection, pasteBoard, deleteSelection, duplicateSelection, importDialog, importPaths, importSubtitles, newProject, openProject, saveProject, selectAll, setMark, split } from '../lib/actions';
import { engine } from '../lib/engine';
import { api, getState, patchMedia, playhead, redo, setState, toast as showToast, undo, useStore, type Dialog } from '../lib/store';
import { closeSource, setSrcMark, srcEl, srcFps, srcSetRate, srcShuttle, srcStep, srcToggle } from '../lib/source';
import { ExportDialog } from './ExportDialog';
import { BrandCat, CatBubble, CatVisits, PixelCat } from './Cat';
import { Icon } from './Icon';
import { FakeCutShow, SettingsDialog } from './Settings';
import { Inspector } from './Inspector';
import { MediaBin } from './MediaBin';
import { Meter } from './Meter';
import { Preview } from './Preview';
import { StartScreen } from './StartScreen';
import { Timeline } from './Timeline';

function isTyping() {
  const a = document.activeElement as HTMLElement | null;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
}

/** A dialog or a text field has the keyboard: copy/paste stay theirs. */
const tlBlocked = () => isTyping() || getState().startOpen || getState().exportOpen || !!getState().dialog || getState().settingsOpen || !!getState().fakeCut;

function runCommand(c: string) {
  switch (c) {
    case 'new': return newProject().then((ok) => ok && setState({ startOpen: false }));
    case 'start': return setState({ startOpen: true });
    case 'selectAll': return isTyping() ? document.execCommand('selectAll') : selectAll();
    case 'import': return importDialog();
    case 'srt': return importSubtitles();
    case 'open': return openProject().then((ok) => ok && setState({ startOpen: false }));
    case 'save': return saveProject();
    case 'saveAs': return saveProject(true);
    case 'export': return setState({ exportOpen: true });
    case 'undo': return isTyping() ? document.execCommand('undo') : undo();
    case 'redo': return isTyping() ? document.execCommand('redo') : redo();
    case 'pasteInsert': return tlBlocked() ? undefined : pasteBoard(true);
  }
}

export function App() {
  const toast = useStore((s) => s.toast);
  const exportOpen = useStore((s) => s.exportOpen);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const startOpen = useStore((s) => s.startOpen);
  const dialog = useStore((s) => s.dialog);
  const dirty = useStore((s) => s.dirty);
  const projectPath = useStore((s) => s.projectPath);
  const tlName = useStore((s) => (s.project.timelines?.length ?? 0) > 1 ? s.project.timelines!.find((t) => t.id === s.project.activeTimeline)?.name : undefined);
  const [dropping, setDropping] = useState(false);

  // ⌘C / ⌘V (the Edit menu's own copy/paste): on the timeline they copy and paste clips; in text fields they stay text
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      if (tlBlocked() || getState().focus === 'bin' || window.getSelection()?.toString()) return;
      if (copySelection()) e.preventDefault();
    };
    const onPaste = (e: ClipboardEvent) => {
      if (tlBlocked()) return;
      e.preventDefault();
      pasteBoard(false);
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('paste', onPaste);
    };
  }, []);

  useEffect(() => {
    watchOffline();
    const offs = [
      api.on('menu', runCommand),
      api.on('dev:import', (paths: string[]) => importPaths(paths)),
      api.on('media:update', (u: any) => {
        const { id, ...rest } = u;
        // undefined: not sent; null: remove the field (e.g. a broken scrub copy that's being rebuilt)
        const clean = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v === null ? undefined : v]));
        patchMedia(id, clean);
      }),
      api.on('app:close-request', async () => {
        if (getState().dialog) return; // already asking something
        api.closeWindow(await confirmUnsaved('closing'));
      }),
      api.on('media:proxy', ({ id, progress }: { id: string; progress: number }) =>
        setState((s) => ({ proxyProgress: { ...s.proxyProgress, [id]: progress } }))),
    ];
    return () => offs.forEach((o) => o());
  }, []);

  useEffect(() => {
    const app = document.querySelector('.app') as HTMLElement | null;
    const h = localStorage.getItem('tlHeight');
    if (h) app?.style.setProperty('--tl-h', h);
    for (const k of ['bin', 'insp'] as const) {
      const w = localStorage.getItem(`${k}Width`);
      if (w) app?.style.setProperty(`--${k}-w`, w);
    }
  }, []);

  useEffect(() => {
    const name = projectPath ? projectPath.split(/[\\/]/).pop() : 'Untitled';
    document.title = `${dirty ? '• ' : ''}${name}${tlName ? ` · ${tlName}` : ''} — Editor's Cat`;
  }, [dirty, projectPath, tlName]);

  // J / K / L like Avid: K stops; J plays backwards, L forwards; pressed again = faster (2×, 3×, 5×, 8×).
  // Hold K and tap J/L = one frame; hold K with J/L = slow motion (¼×) while held.
  useEffect(() => {
    let kDown = false;
    const slow: Record<string, number> = {}; // key → timer before slow motion starts
    let slowOn = '';
    const blocked = () => isTyping() || getState().startOpen || getState().exportOpen || getState().dialog || getState().settingsOpen || getState().fakeCut;
    const src = () => !!getState().source && !!srcEl.el;
    const rate = (r: number) => (src() ? srcSetRate(r) : r === 0 ? engine.pause() : engine.setRate(r));
    const onDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || blocked()) return;
      const k = e.code;
      if (k !== 'KeyJ' && k !== 'KeyK' && k !== 'KeyL') return;
      e.preventDefault();
      if (e.repeat) return; // holding a key never ramps the speed
      if (k === 'KeyK') {
        kDown = true;
        rate(0);
        return;
      }
      const dir = k === 'KeyL' ? 1 : -1;
      if (kDown) {
        // K held: one frame now, slow motion if J/L stays down
        if (src()) srcStep(dir);
        else engine.step(dir);
        slow[k] = window.setTimeout(() => {
          slowOn = k;
          rate(dir * 0.25);
        }, 280);
        return;
      }
      if (src()) srcShuttle(dir);
      else engine.shuttle(dir);
    };
    const onUp = (e: KeyboardEvent) => {
      const k = e.code;
      if (k === 'KeyK') kDown = false;
      if (slow[k]) {
        clearTimeout(slow[k]);
        delete slow[k];
      }
      if ((k === slowOn || (k === 'KeyK' && slowOn))) {
        slowOn = '';
        rate(0);
      }
    };
    const onBlur = () => {
      kDown = false;
      slowOn = '';
    };
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown, true);
      window.removeEventListener('keyup', onUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        setState({ settingsOpen: !getState().settingsOpen });
        return;
      }
      if (getState().settingsOpen && e.key === 'Escape' && !isTyping()) {
        setState({ settingsOpen: false });
        return;
      }
      if (isTyping() || getState().startOpen || getState().exportOpen || getState().dialog || getState().settingsOpen || getState().fakeCut) {
        if (e.key === 'Escape') (document.activeElement as HTMLElement)?.blur();
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key;
      if (getState().source && !mod) {
        // source viewer open: transport keys and In/Out act on the source file
        const el = srcEl.el;
        let used = true;
        if (k === ' ') srcToggle();
        else if (k === 'ArrowLeft' || k === 'ArrowRight') srcStep((k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? Math.round(srcFps()) : 1));
        else if (e.code === 'KeyX' && e.altKey) setSrcMark('clear');
        else if (k.toLowerCase() === 'i' && !e.altKey) setSrcMark('in');
        else if (k.toLowerCase() === 'o' && !e.altKey) setSrcMark('out');
        else if (k.toLowerCase() === 'm' && !e.altKey) addMarkerAtSource();
        else if (k === '[' || k === ']') stepMarker(k === '[' ? -1 : 1);
        else if (k === 'Home' && el) el.currentTime = 0;
        else if (k === 'End' && el) el.currentTime = el.duration || 0;
        else if (k === 'Escape') closeSource();
        else used = false;
        if (used) {
          e.preventDefault();
          return;
        }
      }
      if (k === ' ') {
        e.preventDefault();
        engine.toggle();
      } else if (k === 'ArrowLeft' || k === 'ArrowRight') {
        e.preventDefault();
        const dir = k === 'ArrowLeft' ? -1 : 1;
        if (e.shiftKey) engine.seek(playhead.get().time + dir);
        else engine.step(dir);
      } else if (k === 'Home') engine.seek(0);
      else if (k === 'End') engine.seek(1e9);
      else if ((k === 'Delete' || k === 'Backspace') && !mod) {
        e.preventDefault();
        deleteSelection(k === 'Delete'); // Delete = lift (black stays), ⌫ = ripple
      } else if (k.toLowerCase() === 's' && !mod) split();
      else if (k.toLowerCase() === 'c' && !mod) setState((s) => ({ tlTool: s.tlTool === 'cut' ? 'select' : 'cut' }));
      else if (k.toLowerCase() === 'v' && !mod) setState({ tlTool: 'select' });
      else if (e.code === 'KeyX' && e.altKey && !mod) setMark('clear');
      else if (k.toLowerCase() === 'i' && !mod && !e.altKey) setMark('in');
      else if (k.toLowerCase() === 'o' && !mod && !e.altKey) setMark('out');
      else if (e.code === 'KeyM' && !mod && !e.altKey) addMarkerAtPlayhead(e.shiftKey); // M: on the clip · ⇧M: on the timeline
      else if ((k === '[' || k === ']') && !mod) stepTimelineMarker(k === '[' ? -1 : 1);
      else if (k.toLowerCase() === 't' && !mod) addText();
      else if (k.toLowerCase() === 'b' && !mod) addBlur();
      else if (k.toLowerCase() === 'n' && !mod) {
        const on = !getState().snap;
        setState({ snap: on });
        showToast(on ? 'Snapping on' : 'Snapping off');
      }
      else if (k.toLowerCase() === 'd' && mod) {
        e.preventDefault();
        duplicateSelection();
      } else if (k === 'Escape') setState({ selection: null, binSel: [], tool: 'select', tlTool: 'select' });
      else if (k === '=' || k === '+') setState((s) => ({ zoom: Math.min(800, s.zoom * 1.25) }));
      else if (k === '-') setState((s) => ({ zoom: Math.max(2, s.zoom / 1.25) }));
    };
    // buttons shouldn't keep focus (Space must always mean play/pause)
    const onClick = () => {
      const a = document.activeElement as HTMLElement | null;
      if (a && a.tagName === 'BUTTON') a.blur();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', onClick, true);
    };
  }, []);

  const onDrop = (e: React.DragEvent) => {
    setDropping(false);
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    const paths = Array.from(e.dataTransfer.files).map((f) => api.pathForFile(f)).filter(Boolean);
    importPaths(paths);
  };

  return (
    <div
      className={`app ${api.platform}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDropping(true);
        }
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDropping(false)}
      onDrop={onDrop}
    >
      <header className="topbar">
        <div className="brand"><BrandCat /> Editor's Cat</div>
        <div className="topbar-actions">
          <button className="ghost" onClick={() => setState({ startOpen: true })} title="New or recent project (⇧⌘N)"><Icon name="newdoc" /> New</button>
          <button className="ghost" onClick={importDialog} title="Import media (⌘I)"><Icon name="plus" /> Import</button>
          <button className="ghost icon" onClick={() => openProject()} title="Open project (⌘O)"><Icon name="folder" /></button>
          <button className="ghost icon" onClick={() => saveProject()} title="Save project (⌘S)"><Icon name="save" /></button>
          <span className="sep" />
          <button className="ghost icon" onClick={undo} title="Undo (⌘Z)"><Icon name="undo" /></button>
          <button className="ghost icon" onClick={redo} title="Redo (⇧⌘Z)"><Icon name="redo" /></button>
          <span className="sep" />
          <button className="ghost icon" onClick={() => setState({ settingsOpen: true })} title="Settings (⌘,) · project, masks, skin, Fake Cut"><Icon name="gear" /></button>
        </div>
        <ProjectTitle />
        <button className="primary" onClick={() => setState({ exportOpen: true })} title="Export (⌘E)"><Icon name="export" /> Export</button>
      </header>
      <main className="workspace">
        <MediaBin />
        <Preview />
        <Inspector />
        <div className="ws-resize bin-side" title="Drag to resize Media · double-click to reset" onPointerDown={(e) => startSide(e, 'bin')} onDoubleClick={() => resetSide('bin')} />
        <div className="ws-resize insp-side" title="Drag to resize Info · double-click to reset" onPointerDown={(e) => startSide(e, 'insp')} onDoubleClick={() => resetSide('insp')} />
      </main>
      <div className="bottom">
        <div className="tl-resize" title="Drag to resize the timeline" onPointerDown={startResize} />
        <Timeline />
        <Meter />
      </div>
      {exportOpen && <ExportDialog />}
      {settingsOpen && <SettingsDialog />}
      {startOpen && <StartScreen />}
      <FakeCutShow />
      {dialog && <AskDialog d={dialog} />}
      {toast && <div className={`toast ${toast.kind}`} key={toast.id}>{toast.text}</div>}
      {dropping && <div className="dropzone">Drop to import</div>}
      <CatVisits />
    </div>
  );
}

/** Drag the edge of the Media or Info panel to make it wider (remembered). */
const SIDE = { bin: { min: 170, def: 220 }, insp: { min: 250, def: 290 } } as const;
function startSide(e: React.PointerEvent, k: 'bin' | 'insp') {
  e.preventDefault();
  const app = (e.currentTarget as HTMLElement).closest('.app') as HTMLElement;
  const panel = app.querySelector(k === 'bin' ? '.bin' : '.inspector') as HTMLElement;
  const other = app.querySelector(k === 'bin' ? '.inspector' : '.bin') as HTMLElement;
  const x0 = e.clientX;
  const w0 = panel.getBoundingClientRect().width;
  const room = app.getBoundingClientRect().width - other.getBoundingClientRect().width - 380; // the viewer keeps at least this much
  document.body.classList.add('col-resizing');
  const move = (ev: PointerEvent) => {
    const d = (ev.clientX - x0) * (k === 'bin' ? 1 : -1);
    const w = Math.max(SIDE[k].min, Math.min(room, 640, w0 + d));
    app.style.setProperty(`--${k}-w`, `${Math.round(w)}px`);
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    document.body.classList.remove('col-resizing');
    localStorage.setItem(`${k}Width`, app.style.getPropertyValue(`--${k}-w`));
    window.dispatchEvent(new Event('resize')); // viewer and timeline re-measure
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}
function resetSide(k: 'bin' | 'insp') {
  (document.querySelector('.app') as HTMLElement | null)?.style.removeProperty(`--${k}-w`);
  localStorage.removeItem(`${k}Width`);
  window.dispatchEvent(new Event('resize'));
}

/** Drag the line above the timeline to change its height (remembered). */
function startResize(e: React.PointerEvent) {
  const app = (e.currentTarget as HTMLElement).closest('.app') as HTMLElement;
  const y0 = e.clientY;
  const h0 = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().height;
  const move = (ev: PointerEvent) => {
    const h = Math.max(180, Math.min(window.innerHeight - 260, h0 - (ev.clientY - y0)));
    app.style.setProperty('--tl-h', `${Math.round(h)}px`);
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    localStorage.setItem('tlHeight', app.style.getPropertyValue('--tl-h'));
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function AskDialog({ d }: { d: Dialog }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') d.resolve('');
      else if (e.key === 'Enter') {
        const b = d.buttons.find((x) => x.kind === 'primary') ?? d.buttons[d.buttons.length - 1];
        d.resolve(b.value);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [d]);
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && d.resolve('')}>
      <div className="modal ask">
        {d.cat && <div className="ask-cat"><CatBubble text={d.cat} /><PixelCat pose="peek" scale={3} blink /></div>}
        <div className="ask-title">{d.title}</div>
        <p className="ask-text">{d.text}</p>
        <div className="ask-buttons">
          {d.buttons.map((b) => (
            <button key={b.value || 'cancel'} className={b.kind === 'primary' ? 'primary' : b.kind === 'danger' ? 'danger' : 'ghost'} onClick={() => d.resolve(b.value)}>{b.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Project name in the middle of the top bar: name, unsaved dot, active timeline and format. */
function ProjectTitle() {
  const path = useStore((s) => s.projectPath);
  const dirty = useStore((s) => s.dirty);
  const set = useStore((s) => s.project.settings);
  const tl = useStore((s) => (s.project.timelines?.length ?? 0) > 1 ? s.project.timelines?.find((t) => t.id === s.project.activeTimeline)?.name : undefined);
  const name = path ? path.split(/[\\/]/).pop()!.replace(/\.mep$/i, '') : '';
  return (
    <div className="proj-title" title={path ? `${path}${dirty ? ' · unsaved changes' : ''}` : 'Not saved yet (⌘S)'}>
      <span className={`proj-name ${path ? '' : 'untitled'}`}>{name || 'Untitled'}</span>
      {dirty && <span className="proj-dirty" aria-label="unsaved changes" />}
      {tl && <span className="proj-meta">· {tl}</span>}
      <span className="proj-meta">{set.width}×{set.height} · {+set.fps.toFixed(3)} fps</span>
      <button className="proj-close" onClick={() => void closeProject()} title="Close project — back to the start screen"><Icon name="x" size={11} /></button>
    </div>
  );
}
