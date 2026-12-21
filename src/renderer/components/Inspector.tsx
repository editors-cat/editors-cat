import { isValidElement, ReactNode, useEffect, useState } from 'react';
import { XF_STYLES, knownLook, type XfStyle } from '../../shared/transitions';
import type { AudioItem, BlurItem, ChanMode, ColorFx, MediaInfo, GrainItem, ImageItem, LayerClip, OverlayItem, Project, TextItem, TextStyle, VideoClip } from '../../shared/types';
import { NEUTRAL_FX } from '../../shared/types';
import { beginTx, endTx, getState, selCount, setState, toast, update, useStore, type SelItem, type CutPair } from '../lib/store';
import { alignDissolve, deleteSelection, dissolveBase, dissolveLen, pickedDissolves, resyncAudio, separateAudio, setCutDissolve } from '../lib/actions';
import { clipDur, disAt, fmtSec, fmtTime, layerEnd, parseTime, syncAfterV1Edit, totalDuration } from '../lib/timeline';
import { Icon } from './Icon';
import { TrackerPanel } from './Tracker';
import { MarkersPanel } from './Markers';
import { catVisitsOn, setCatVisits } from '../lib/cat';
import { builtinLuts, importedLuts, importLuts, lutError, lutName, refreshLuts, useLuts } from '../lib/luts';

// ---------- small controls ----------
function Row({ label, children }: { label: string; children: ReactNode }) {
  // a row holding a slider with a neutral value: double-click its name to reset it (undoable)
  const sl = isValidElement<SliderProps>(children) && children.type === Slider && children.props.neutral !== undefined ? children.props : null;
  const reset = sl
    ? (e: React.MouseEvent) => {
        e.preventDefault();
        if (sl.value === sl.neutral) return;
        beginTx();
        sl.onChange(sl.neutral!);
        endTx();
      }
    : undefined;
  return (
    <label className="row">
      <span className={`row-label ${sl ? 'resettable' : ''}`} onDoubleClick={reset} title={sl ? 'Double-click to reset' : undefined}>{label}</span>
      <span className="row-ctl">{children}</span>
    </label>
  );
}

type SliderProps = { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; fmt?: (v: number) => string; neutral?: number };
function Slider({ value, min, max, step = 0.01, onChange, fmt, neutral }: SliderProps) {
  return (
    <span className="slider">
      <input
        type="range" min={min} max={max} step={step} value={value}
        onPointerDown={beginTx} onPointerUp={endTx}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => neutral !== undefined && onChange(neutral)}
      />
      <span className="val">{fmt ? fmt(value) : value.toFixed(2)}</span>
    </span>
  );
}

function Num({ value, onChange, step = 0.1, min = 0, max }: { value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number }) {
  return (
    <input className="num" type="number" step={step} min={min} max={max} value={Math.round(value * 1000) / 1000}
      onChange={(e) => { const v = Number(e.target.value); if (isFinite(v)) onChange(Math.max(min, max !== undefined ? Math.min(max, v) : v)); }} />
  );
}

/**
 * Time field in timecode (MM:SS:FF at the project fps). Type a timecode, plain digits ("112" = 1 s 12 f),
 * "12f", "2s" or +N/-N frames; ↑/↓ step one frame (⇧ ten). Values always land on whole frames.
 */
function TC({ value, onChange, min = 0, max }: { value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  const fps = useStore((s) => s.project.settings.fps);
  const shown = fmtTime(value, fps);
  const [txt, setTxt] = useState(shown);
  const [focus, setFocus] = useState(false);
  useEffect(() => setTxt(shown), [shown]);
  const set = (v: number) => {
    const c = Math.max(min, max !== undefined ? Math.min(max, v) : v);
    onChange(c);
    setTxt(fmtTime(c, fps));
  };
  const commit = () => {
    const v = parseTime(txt, fps, value);
    if (v !== null && Math.abs(v - value) > 1e-6) set(v);
    else setTxt(shown);
  };
  return (
    <input className="num tc-field" value={focus ? txt : shown} spellCheck={false}
      title="Timecode MM:SS:FF · type 112 for 1 s 12 f, 12f, 2s or +5 / -5 frames · ↑/↓ one frame (⇧ ten)"
      onFocus={(e) => { setFocus(true); setTxt(shown); e.currentTarget.select(); }}
      onBlur={() => { commit(); setFocus(false); }}
      onChange={(e) => setTxt(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') { setTxt(shown); setFocus(false); e.currentTarget.blur(); }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const n = (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
          set(value + n / fps);
        }
        e.stopPropagation();
      }} />
  );
}

function Color({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <input type="color" value={value} onFocus={beginTx} onBlur={endTx} onChange={(e) => onChange(e.target.value)} />;
}

const SWATCHES = ['#ffffff', '#000000', '#ffd400', '#ff3b30', '#ff9500', '#34c759', '#00c7ff', '#3d7bff', '#bf5af2', '#8e8e93'];

/** Text colour: one-click swatches, a hex field and the full picker. */
function ColorPick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [hex, setHex] = useState(value);
  useEffect(() => setHex(value), [value]);
  const commit = (v: string) => {
    const h = v.trim().replace(/^#?/, '#');
    const full = /^#[0-9a-f]{3}$/i.test(h) ? '#' + [...h.slice(1)].map((c) => c + c).join('') : h;
    if (/^#[0-9a-f]{6}$/i.test(full)) onChange(full.toLowerCase());
    else setHex(value);
  };
  return (
    <span className="swatches">
      {SWATCHES.map((c) => (
        <button key={c} type="button" className={`swatch ${value.toLowerCase() === c ? 'on' : ''}`} style={{ background: c }} title={c} onClick={() => onChange(c)} />
      ))}
      <Color value={value} onChange={onChange} />
      <input className="hex" value={hex} spellCheck={false} onChange={(e) => setHex(e.target.value)} onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit((e.target as HTMLInputElement).value); }} />
    </span>
  );
}

/** Linked sound shifted against its picture: how far, and a button to line it up again. */
function SyncNote({ a, fps }: { a: AudioItem; fps: number }) {
  const n = a.link && a.lk ? Math.round(-a.lk.slip * fps) : 0;
  if (!n) return null;
  return (
    <div className="linked-note sync">
      <span className="sync-badge">{n > 0 ? '+' : '−'}{Math.abs(n)}</span>
      Sound is {Math.abs(n)} frame{Math.abs(n) === 1 ? '' : 's'} {n > 0 ? 'later' : 'earlier'} than the picture
      <button className="ghost small" style={{ marginLeft: 'auto' }} onClick={() => resyncAudio(a.id)} title="Move the sound back under its picture">Put back in sync</button>
    </div>
  );
}

/** Sound section of a video clip: its linked item on the Audio track, or its built-in sound. */
function ClipSound({ owner, project, edit }: { owner: VideoClip | LayerClip; project: Project; edit: (fn: (o: VideoClip & LayerClip) => void, h?: boolean) => void }) {
  const m = project.media.find((x) => x.id === owner.mediaId);
  if (m?.kind !== 'video' || !m.hasAudio) return null;
  const linked = project.audio.filter((a) => a.link === owner.id);
  if (owner.detached) {
    const a = linked[0];
    const ea = (fn: (o: AudioItem) => void, h = true) => update((p) => p.audio.filter((x) => x.link === owner.id).forEach(fn), { history: h });
    return (
      <div className="section">
        <div className="section-title">Audio</div>
        {a ? (
          <>
            <Row label="Volume">
              <span className="pair">
                <button className={`ghost icon small ${a.muted ? 'active' : ''}`} onClick={() => ea((o) => void (o.muted = !a.muted))} title="Mute"><Icon name={a.muted ? 'mute' : 'volume'} size={14} /></button>
                <Slider value={a.volume} min={0} max={2} onChange={(v) => ea((o) => void (o.volume = v), false)} fmt={(v) => `${Math.round(v * 100)}%`} neutral={1} />
              </span>
            </Row>
            <div className="linked-note"><Icon name="link" size={13} /> On the Audio track, linked. Turn linking off (chain button) or ⌥-drag to trim it alone for J/L cuts.</div>
            <SyncNote a={a} fps={project.settings.fps} />
          </>
        ) : (
          <div className="linked-note">The sound of this clip was removed from the Audio track.</div>
        )}
      </div>
    );
  }
  return (
    <div className="section">
      <div className="section-title">Audio</div>
      <Row label="Volume">
        <span className="pair">
          <button className={`ghost icon small ${owner.muted ? 'active' : ''}`} onClick={() => edit((c) => void (c.muted = !c.muted))} title="Mute"><Icon name={owner.muted ? 'mute' : 'volume'} size={14} /></button>
          <Slider value={owner.volume} min={0} max={2} onChange={(v) => edit((c) => void (c.volume = v), false)} fmt={(v) => `${Math.round(v * 100)}%`} neutral={1} />
        </span>
      </Row>
      <HandleRow value={owner.handle} inPt={owner.in} outPt={'out' in owner ? owner.out : owner.in + owner.duration} srcDur={m.duration}
        onChange={(v) => edit((c) => { if (v === undefined) delete c.handle; else c.handle = v; })} />
      <button className="ghost small apply-all" onClick={() => separateAudio(owner.id)}><Icon name="link" size={13} /> Put the sound on its own track</button>
    </div>
  );
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: { v: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void }) {
  return (
    <span className="seg">
      {options.map((o) => (
        <button key={o.v} type="button" title={o.title} className={o.v === value ? 'on' : ''} onClick={() => onChange(o.v)}>{o.label}</button>
      ))}
    </span>
  );
}

// ---------- mutators ----------
function editClip(id: string, fn: (c: VideoClip) => void, history = true) {
  let msg: string | null = null;
  update((p) => {
    fn(p.clips.find((c) => c.id === id)!);
    if (getState().syncTrim) msg = syncAfterV1Edit(p, getState().project); // In/Out/length/dissolve: the other tracks keep in step
  }, { history });
  if (msg) toast(msg);
}
function editOverlay<T extends OverlayItem>(id: string, fn: (o: T) => void) {
  update((p) => fn(p.overlays.find((c) => c.id === id) as T));
}
function editAudio(id: string, fn: (a: AudioItem) => void) {
  update((p) => fn(p.audio.find((c) => c.id === id)!));
}

// ---------- panels ----------
export function Inspector() {
  const project = useStore((s) => s.project);
  const sel = useStore((s) => s.selection);
  const multi = useStore((s) => s.multi);
  const groups = useStore((s) => selCount(s));
  let body: ReactNode;
  if (groups > 1) body = <MultiPanel items={multi} project={project} />;
  else if (sel?.kind === 'clip') {
    const c = project.clips.find((x) => x.id === sel.id);
    body = c ? <ClipPanel clip={c} project={project} /> : null;
  } else if (sel?.kind === 'vclip') {
    const v = project.vclips.find((x) => x.id === sel.id);
    body = v ? <LayerPanel item={v} project={project} /> : null;
  } else if (sel?.kind === 'overlay') {
    const o = project.overlays.find((x) => x.id === sel.id);
    if (o?.type === 'text') body = <TextPanel item={o} project={project} />;
    else if (o?.type === 'image') body = <ImagePanel item={o} />;
    else if (o?.type === 'blur') body = <BlurPanel item={o} />;
    else if (o?.type === 'grain') body = <GrainPanel item={o} project={project} />;
  } else if (sel?.kind === 'audio') {
    const a = project.audio.find((x) => x.id === sel.id);
    body = a ? <AudioPanel item={a} project={project} /> : null;
  }
  const xfSel = useStore((s) => s.xfSel);
  const xfMore = useStore((s) => s.xfMore);
  if (!body && xfSel) body = <DissolvePanel pairs={pickedDissolves(project, xfSel, xfMore)} project={project} />;
  return (
    <aside className="panel inspector">
      <SidePanel project={project} body={body ?? null} selKey={body ? (xfSel && !sel ? `xf:${xfSel.id}` : `${groups}:${sel?.kind}:${sel?.id}`) : ''} />
    </aside>
  );
}

/** A selected cross dissolve: its length, how it sits on its cut, and a way out. The clips never change for it. */
/** Tiny glyph per look: what it does to a frame, at a glance. */
function LookIcon({ id }: { id: XfStyle }) {
  return (
    <svg className="xf-ico" viewBox="0 0 24 16" width={30} height={20} aria-hidden>
      <clipPath id={`xfc-${id}`}><rect width="24" height="16" rx="2" /></clipPath>
      <g clipPath={`url(#xfc-${id})`}>
        {id === 'fade' && (<><rect width="24" height="16" className="a" /><rect width="24" height="16" className="b" opacity=".5" /></>)}
        {id === 'glitch' && [0, 1, 2, 3, 4].map((j) => <rect key={j} x={[0, -5, 3, -2, 5][j]} y={j * 3.2} width="24" height="3.2" className={j % 2 ? 'b' : 'a'} />)}
      </g>
    </svg>
  );
}

function DissolvePanel({ pairs, project }: { pairs: CutPair[]; project: Project }) {
  const pair = pairs[0];
  const bases = pairs.map((x) => dissolveBase(project, x)).filter((b): b is NonNullable<typeof b> => !!b);
  const base = bases[0];
  if (!pair || !base) return null;
  const many = bases.length > 1;
  const fps = project.settings.fps;
  const d = base.l + base.r;
  const align = base.l < 1e-6 ? 'start' : base.r < 1e-6 ? 'end' : Math.abs(base.l - base.r) < 1.01 / fps ? 'center' : '';
  const sound = pair.kind === 'audio';
  const linked = base.pairs.length > 1;
  const v1 = pairs.filter((x) => x.kind === 'v1' && !x.edge);
  const looks = new Set(v1.map((x) => knownLook(project.clips.find((c) => c.id === x.id)?.disStyle)));
  const look = looks.size === 1 ? [...looks][0] : '';
  return (
    <>
      <div className="panel-head"><span>{many ? `${bases.length} transitions` : pair.edge ? `Fade ${pair.edge} · ${sound ? 'silence' : 'black'}` : sound ? 'Crossfade' : XF_STYLES.find((x) => x.id === look)?.name ?? 'Cross dissolve'}</span></div>
      <div className="section">
        <Row label="Duration"><Num value={+d.toFixed(2)} step={0.1} min={1 / fps} onChange={(v) => update((p) => bases.forEach((b) => dissolveLen(p, b, v)))} /></Row>
        <Row label="Frames"><span className="meta">{Math.round(d * fps)} fr{many ? '' : ` · max ${Math.round((base.maxL + base.maxR) * fps)} fr`}</span></Row>
        <Row label="Alignment">
          <Seg value={align} options={[{ v: 'end', label: 'End on cut' }, { v: 'center', label: 'Center' }, { v: 'start', label: 'Start on cut' }]} onChange={(v) => pairs.forEach((x) => alignDissolve(x, v as 'end' | 'center' | 'start'))} />
        </Row>
        {!many && <Row label="Cut"><span className="meta">{fmtTime(base.cut, fps)}</span></Row>}
        {v1.length > 0 && (
          <div className="xf-looks" role="radiogroup" aria-label="Look">
            <div className="xf-looks-head">Look{v1.length < pairs.length ? <span className="meta"> · Video 1 cuts only</span> : null}</div>
            {XF_STYLES.map((st) => (
              <button key={st.id} role="radio" aria-checked={look === st.id} className={`xf-look ${look === st.id ? 'on' : ''}`} title={st.desc}
                onClick={() => update((p) => v1.forEach((x) => {
                  const c = p.clips.find((c) => c.id === x.id);
                  if (!c) return;
                  if (st.id === 'fade') delete c.disStyle;
                  else c.disStyle = st.id;
                }))}>
                <LookIcon id={st.id} />
                <span className="xf-look-t"><b>{st.name}</b><span>{st.desc}</span></span>
              </button>
            ))}
          </div>
        )}
        {many ? <p className="hint">Edited together: length and alignment go on all of them, a drag slides them all. ⌘-click a transition to add it or take it out.</p> : <p className="hint">Only the dissolve changes — the cut and the clips stay put; it uses the spare frames past the cut.{linked ? (sound ? ' Linked: the picture dissolves with it.' : ' Linked: its sound crossfades with it.') : ''} Drag it to slide, its edges to change the length. ⌘-click another to edit them together. Delete removes it.</p>}
        <button className="ghost" onClick={() => { pairs.forEach((x) => setCutDissolve(x, 0)); setState({ xfSel: null }); }}><Icon name="x" size={12} /> Remove {many ? `all ${bases.length}` : pair.edge ? 'fade' : sound ? 'crossfade' : 'dissolve'}</button>
      </div>
    </>
  );
}

export const MASKS = [
  { a: 0, label: 'Off' },
  { a: 2.39, label: '2.39:1 Scope' },
  { a: 2.35, label: '2.35:1' },
  { a: 2, label: '2:1' },
  { a: 1.85, label: '1.85:1 Flat' },
  { a: 16 / 9, label: '16:9' },
  { a: 4 / 3, label: '4:3' },
  { a: 1, label: '1:1' },
  { a: 4 / 5, label: '4:5' },
  { a: 9 / 16, label: '9:16' },
];

/** Format, size, frame rate, background, mask and guides of the project (Inspector and Settings). */
export function ProjectForm({ project, masks = true }: { project: Project; masks?: boolean }) {
  const s = project.settings;
  const key = `${s.width}x${s.height}`;
  const mk = s.mask;
  const near = (x: number, y: number) => Math.abs(x - y) < 0.005;
  return (
    <div className="section">
      <Row label="Format">
        <select value={RES.some((r) => `${r.w}x${r.h}` === key) ? key : 'custom'} onChange={(e) => {
          const r = RES.find((x) => `${x.w}x${x.h}` === e.target.value);
          if (r) update((p) => { p.settings.width = r.w; p.settings.height = r.h; });
        }}>
          {RES.map((r) => <option key={r.label} value={`${r.w}x${r.h}`}>{r.label}</option>)}
          <option value="custom" disabled>Custom {s.width}×{s.height}</option>
        </select>
      </Row>
      <Row label="Size">
        <span className="pair">
          <Num value={s.width} step={2} min={16} max={7680} onChange={(v) => update((p) => void (p.settings.width = Math.round(v / 2) * 2))} />
          <span className="x">×</span>
          <Num value={s.height} step={2} min={16} max={4320} onChange={(v) => update((p) => void (p.settings.height = Math.round(v / 2) * 2))} />
        </span>
      </Row>
      <Row label="Frame rate">
        <select value={s.fps} onChange={(e) => update((p) => void (p.settings.fps = Number(e.target.value)))}>
          {[...new Set([23.976, 24, 25, 29.97, 30, 50, 59.94, 60, s.fps])].sort((a, b) => a - b).map((f) => <option key={f} value={f}>{f} fps</option>)}
        </select>
      </Row>
      <Row label="Background"><Color value={s.bg} onChange={(v) => update((p) => void (p.settings.bg = v), { history: false })} /></Row>
      {masks && (
        <>
          <Row label="Mask">
            <select value={mk ? String(MASKS.find((m) => near(m.a, mk.aspect))?.a ?? 'x') : '0'} onChange={(e) => {
              const a = Number(e.target.value);
              update((p) => { if (!a) delete p.settings.mask; else p.settings.mask = { opacity: 1, burn: true, ...p.settings.mask, aspect: a }; });
            }}>
              {MASKS.map((m) => <option key={m.label} value={m.a} disabled={!!m.a && near(m.a, s.width / s.height)}>{m.label}</option>)}
              {mk && !MASKS.some((m) => near(m.a, mk.aspect)) && <option value="x" disabled>{mk.aspect.toFixed(2)}:1</option>}
            </select>
          </Row>
          {mk && (
            <>
              <Row label="Mask opacity"><Slider value={mk.opacity} min={0.2} max={1} onChange={(v) => update((p) => void (p.settings.mask!.opacity = v), { history: false })} fmt={(v) => `${Math.round(v * 100)}%`} neutral={1} /></Row>
              <Row label="">
                <label className="check"><input type="checkbox" checked={mk.burn !== false} onChange={(e) => update((p) => void (p.settings.mask!.burn = e.target.checked))} /> Burn into export</label>
              </Row>
            </>
          )}
          <Row label="Guides">
            <label className="check"><input type="checkbox" checked={!!s.guides} onChange={(e) => update((p) => void (p.settings.guides = e.target.checked || undefined), { history: false })} /> Action / title safe</label>
          </Row>
        </>
      )}
    </div>
  );
}

const RES = [
  { w: 1920, h: 1080, label: '1080p 16:9' },
  { w: 3840, h: 2160, label: '4K 16:9' },
  { w: 1280, h: 720, label: '720p 16:9' },
  { w: 1080, h: 1920, label: '9:16 Vertical' },
  { w: 1080, h: 1080, label: '1:1 Square' },
  { w: 1080, h: 1350, label: '4:5 Portrait' },
];

type SideTab = 'info' | 'tracker' | 'markers';
/**
 * Always on top: Info | Motivator | Markers. Info holds the project and the selected clip, each on its own;
 * picking something on the timeline brings its info up, deselecting goes back to the project.
 */
function SidePanel({ project, body, selKey }: { project: Project; body: ReactNode; selKey: string }) {
  const [tab, setTab] = useState<SideTab>(() => {
    const t = localStorage.getItem('sideTab');
    return t === 'tracker' || t === 'markers' ? t : 'info';
  });
  const markerCount = useStore((s) => s.project.media.reduce((n, m) => n + (m.markers?.length ?? 0), 0) + (s.project.markers?.length ?? 0));
  const [sub, setSub] = useState<'project' | 'clip'>(body ? 'clip' : 'project');
  const [seen, setSeen] = useState(selKey);
  if (seen !== selKey) {
    // selection changed: adjust during render (no flash of the old panel)
    setSeen(selKey);
    setSub(selKey ? 'clip' : 'project');
    if (selKey) setTab('info');
  }
  const pickTab = (t: SideTab) => {
    setTab(t);
    localStorage.setItem('sideTab', t);
  };
  const showClip = tab === 'info' && sub === 'clip' && body;
  return (
    <>
      <div className="panel-head side-tabs">
        <button className={tab === 'info' ? 'on' : ''} onClick={() => pickTab('info')}>Info</button>
        <button className={tab === 'tracker' ? 'on' : ''} onClick={() => pickTab('tracker')} title="Time, goals, awards and money for this project">Motivator</button>
        <button className={tab === 'markers' ? 'on' : ''} onClick={() => pickTab('markers')} title="Markers on clips and on the timeline (M · ⇧M)">
          Markers{markerCount > 0 && <span className="tab-count">{markerCount}</span>}
        </button>
      </div>
      {tab === 'info' && (
        <div className="info-sub">
          <button className={!showClip ? 'on' : ''} onClick={() => setSub('project')}>Project</button>
          <button className={showClip ? 'on' : ''} disabled={!body} onClick={() => setSub('clip')} title={body ? undefined : 'Select something on the timeline'}>Clip</button>
        </div>
      )}
      {tab === 'tracker' ? <TrackerPanel /> : tab === 'markers' ? <MarkersPanel /> : showClip ? <div className="info-clip">{body}</div> : <ProjectPanel project={project} />}
    </>
  );
}

function LookSection({ project }: { project: Project }) {
  const look = project.look;
  return (
    <div className="section">
      <div className="section-title">Timeline look</div>
      <LutPicker value={look?.lut} mix={look?.mix ?? 1}
        onChange={(ref) => update((p) => { if (ref) p.look = { ...p.look, lut: ref }; else delete p.look; })}
        onMix={(v) => update((p) => { if (p.look) p.look.mix = v >= 0.995 ? undefined : v; }, { history: false })} />
      <p className="hint">Over every video track of this timeline; titles and graphics stay as they are. Clips can have their own LUT too (Color).</p>
    </div>
  );
}

function ProjectPanel({ project }: { project: Project }) {
  return (
    <>
      <ProjectForm project={project} />
      <LookSection project={project} />
      <div className="section tips">
        <p><b>Tips</b></p>
        <p>Drop files anywhere. Double-click media (or a clip on the timeline) to open it in the monitor, mark <kbd>I</kbd> / <kbd>O</kbd> and drag the picture to the timeline (only that part goes in). Dropping or moving a clip covers what is there (overwrite); hold <kbd>⌘</kbd> while dragging to insert — the clips there move aside. Drop on Video 2 and its sound goes to A2. Trimming: grab the middle of a cut to roll it (red — nothing else moves), just beside it to ripple-trim (yellow — what follows moves along). Turn on Sync lock (top left of the timeline) to keep every track in step.</p>
        <p><kbd>Space</kbd> play · <kbd>J</kbd><kbd>K</kbd><kbd>L</kbd> shuttle (again = faster) · <kbd>S</kbd> split · <kbd>T</kbd> title · <kbd>B</kbd> blur · <kbd>⌫</kbd> delete · <kbd>←</kbd><kbd>→</kbd> frame · <kbd>⌘</kbd>+scroll zoom</p>
        <p>Drag on empty timeline or media space to select several items; <kbd>⇧</kbd>/<kbd>⌘</kbd>-click adds. <kbd>C</kbd> cut tool · <kbd>V</kbd> select tool · <kbd>⌘A</kbd> select all.</p>
        <p><kbd>I</kbd> / <kbd>O</kbd> mark In / Out (export just that part) · <kbd>⌥X</kbd> clear. A video's sound sits on the Audio track, linked: <kbd>⌥</kbd>-click or the chain button to edit picture or sound alone (J/L cuts). Drag a sound up/down to another row — it keeps its time. A red <span className="sync-badge inline">+3</span> shows frames out of sync.</p>
        <CatToggle />
      </div>
    </>
  );
}

function Timing({ start, duration, onStart, onDuration }: { start: number; duration: number; onStart: (v: number) => void; onDuration: (v: number) => void }) {
  return (
    <>
      <Row label="Start"><TC value={start} onChange={onStart} /></Row>
      <Row label="Duration"><TC value={duration} min={0.01} onChange={onDuration} /></Row>
    </>
  );
}

function Fades({ fi, fo, max, onIn, onOut }: { fi: number; fo: number; max: number; onIn: (v: number) => void; onOut: (v: number) => void }) {
  const m = Math.max(0.1, Math.min(5, max / 2));
  const fps = useStore((st) => st.project.settings.fps);
  const fmtFr = (v: number) => { const n = Math.round(v * fps); return n ? `${n} fr` : 'off'; };
  return (
    <>
      <Row label="Fade in"><Slider value={fi} min={0} max={m} step={1 / fps} onChange={onIn} fmt={fmtFr} neutral={0} /></Row>
      <Row label="Fade out"><Slider value={fo} min={0} max={m} step={1 / fps} onChange={onOut} fmt={fmtFr} neutral={0} /></Row>
    </>
  );
}

function ClipPanel({ clip, project }: { clip: VideoClip; project: Project }) {
  const m = project.media.find((x) => x.id === clip.mediaId);
  const e = (fn: (c: VideoClip) => void, h = true) => editClip(clip.id, fn, h);
  return (
    <>
      <div className="panel-head"><span title={m?.path}>{m?.name ?? 'Clip'}</span></div>
      <div className="section">
        <div className="meta">{m?.kind === 'video' ? `${m.width}×${m.height} · ${m.fps}fps · ${m.vcodec}` : m?.kind} · {fmtSec(clipDur(clip))}</div>
        <Row label="In"><TC value={clip.in} max={clip.out - 0.01} onChange={(v) => e((c) => void (c.in = v))} /></Row>
        <Row label={m?.kind === 'image' ? 'Duration' : 'Out'}>
          {m?.kind === 'image'
            ? <TC value={clip.out - clip.in} min={0.01} onChange={(v) => e((c) => void (c.out = c.in + v))} />
            : <TC value={clip.out} min={clip.in + 0.01} max={m?.duration} onChange={(v) => e((c) => void (c.out = v))} />}
        </Row>
        <Row label="Frame">
          <Seg value={clip.fit} options={[{ v: 'fit', label: 'Fit' }, { v: 'fill', label: 'Fill' }]} onChange={(v) => e((c) => void (c.fit = v))} />
        </Row>
      </div>
      <ClipSound owner={clip} project={project} edit={(fn, h) => e(fn as (c: VideoClip) => void, h)} />
      <div className="section">
        <div className="section-title">Transitions</div>
        {project.clips.indexOf(clip) > 0 && (
          <Row label="Dissolve in"><TC value={(() => { const d = disAt(project, { kind: 'v1', id: clip.id }); return d ? d.l + d.r : 0; })()} max={clipDur(clip)} onChange={(v) => setCutDissolve({ kind: 'v1', id: clip.id }, v)} /></Row>
        )}
        <Fades fi={clip.fadeIn} fo={clip.fadeOut} max={clipDur(clip)} onIn={(v) => e((c) => void (c.fadeIn = v), false)} onOut={(v) => e((c) => void (c.fadeOut = v), false)} />
        <p className="hint">Tip: right-click the start or end of a clip in the timeline.</p>
      </div>
      <ColorSections fx={clip.fx} edit={(fn, h) => e((c) => { c.fx = { ...c.fx }; fn(c.fx); }, h)} />
    </>
  );
}

let lutsListed = false;
/**
 * LUT choice: off, a built-in look, an imported .cube, or import new ones.
 * `onChange(undefined)` = off. Imported LUTs are copied into the app's LUT folder.
 */
function LutPicker({ value, mix, onChange, onMix }: { value?: string; mix: number; onChange: (ref: string | undefined) => void; onMix: (v: number) => void }) {
  useLuts();
  useEffect(() => {
    if (!lutsListed) {
      lutsListed = true;
      void refreshLuts();
    }
  }, []);
  const imp = importedLuts();
  const known = !value || value.startsWith('builtin:') || imp.some((l) => l.ref === value);
  const err = value ? lutError(value) : null;
  const doImport = async () => {
    const r = await importLuts();
    if (r.bad.length) toast(`Couldn't use ${r.bad.join(', ')} — only 3D .cube LUTs work.`, 'error');
    if (r.added.length) onChange(r.added[0]);
  };
  return (
    <>
      <Row label="LUT">
        <span className="lut-pick">
          <select value={value ?? ''} onChange={(e) => {
            const v = e.target.value;
            if (v === '__import') void doImport();
            else onChange(v || undefined);
          }}>
            <option value="">None</option>
            <optgroup label="Looks">
              {builtinLuts().map((l) => <option key={l.ref} value={l.ref}>{l.name}</option>)}
            </optgroup>
            {imp.length > 0 && (
              <optgroup label="Imported">
                {imp.map((l) => <option key={l.ref} value={l.ref}>{l.name}</option>)}
              </optgroup>
            )}
            {!known && <option value={value}>{lutName(value!)} (missing)</option>}
            <option value="__import">Import .cube…</option>
          </select>
          <button className="icon-btn" title="Show the LUT folder" onClick={() => void window.api.revealLuts()}><Icon name="folder" size={13} /></button>
        </span>
      </Row>
      {value && <Row label="Amount"><Slider value={mix} min={0} max={1} onChange={onMix} fmt={(v) => `${Math.round(v * 100)}%`} neutral={1} /></Row>}
      {err && <p className="hint warn">{err}</p>}
    </>
  );
}

const COLOR_PRESETS: { label: string; fx: Partial<ColorFx> }[] = [
  { label: 'None', fx: NEUTRAL_FX },
  { label: 'B&W', fx: { ...NEUTRAL_FX, saturation: 0, contrast: 1.1 } },
  { label: 'Vivid', fx: { ...NEUTRAL_FX, saturation: 1.35, contrast: 1.08 } },
  { label: 'Film', fx: { brightness: -0.02, contrast: 1.12, saturation: 0.85, vignette: 0.45 } },
  { label: 'Fade', fx: { brightness: 0.05, contrast: 0.85, saturation: 0.8, vignette: 0 } },
];

/** Color and whole-clip effects: the same for a clip on any video track. */
function ColorSections({ fx: fx0, edit }: { fx?: ColorFx; edit: (fn: (fx: ColorFx) => void, history?: boolean) => void }) {
  const fx = { ...NEUTRAL_FX, ...fx0 };
  const e = (fn: (fx: ColorFx) => void) => edit(fn, false);
  return (
    <>
      <div className="section">
        <div className="section-title">Color</div>
        <div className="chips">
          {COLOR_PRESETS.map((pr) => <button key={pr.label} className="chip" onClick={() => edit((f) => Object.assign(f, pr.fx))}>{pr.label}</button>)}
        </div>
        <LutPicker value={fx.lut} mix={fx.lutMix ?? 1}
          onChange={(ref) => edit((f) => { if (ref) f.lut = ref; else { delete f.lut; delete f.lutMix; } })}
          onMix={(v) => e((f) => void (f.lutMix = v >= 0.995 ? undefined : v))} />
        <Row label="Brightness"><Slider value={fx.brightness} min={-0.5} max={0.5} onChange={(v) => e((f) => void (f.brightness = v))} neutral={0} /></Row>
        <Row label="Contrast"><Slider value={fx.contrast} min={0.3} max={2} onChange={(v) => e((f) => void (f.contrast = v))} neutral={1} /></Row>
        <Row label="Saturation"><Slider value={fx.saturation} min={0} max={2.5} onChange={(v) => e((f) => void (f.saturation = v))} neutral={1} /></Row>
        <Row label="Vignette"><Slider value={fx.vignette} min={0} max={1} onChange={(v) => e((f) => void (f.vignette = v))} neutral={0} /></Row>
        <button className="ghost small apply-all" title="Every clip on every video track gets this color" onClick={() => update((p) => { const col = { brightness: fx.brightness, contrast: fx.contrast, saturation: fx.saturation, vignette: fx.vignette, lut: fx.lut, lutMix: fx.lutMix }; p.clips.forEach((c) => (c.fx = { ...c.fx, ...col })); p.vclips.forEach((v) => (v.fx = { ...NEUTRAL_FX, ...v.fx, ...col })); })}>Apply color to all clips</button>
      </div>
      <div className="section">
        <div className="section-title">Effects · whole clip</div>
        <Row label="Blur"><Slider value={fx.blur ?? 0} min={0} max={60} step={1} onChange={(v) => e((f) => void (f.blur = v))} fmt={(v) => (v ? `${v}` : 'off')} neutral={0} /></Row>
        <Row label="Pixelate"><Slider value={fx.pixelate ?? 0} min={0} max={100} step={1} onChange={(v) => e((f) => void (f.pixelate = v < 2 ? 0 : v))} fmt={(v) => (v >= 2 ? `${v}` : 'off')} neutral={0} /></Row>
        <p className="hint">To blur only part of the frame, use <b>FX</b> in the timeline toolbar and draw the area.</p>
      </div>
    </>
  );
}

const FONTS = [
  { v: 'Helvetica Neue, Arial, sans-serif', label: 'Sans' },
  { v: 'system-ui, sans-serif', label: 'System' },
  { v: 'Georgia, serif', label: 'Serif' },
  { v: 'Impact, Haettenschweiler, sans-serif', label: 'Impact' },
  { v: 'Courier New, monospace', label: 'Mono' },
  { v: 'Avenir Next, Segoe UI, sans-serif', label: 'Modern' },
  { v: 'Futura, Century Gothic, sans-serif', label: 'Geometric' },
];

function TextPanel({ item, project }: { item: TextItem; project: Project }) {
  const e = (fn: (o: TextItem) => void) => editOverlay<TextItem>(item.id, fn);
  const st = (k: keyof TextStyle, v: any) => e((o) => void ((o.style as any)[k] = v));
  const s = item.style;
  const n = project.overlays.filter((o) => o.type === 'text').length;
  return (
    <>
      <div className="panel-head"><span>Title</span></div>
      <div className="section">
        <textarea value={item.text} rows={3} onFocus={beginTx} onBlur={endTx} onChange={(ev) => update((p) => void ((p.overlays.find((o) => o.id === item.id) as TextItem).text = ev.target.value), { history: false })} />
        <Row label="Font">
          <select value={s.fontFamily} onChange={(ev) => st('fontFamily', ev.target.value)}>
            {FONTS.map((f) => <option key={f.v} value={f.v}>{f.label}</option>)}
          </select>
        </Row>
        <Row label="Size"><Slider value={s.fontSize} min={12} max={240} step={1} onChange={(v) => st('fontSize', v)} fmt={(v) => `${v}`} /></Row>
        <Row label="Style">
          <span className="pair">
            <Seg value={s.bold ? 'b' : 'n'} options={[{ v: 'b', label: <b>B</b>, title: 'Bold' }, { v: 'n', label: 'Regular' }]} onChange={(v) => st('bold', v === 'b')} />
            <button className={`ghost icon small ${s.italic ? 'active' : ''}`} onClick={() => st('italic', !s.italic)} title="Italic"><i>I</i></button>
          </span>
        </Row>
        <Row label="Align">
          <Seg value={s.align} options={[{ v: 'left', label: 'L' }, { v: 'center', label: 'C' }, { v: 'right', label: 'R' }]} onChange={(v) => st('align', v)} />
        </Row>
        <Row label="Color"><ColorPick value={s.color} onChange={(v) => st('color', v)} /></Row>
        <Row label="Outline">
          <span className="pair"><Color value={s.outlineColor} onChange={(v) => st('outlineColor', v)} /><Slider value={s.outlineWidth} min={0} max={12} step={0.5} onChange={(v) => st('outlineWidth', v)} fmt={(v) => `${v}`} /></span>
        </Row>
        <Row label="Box">
          <span className="pair"><Color value={s.bgColor} onChange={(v) => st('bgColor', v)} /><Slider value={s.bgOpacity} min={0} max={1} onChange={(v) => st('bgOpacity', v)} fmt={(v) => `${Math.round(v * 100)}%`} /></span>
        </Row>
        <Row label="Shadow"><input type="checkbox" checked={s.shadow} onChange={(ev) => st('shadow', ev.target.checked)} /></Row>
        <Row label="Width"><Slider value={s.maxWidth} min={0.2} max={1} onChange={(v) => st('maxWidth', v)} fmt={(v) => `${Math.round(v * 100)}%`} /></Row>
        <Row label="Position">
          <span className="chips tight">
            <button className="chip" onClick={() => e((o) => { o.y = 0.12; })}>Top</button>
            <button className="chip" onClick={() => e((o) => { o.x = 0.5; o.y = 0.5; })}>Center</button>
            <button className="chip" onClick={() => e((o) => { o.y = 0.88; })}>Bottom</button>
          </span>
        </Row>
      </div>
      <div className="section">
        <div className="section-title">Timing</div>
        <Timing start={item.start} duration={item.duration} onStart={(v) => e((o) => void (o.start = v))} onDuration={(v) => e((o) => void (o.duration = v))} />
        <Fades fi={item.fadeIn} fo={item.fadeOut} max={item.duration} onIn={(v) => e((o) => void (o.fadeIn = v))} onOut={(v) => e((o) => void (o.fadeOut = v))} />
      </div>
      {n > 1 && (
        <div className="section">
          <button className="ghost small apply-all" onClick={() => update((p) => p.overlays.forEach((o) => { if (o.type === 'text') { o.style = { ...s }; o.x = item.x; o.y = item.y; } }))}>
            Apply style & position to all {n} titles
          </button>
        </div>
      )}
    </>
  );
}

function LayerPanel({ item, project }: { item: LayerClip; project: Project }) {
  const m = project.media.find((x) => x.id === item.mediaId);
  const e = (fn: (o: LayerClip) => void, history = true) => update((p) => fn(p.vclips.find((c) => c.id === item.id)!), { history });
  const ar = m && m.width && m.height ? m.width / m.height : 16 / 9;
  const par = project.settings.width / project.settings.height;
  return (
    <>
      <div className="panel-head"><span title={m?.path}>{m?.name ?? 'Clip'} · Video {item.track}</span></div>
      <div className="section">
        <div className="meta">{m?.kind === 'video' ? `${m.width}×${m.height} · ${m.fps}fps · ${m.vcodec}` : m?.kind} · {fmtSec(item.duration)}</div>
        {m?.kind === 'video' && (
          <Row label="In"><TC value={item.in} max={item.in + item.duration - 0.01} onChange={(v) => e((o) => { const out = o.in + o.duration; o.in = Math.max(0, Math.min(v, out - 0.01)); o.duration = out - o.in; })} /></Row>
        )}
        <Row label={m?.kind === 'image' ? 'Duration' : 'Out'}>
          {m?.kind === 'image'
            ? <TC value={item.duration} min={0.01} onChange={(v) => e((o) => void (o.duration = v))} />
            : <TC value={item.in + item.duration} min={item.in + 0.01} max={m?.duration} onChange={(v) => e((o) => void (o.duration = Math.max(0.01, Math.min(v, m?.duration ?? 1e6) - o.in)))} />}
        </Row>
        <Row label="Start"><TC value={item.start} onChange={(v) => e((o) => void (o.start = Math.max(0, v)))} /></Row>
      </div>
      <div className="section">
        <div className="section-title">Position</div>
        <Row label="Size"><Slider value={item.scale} min={0.05} max={2} onChange={(v) => e((o) => void (o.scale = v), false)} fmt={(v) => `${Math.round(v * 100)}%`} /></Row>
        <Row label="Opacity"><Slider value={item.opacity} min={0} max={1} onChange={(v) => e((o) => void (o.opacity = v), false)} fmt={(v) => `${Math.round(v * 100)}%`} neutral={1} /></Row>
        <Row label="Frame">
          <span className="chips tight">
            <button className="chip" title="Fit the frame" onClick={() => e((o) => { o.x = 0.5; o.y = 0.5; o.scale = ar >= par ? 1 : ar / par; })}>Fit</button>
            <button className="chip" title="Fill the frame" onClick={() => e((o) => { o.x = 0.5; o.y = 0.5; o.scale = ar >= par ? ar / par : 1; })}>Fill</button>
            <button className="chip" title="Picture in picture" onClick={() => e((o) => { o.scale = 0.33; o.x = 0.79; o.y = 0.5 + 0.29 - (0.33 * par) / ar / 2; })}>PiP</button>
          </span>
        </Row>
      </div>
      <ClipSound owner={item} project={project} edit={(fn, h) => e(fn as (o: LayerClip) => void, h)} />
      <div className="section">
        <div className="section-title">Transitions</div>
        <Fades fi={item.fadeIn} fo={item.fadeOut} max={item.duration} onIn={(v) => e((o) => void (o.fadeIn = v), false)} onOut={(v) => e((o) => void (o.fadeOut = v), false)} />
        <p className="hint">Tip: right-click the start or end of a clip in the timeline.</p>
      </div>
      <ColorSections fx={item.fx} edit={(fn, h) => e((o) => { o.fx = { ...NEUTRAL_FX, ...o.fx }; fn(o.fx); }, h)} />
    </>
  );
}

function ImagePanel({ item }: { item: ImageItem }) {
  const e = (fn: (o: ImageItem) => void) => editOverlay<ImageItem>(item.id, fn);
  return (
    <>
      <div className="panel-head"><span>Graphic</span></div>
      <div className="section">
        <Row label="Size"><Slider value={item.scale} min={0.02} max={1.5} onChange={(v) => e((o) => void (o.scale = v))} fmt={(v) => `${Math.round(v * 100)}%`} /></Row>
        <Row label="Opacity"><Slider value={item.opacity} min={0} max={1} onChange={(v) => e((o) => void (o.opacity = v))} fmt={(v) => `${Math.round(v * 100)}%`} neutral={1} /></Row>
        <Row label="Position">
          <span className="chips tight">
            {[['↖', 0.12, 0.12], ['↗', 0.88, 0.12], ['•', 0.5, 0.5], ['↙', 0.12, 0.88], ['↘', 0.88, 0.88]].map(([l, x, y]) => (
              <button key={l as string} className="chip" onClick={() => e((o) => { o.x = x as number; o.y = y as number; })}>{l}</button>
            ))}
          </span>
        </Row>
      </div>
      <div className="section">
        <div className="section-title">Timing</div>
        <Timing start={item.start} duration={item.duration} onStart={(v) => e((o) => void (o.start = v))} onDuration={(v) => e((o) => void (o.duration = v))} />
        <Fades fi={item.fadeIn} fo={item.fadeOut} max={item.duration} onIn={(v) => e((o) => void (o.fadeIn = v))} onOut={(v) => e((o) => void (o.fadeOut = v))} />
      </div>
    </>
  );
}

function BlurPanel({ item }: { item: BlurItem }) {
  const e = (fn: (o: BlurItem) => void) => editOverlay<BlurItem>(item.id, fn);
  const tool = useStore((s) => s.tool);
  return (
    <>
      <div className="panel-head"><span>Blur region</span></div>
      <div className="section">
        <Row label="Draw">
          <Seg value={tool} options={[
            { v: 'select', label: <Icon name="cursor" size={14} />, title: 'Move shapes' },
            { v: 'rect', label: <Icon name="rect" size={14} />, title: 'Rectangle' },
            { v: 'ellipse', label: <Icon name="ellipse" size={14} />, title: 'Ellipse' },
            { v: 'lasso', label: <Icon name="lasso" size={14} />, title: 'Freehand' },
          ]} onChange={(v) => setState({ tool: v })} />
        </Row>
        <Row label="Effect">
          <Seg value={item.mode} options={[{ v: 'blur', label: 'Blur' }, { v: 'pixelate', label: 'Pixelate' }]} onChange={(v) => e((o) => { o.mode = v; o.strength = v === 'blur' ? 24 : 28; })} />
        </Row>
        <Row label="Intensity"><Slider value={item.strength} min={2} max={item.mode === 'blur' ? 80 : 120} step={1} onChange={(v) => e((o) => void (o.strength = v))} fmt={(v) => `${v}`} /></Row>
        {item.mode === 'blur' && <Row label="Feather"><Slider value={item.feather} min={0} max={60} step={1} onChange={(v) => e((o) => void (o.feather = v))} fmt={(v) => `${v}`} /></Row>}
        <Row label="Invert"><input type="checkbox" checked={item.invert} onChange={(ev) => e((o) => void (o.invert = ev.target.checked))} /></Row>
      </div>
      <div className="section">
        <div className="section-title">Shapes ({item.shapes.length})</div>
        {!item.shapes.length && <p className="hint">Draw on the preview to mark the area.</p>}
        {item.shapes.map((s, i) => (
          <div key={i} className="shape-row">
            <Icon name={s.kind === 'path' ? 'lasso' : s.kind} size={14} /> {s.kind === 'path' ? 'Freehand' : s.kind === 'rect' ? 'Rectangle' : 'Ellipse'}
            <button className="ghost icon small" onClick={() => e((o) => void o.shapes.splice(i, 1))} title="Remove"><Icon name="x" size={12} /></button>
          </div>
        ))}
      </div>
      <div className="section">
        <div className="section-title">Timing</div>
        <Timing start={item.start} duration={item.duration} onStart={(v) => e((o) => void (o.start = v))} onDuration={(v) => e((o) => void (o.duration = v))} />
      </div>
    </>
  );
}

const HANDLE_OPTS = [0, 1, 2, 5, 10, 20, 30];
/** AAF handles for one sound: the export's default, or its own; shows how much spare sound the file really has. */
function HandleRow({ value, inPt, outPt, srcDur, onChange }: { value?: number; inPt: number; outPt: number; srcDur?: number; onChange: (v: number | undefined) => void }) {
  const before = Math.max(0, inPt);
  const after = srcDur ? Math.max(0, srcDur - outPt) : undefined;
  const f = (v: number) => (v >= 10 ? `${Math.round(v)}s` : `${v.toFixed(1)}s`);
  return (
    <Row label="AAF handles">
      <span className="pair">
        <select value={value === undefined ? '' : String(value)} onChange={(ev) => onChange(ev.target.value === '' ? undefined : Number(ev.target.value))}
          title="Extra sound kept before and after this clip in an AAF export, for the mix">
          <option value="">Export default</option>
          {[...new Set([...HANDLE_OPTS, ...(value !== undefined ? [value] : [])])].sort((a, b) => a - b).map((h) => <option key={h} value={h}>{h === 0 ? 'None' : `${h}s`}</option>)}
        </select>
        <span className="dim small" title="Spare sound in the file before / after the used part">{f(before)} · {after === undefined ? '?' : f(after)} spare</span>
      </span>
    </Row>
  );
}

/** Channels: what the source is (mono / stereo) and how it plays. */
function ChannelsRow({ item, m, onChange }: { item: AudioItem; m?: MediaInfo; onChange: (c: ChanMode) => void }) {
  const ch = m?.channels ?? 0;
  const st = ch >= 2;
  const opts: [ChanMode, string][] = st
    ? [['st', 'Stereo'], ['L', 'Left → both'], ['R', 'Right → both'], ['mix', 'Mono mix L+R']]
    : [['st', 'Both sides'], ['onlyL', 'Left only'], ['onlyR', 'Right only']];
  return (
    <Row label="Channels">
      <span className="pair">
        <span className={`ch-badge ${st ? 'st' : 'mono'}`} title={ch ? `${ch} channel${ch > 1 ? 's' : ''} in the file` : 'Channels unknown (re-open the project to read them)'}>{st ? 'ST' : 'M'}</span>
        <select value={item.chan ?? 'st'} onChange={(ev) => onChange(ev.target.value as ChanMode)} title={st ? 'Dual-mono camera sound? Put the good mic on both sides.' : 'A mono recording plays on both sides by default.'}>
          {opts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </span>
    </Row>
  );
}

function AudioPanel({ item, project }: { item: AudioItem; project: Project }) {
  const m = project.media.find((x) => x.id === item.mediaId);
  const e = (fn: (o: AudioItem) => void) => editAudio(item.id, fn);
  return (
    <>
      <div className="panel-head"><span title={m?.path}>{m?.name ?? 'Audio'}</span></div>
      <div className="section">
        {item.link && (
          <div className="linked-note">
            <Icon name="link" size={13} /> Sound of a video clip{item.lk && (Math.abs(item.lk.off) > 0.01 || Math.abs(item.lk.endOff) > 0.01) ? ` · ${item.lk.off < -0.01 ? `starts ${(-item.lk.off).toFixed(2)}s early (J)` : ''}${item.lk.off < -0.01 && item.lk.endOff > 0.01 ? ', ' : ''}${item.lk.endOff > 0.01 ? `runs ${item.lk.endOff.toFixed(2)}s over (L)` : ''}` : ''}
            <button className="ghost small" style={{ marginLeft: 'auto' }} title="Make it an independent audio clip" onClick={() => e((o) => { delete o.link; delete o.lk; })}>Unlink</button>
          </div>
        )}
        <SyncNote a={item} fps={project.settings.fps} />
        <Row label="Volume">
          <span className="pair">
            <button className={`ghost icon small ${item.muted ? 'active' : ''}`} onClick={() => e((o) => void (o.muted = !o.muted))} title="Mute"><Icon name={item.muted ? 'mute' : 'volume'} size={14} /></button>
            <Slider value={item.volume} min={0} max={2} onChange={(v) => e((o) => void (o.volume = v))} fmt={(v) => `${Math.round(v * 100)}%`} neutral={1} />
          </span>
        </Row>
        <ChannelsRow item={item} m={m} onChange={(c) => e((o) => { if (c === 'st') delete o.chan; else o.chan = c; })} />
        <HandleRow value={item.handle} inPt={item.in} outPt={item.in + item.duration} srcDur={m?.duration} onChange={(v) => e((o) => { if (v === undefined) delete o.handle; else o.handle = v; })} />
        <Timing start={item.start} duration={item.duration} onStart={(v) => e((o) => void (o.start = v))} onDuration={(v) => e((o) => void (o.duration = Math.min(v, (m?.duration ?? 1e6) - o.in)))} />
        <Fades fi={item.fadeIn} fo={item.fadeOut} max={item.duration} onIn={(v) => e((o) => void (o.fadeIn = v))} onOut={(v) => e((o) => void (o.fadeOut = v))} />
      </div>
    </>
  );
}

const GRAIN_PRESETS = [
  { label: 'Fine 35mm', amount: 0.16, size: 0.8 },
  { label: 'Medium', amount: 0.26, size: 1.2 },
  { label: '16mm', amount: 0.38, size: 1.8 },
  { label: 'Heavy', amount: 0.55, size: 2.4 },
];

function GrainPanel({ item, project }: { item: GrainItem; project: Project }) {
  const e = (fn: (o: GrainItem) => void, h = true) => update((p) => fn(p.overlays.find((c) => c.id === item.id) as GrainItem), { history: h });
  return (
    <>
      <div className="panel-head"><span>Film grain</span></div>
      <div className="section">
        <div className="chips">
          {GRAIN_PRESETS.map((g) => (
            <button key={g.label} className={`chip ${Math.abs(item.amount - g.amount) < 1e-3 && Math.abs(item.size - g.size) < 1e-3 ? 'on' : ''}`} onClick={() => e((o) => { o.amount = g.amount; o.size = g.size; })}>{g.label}</button>
          ))}
        </div>
        <Row label="Amount"><Slider value={item.amount} min={0} max={1} onChange={(v) => e((o) => void (o.amount = v), false)} fmt={(v) => `${Math.round(v * 100)}%`} neutral={0.25} /></Row>
        <Row label="Size"><Slider value={item.size} min={0.5} max={3} step={0.05} onChange={(v) => e((o) => void (o.size = v), false)} fmt={(v) => v.toFixed(2)} neutral={1} /></Row>
        <p className="hint">Organic grain that changes every frame. It sits mostly in the mid-tones, so blacks and whites stay clean, and it goes under titles and graphics. Judge it at 100% — a small preview hides fine grain.</p>
      </div>
      <div className="section">
        <div className="section-title">Timing</div>
        <Timing start={item.start} duration={item.duration} onStart={(v) => e((o) => void (o.start = v))} onDuration={(v) => e((o) => void (o.duration = v))} />
        <button className="ghost small apply-all" onClick={() => e((o) => { o.start = 0; o.duration = Math.max(1, totalDuration(project)); })}>Cover the whole video</button>
      </div>
    </>
  );
}

type AnyItem = { id: string; volume?: number; muted?: boolean; fadeIn: number; fadeOut: number };

function findItem(p: Project, s: SelItem): AnyItem | undefined {
  const list = (s.kind === 'clip' ? p.clips : s.kind === 'vclip' ? p.vclips : s.kind === 'overlay' ? p.overlays : p.audio) as AnyItem[];
  return list.find((x) => x.id === s.id);
}

function itemLen(p: Project, s: SelItem, o: AnyItem) {
  if (s.kind === 'clip') return clipDur(o as unknown as VideoClip);
  if (s.kind === 'vclip') return layerEnd(o as unknown as LayerClip) - (o as unknown as LayerClip).start;
  return (o as unknown as { duration: number }).duration;
}

/** Several items selected on the timeline: edit what they have in common, all at once. */
function MultiPanel({ items, project }: { items: SelItem[]; project: Project }) {
  const found = items.map((s) => ({ s, o: findItem(project, s) })).filter((x): x is { s: SelItem; o: AnyItem } => !!x.o);
  const hasSound = (x: { s: SelItem; o: AnyItem }) => {
    if (x.s.kind === 'audio') return true;
    if (x.s.kind === 'overlay' || (x.o as unknown as VideoClip).detached) return false;
    const m = project.media.find((mm) => mm.id === (x.o as unknown as VideoClip).mediaId);
    return !!m && m.kind === 'video' && m.hasAudio;
  };
  const sound = found.filter(hasSound);
  // clips whose sound lives on the Audio track: edit that linked item
  for (const x of found) {
    if (!(x.o as unknown as VideoClip).detached) continue;
    for (const a of project.audio) if (a.link === x.o.id && !sound.some((y) => y.o.id === a.id)) sound.push({ s: { kind: 'audio', id: a.id }, o: a });
  }
  const clips = found.filter((x) => x.s.kind === 'clip' || x.s.kind === 'vclip');
  const count = (k: SelItem['kind']) => found.filter((x) => x.s.kind === k).length;
  const parts = [
    [count('clip'), 'clip', 'clips'],
    [count('vclip'), 'upper-track clip', 'upper-track clips'],
    [count('overlay'), 'title/graphic/FX', 'titles/graphics/FX'],
    [found.filter((x) => x.s.kind === 'audio' && !(x.o as unknown as AudioItem).link).length, 'audio clip', 'audio clips'],
    [found.filter((x) => x.s.kind === 'audio' && (x.o as unknown as AudioItem).link).length, 'linked sound', 'linked sounds'],
  ].filter(([n]) => n) as [number, string, string][];

  const bulk = (targets: { s: SelItem }[], fn: (o: AnyItem, s: SelItem, p: Project) => void, history = true) =>
    update((p) => {
      for (const { s } of targets) {
        const o = findItem(p, s);
        if (o) fn(o, s, p);
      }
    }, { history });

  const vol = sound.length ? sound[0].o.volume ?? 1 : 1;
  const allMuted = sound.length > 0 && sound.every((x) => x.o.muted);
  const fi = found[0]?.o.fadeIn ?? 0;
  const fo = found[0]?.o.fadeOut ?? 0;

  return (
    <>
      <div className="panel-head"><span>{selCount()} items selected</span></div>
      <div className="section">
        <div className="meta">{parts.map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(' · ')}</div>
        <p className="hint">Changes here apply to every selected item. ⇧/⌘-click or drag a box on empty timeline space to change the selection.</p>
      </div>
      {sound.length > 0 && (
        <div className="section">
          <div className="section-title">Audio · {sound.length} with sound</div>
          <Row label="Volume">
            <span className="pair">
              <button className={`ghost icon small ${allMuted ? 'active' : ''}`} onClick={() => bulk(sound, (o) => void (o.muted = !allMuted))} title={allMuted ? 'Unmute all' : 'Mute all'}><Icon name={allMuted ? 'mute' : 'volume'} size={14} /></button>
              <Slider value={vol} min={0} max={2} onChange={(v) => bulk(sound, (o) => void (o.volume = v), false)} fmt={(v) => `${Math.round(v * 100)}%`} neutral={1} />
            </span>
          </Row>
          <div className="chips">
            {[0.25, 0.5, 0.75, 1].map((v) => (
              <button key={v} className="chip" onClick={() => bulk(sound, (o) => { o.volume = v; o.muted = false; })}>{Math.round(v * 100)}%</button>
            ))}
            <button className="chip" onClick={() => bulk(sound, (o) => void (o.volume = Math.max(0, (o.volume ?? 1) * 0.708)))} title="Make each one 3 dB quieter, keeping their balance">−3 dB</button>
            <button className="chip" onClick={() => bulk(sound, (o) => void (o.volume = Math.min(2, (o.volume ?? 1) * 1.413)))} title="Make each one 3 dB louder, keeping their balance">+3 dB</button>
          </div>
        </div>
      )}
      <div className="section">
        <div className="section-title">Fades</div>
        <Row label="Fade in"><Slider value={fi} min={0} max={5} step={0.05} onChange={(v) => bulk(found, (o, s, p) => void (o.fadeIn = Math.min(v, itemLen(p, s, o))), false)} fmt={(v) => `${v.toFixed(2)}s`} neutral={0} /></Row>
        <Row label="Fade out"><Slider value={fo} min={0} max={5} step={0.05} onChange={(v) => bulk(found, (o, s, p) => void (o.fadeOut = Math.min(v, itemLen(p, s, o))), false)} fmt={(v) => `${v.toFixed(2)}s`} neutral={0} /></Row>
      </div>
      {clips.length > 0 && (
        <div className="section">
          <div className="section-title">Color · {clips.length} {clips.length === 1 ? 'clip' : 'clips'}</div>
          <div className="chips">
            {COLOR_PRESETS.map((pr) => <button key={pr.label} className="chip" onClick={() => bulk(clips, (o) => { const c = o as unknown as LayerClip; c.fx = { ...NEUTRAL_FX, ...c.fx, ...pr.fx }; })}>{pr.label}</button>)}
          </div>
          {(() => {
            const fxs = clips.map((it) => (it.o as unknown as LayerClip).fx);
            const same = fxs.every((f) => f?.lut === fxs[0]?.lut) ? fxs[0]?.lut : undefined;
            return (
              <LutPicker value={same} mix={fxs[0]?.lutMix ?? 1}
                onChange={(ref) => bulk(clips, (o) => { const c = o as unknown as LayerClip; c.fx = { ...NEUTRAL_FX, ...c.fx }; if (ref) c.fx.lut = ref; else { delete c.fx.lut; delete c.fx.lutMix; } })}
                onMix={(v) => bulk(clips, (o) => { const c = o as unknown as LayerClip; if (c.fx?.lut) c.fx.lutMix = v >= 0.995 ? undefined : v; }, false)} />
            );
          })()}
        </div>
      )}
      <div className="section">
        <button className="danger small" onClick={() => deleteSelection()}><Icon name="trash" size={14} /> Delete {found.length} items</button>
      </div>
    </>
  );
}

/** The cat that visits now and then — it never touches the timeline. */
export function CatToggle() {
  const [on, setOn] = useState(catVisitsOn());
  return (
    <label className="cat-toggle">
      <input type="checkbox" checked={on} onChange={(e) => { setCatVisits(e.target.checked); setOn(e.target.checked); }} />
      <span>Cat visits · it peeks in now and then and never touches your timeline.</span>
    </label>
  );
}
