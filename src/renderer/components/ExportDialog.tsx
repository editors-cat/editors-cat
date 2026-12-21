import { useEffect, useMemo, useRef, useState } from 'react';
import type { Codec, EncoderCaps, ExportKind, ExportProgress, ImageFormat, Quality } from '../../shared/types';
import { engine } from '../lib/engine';
import { markedRange } from '../lib/actions';
import { AAF_HANDLES, aafJob, losslessEligible, prepareAafJob, prepareJob } from '../lib/exporter';
import { trackExport } from '../lib/tracker';
import { api, getState, playhead, setState, toast, useStore } from '../lib/store';
import { checkOffline, timelineOffline } from '../lib/offline';
import { fmtTime, totalDuration } from '../lib/timeline';
import { Icon } from './Icon';
import { CatBubble, ExportCat, PixelCat } from './Cat';
import { pick, QUIPS } from '../lib/cat';

type Phase = { k: 'setup' } | { k: 'running'; stage: string; p: number; fps?: number; speed?: string; eta?: number; jobId?: string } | { k: 'done'; path: string; seconds: number; encoder?: string } | { k: 'error'; msg: string };

const ENC_LABEL: Record<string, string> = {
  h264_videotoolbox: 'Apple VideoToolbox (GPU)', hevc_videotoolbox: 'Apple VideoToolbox (GPU)', prores_videotoolbox: 'Apple VideoToolbox (GPU)',
  h264_nvenc: 'NVIDIA NVENC (GPU)', hevc_nvenc: 'NVIDIA NVENC (GPU)', h264_qsv: 'Intel Quick Sync (GPU)', hevc_qsv: 'Intel Quick Sync (GPU)',
  h264_amf: 'AMD AMF (GPU)', hevc_amf: 'AMD AMF (GPU)', libx264: 'x264 (CPU)', libx265: 'x265 (CPU)', prores_ks: 'ProRes (CPU)',
};

/** Loudness targets for delivery (integrated LUFS / true-peak ceiling). */
const LOUDNESS = [
  { k: 'off', label: 'Off', i: 0, tp: 0, hint: 'Levels stay as mixed (a limiter only catches peaks).' },
  { k: 'stream', label: '−14 LUFS', i: -14, tp: -1, hint: 'Recommended for posting: YouTube, Spotify, Facebook, Instagram, TikTok all play around −14 LUFS.' },
  { k: 'loud', label: '−12 LUFS', i: -12, tp: -1, hint: 'A bit louder for Reels / TikTok on phones. Platforms that normalize will turn it down a little.' },
  { k: 'podcast', label: '−16 LUFS', i: -16, tp: -1.5, hint: 'Apple Podcasts / Apple Music, speech-heavy video.' },
  { k: 'tv', label: '−23 LUFS', i: -23, tp: -1, hint: 'TV broadcast (EBU R128).' },
] as const;
type LoudKey = (typeof LOUDNESS)[number]['k'];
const EDGE_FADES = [0, 0.1, 0.5, 1];

function fmtTc(t: number) {
  const m = Math.floor(t / 60);
  return `${m}:${(t % 60).toFixed(2).padStart(5, '0')}`;
}

function fmtDur(t: number) {
  if (t < 60) return `${t.toFixed(1)}s`;
  const m = Math.floor(t / 60);
  return `${m}:${String(Math.round(t % 60)).padStart(2, '0')} min`;
}

function fmtEta(s?: number) {
  if (s === undefined || !isFinite(s)) return '';
  if (s < 60) return `${Math.ceil(s)}s left`;
  return `${Math.floor(s / 60)}m ${Math.ceil(s % 60)}s left`;
}

/** What can come out of an export (more to come: sound only, …). */
const KINDS: { k: ExportKind; label: string; icon: string; desc: string }[] = [
  { k: 'video', label: 'Video', icon: 'film', desc: 'MP4 / MOV with sound' },
  { k: 'gif', label: 'Animated GIF', icon: 'image', desc: 'Short loop, no sound' },
  { k: 'frame', label: 'Still frame', icon: 'rect', desc: 'One picture at the playhead' },
  { k: 'sequence', label: 'Image sequence', icon: 'grid', desc: 'Numbered PNG / JPEG / TIFF files' },
  { k: 'aaf', label: 'AAF for the mix', icon: 'music', desc: 'Pro Tools · sound with handles' },
];

/** The export type: a drop-down, so it can grow. */
function KindPicker({ value, onChange }: { value: ExportKind; onChange: (k: ExportKind) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false));
    window.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc, true);
    return () => { window.removeEventListener('pointerdown', off, true); window.removeEventListener('keydown', esc, true); };
  }, [open]);
  const cur = KINDS.find((k) => k.k === value)!;
  return (
    <div className="xkind" ref={ref}>
      <span className="xkind-label">Export as</span>
      <button className={`xkind-btn ${open ? 'open' : ''}`} onClick={() => setOpen(!open)}>
        <Icon name={cur.icon as any} size={15} />
        <span className="xkind-name">{cur.label}</span>
        <span className="xkind-desc">{cur.desc}</span>
        <svg className="xkind-caret" width="10" height="10" viewBox="0 0 10 10"><path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className="xkind-menu">
          {KINDS.map((k) => (
            <button key={k.k} className={k.k === value ? 'on' : ''} onClick={() => { onChange(k.k); setOpen(false); }}>
              <Icon name={k.icon as any} size={15} />
              <span><b>{k.label}</b><small>{k.desc}</small></span>
              {k.k === value && <span className="xkind-check">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
const IMG_EXT: Record<ImageFormat, string> = { png: 'png', jpg: 'jpg', tiff: 'tif' };
const GIF_W = [320, 480, 640, 800, 1080];
const GIF_FPS = [10, 12, 15, 20, 25];
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
const stored = <T extends string>(k: string, ok: readonly T[], def: T): T => {
  const v = localStorage.getItem(k) as T | null;
  return v && ok.includes(v) ? v : def;
};

/** A titled block of rows. */
function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="xgroup">
      <div className="xgroup-title">{title}</div>
      {children}
    </div>
  );
}
function XRow({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="xrow"><span className="xrow-label">{label}</span><span className="xrow-ctl">{children}</span></div>;
}

export function ExportDialog() {
  const project = useStore((s) => s.project);
  const projectPath = useStore((s) => s.projectPath);
  const [caps, setCaps] = useState<EncoderCaps | null>(null);
  const [kind, setKind] = useState<ExportKind>(() => stored('exportKind', ['video', 'gif', 'frame', 'sequence', 'aaf'] as const, 'video'));
  const [codec, setCodec] = useState<Codec>('h264');
  const [quality, setQuality] = useState<Quality>('high');
  const [res, setRes] = useState<number>(project.settings.height);
  const [hardware, setHardware] = useState(true);
  const [imgFmt, setImgFmt] = useState<ImageFormat>(() => stored('exportImage', ['png', 'jpg', 'tiff'] as const, 'png'));
  const [gifW, setGifW] = useState(() => Number(localStorage.getItem('exportGifW')) || 640);
  const [gifFps, setGifFps] = useState(() => Number(localStorage.getItem('exportGifFps')) || 15);
  const [gifLoop, setGifLoop] = useState(true);
  const [handle, setHandle] = useState(() => { const v = localStorage.getItem('exportHandle'); return v !== null && AAF_HANDLES.includes(Number(v)) ? Number(v) : 2; });
  const usesLuts = project.clips.some((c) => c.fx.lut) || project.vclips.some((v) => v.fx?.lut) || !!project.look?.lut;
  const [luts, setLuts] = useState(true);
  const lossEl = useMemo(() => losslessEligible(project), [project]);
  const [lossless, setLossless] = useState(lossEl.ok);
  const [phase, setPhase] = useState<Phase>({ k: 'setup' });
  const range = useMemo(() => markedRange(project), [project]);
  const [useRange, setUseRange] = useState(!!range);
  const [edgeFade, setEdgeFade] = useState(range ? 0.1 : 0);
  const [loud, setLoud] = useState<LoudKey>(() => (localStorage.getItem('exportLoudness') as LoudKey) || 'off');
  const [outPath, setOutPath] = useState('');
  const [doneQuip] = useState(() => pick(QUIPS.done));
  const [frameT] = useState(() => playhead.get().time);
  const s = project.settings;
  const fullTotal = totalDuration(project);
  const isVideo = kind === 'video';
  const ranged = useRange && !!range && kind !== 'frame';
  const total = kind === 'frame' ? 1 / s.fps : ranged ? range!.end - range!.start : fullTotal;
  const ext = kind === 'video' ? (codec === 'prores' ? 'mov' : 'mp4') : kind === 'gif' ? 'gif' : kind === 'frame' ? IMG_EXT[imgFmt] : kind === 'aaf' ? 'aaf' : '';

  // destination: last used folder, a name that doesn't overwrite anything (a sequence goes into its own folder)
  const picked = useRef(false);
  const withExt = (p: string) => p.replace(/\.(mp4|mov|gif|png|jpg|tif|aaf)$/i, '') + (ext ? `.${ext}` : '');
  useEffect(() => {
    if (picked.current && outPath) return setOutPath(withExt(outPath));
    const name = baseName();
    const tail = kind === 'frame' ? ` ${fmtTime(frameT, s.fps).replace(/:/g, '-')}` : kind === 'sequence' ? ' frames' : ranged ? ' (part)' : '';
    api.suggestOutput(name + tail + (ext ? `.${ext}` : ''), localStorage.getItem('exportDir') || undefined).then(setOutPath);
  }, [ext, ranged, kind]);
  function baseName() {
    const tl = (project.timelines?.length ?? 0) > 1 ? project.timelines!.find((t) => t.id === project.activeTimeline)?.name : undefined;
    return (projectPath?.split(/[\\/]/).pop()?.replace(/\.mep$/, '') || 'Export') + (tl ? ` - ${tl.replace(/[\\/:*?"<>|]/g, '-')}` : '');
  }
  const pickOut = async () => {
    const r = await api.chooseOutput(outPath.split(/[\\/]/).pop() || `Export${ext ? `.${ext}` : ''}`, ext || 'folder', outPath || undefined);
    if (!r) return;
    picked.current = true;
    setOutPath(withExt(r));
  };
  const dirOf = (p: string) => p.replace(/[\\/][^\\/]*$/, '');

  useEffect(() => {
    api.caps().then(setCaps);
    engine.pause();
  }, []);

  useEffect(() => api.on('export:progress', (p: ExportProgress) => {
    setPhase((ph) => (ph.k === 'running' ? { ...ph, stage: p.stage, p: p.progress, fps: p.fps, speed: p.speed, eta: p.eta, jobId: p.jobId } : ph));
  }), []);

  const resOptions = [...new Set([s.height, 2160, 1440, 1080, 720, 480])].filter((h) => h <= Math.max(2160, s.height)).sort((a, b) => b - a);
  const outH = kind === 'gif' ? even((gifW * s.height) / s.width) : even(res);
  const outW = kind === 'gif' ? even(gifW) : even((s.width * (res / s.height)));
  const encoder = caps ? (hardware ? caps[codec][0] : caps[codec].find((e) => e.startsWith('lib') || e === 'prores_ks')) : undefined;
  const audioFx = loud !== 'off' || edgeFade > 0;
  const useLossless = isVideo && lossless && lossEl.ok && !audioFx && (luts || !usesLuts);

  const grainAmt = Math.max(0, ...project.overlays.map((o) => (o.type === 'grain' ? o.amount : 0)));
  const grainBoost = grainAmt > 0 ? Math.min(3, 1.5 + grainAmt * 4) : 1;
  const estMB = useMemo(() => {
    if (useLossless || !isVideo) return null;
    const base = { high: 22, balanced: 12, small: 6 }[quality];
    const mbps = codec === 'prores' ? (quality === 'small' ? 100 : 180) * ((outW * outH) / (1920 * 1080)) : base * ((outW * outH) / (1920 * 1080)) * Math.pow(s.fps / 30, 0.7) * (codec === 'hevc' ? 0.65 : 1) * grainBoost;
    return Math.round(((mbps + 0.256) * total) / 8);
  }, [quality, codec, outW, outH, total, useLossless, grainBoost, isVideo]);

  const start = async () => {
    if (!project.clips.length && !project.overlays.length && !project.audio.length && !project.vclips.length) return;
    const out = outPath;
    if (!out) return;
    await checkOffline();
    const off = timelineOffline();
    if (off.length) {
      setState({ exportOpen: false });
      toast(`${off.length === 1 ? `“${off[0].name}” is` : `${off.length} files are`} offline. Find ${off.length === 1 ? 'it' : 'them'} first (right-click a red clip → Find media…), then export.`, 'error');
      return;
    }
    localStorage.setItem('exportDir', dirOf(out));
    localStorage.setItem('exportKind', kind);
    if (isVideo) localStorage.setItem('exportLoudness', loud);
    if (kind === 'frame' || kind === 'sequence') localStorage.setItem('exportImage', imgFmt);
    if (kind === 'aaf') localStorage.setItem('exportHandle', String(handle));
    if (kind === 'gif') {
      localStorage.setItem('exportGifW', String(gifW));
      localStorage.setItem('exportGifFps', String(gifFps));
    }
    const L = LOUDNESS.find((x) => x.k === loud)!;
    setPhase({ k: 'running', stage: 'Preparing', p: 0 });
    try {
      const frameRange = { start: Math.min(frameT, Math.max(0, fullTotal - 1 / s.fps)), end: Math.min(fullTotal, frameT + 1 / s.fps) };
      const opts = {
        outPath: out, width: useLossless ? s.width : outW, height: useLossless ? s.height : outH, fps: s.fps, codec, quality, hardware, lossless: useLossless,
        range: kind === 'frame' ? frameRange : ranged ? range : null,
        edgeFade: isVideo ? edgeFade : 0, loudness: isVideo && loud !== 'off' ? { i: L.i, tp: L.tp } : null,
        noLuts: usesLuts && !luts, kind, image: imgFmt, gif: { fps: gifFps, loop: gifLoop },
      };
      const job = kind === 'aaf'
        ? await prepareAafJob(getState().project, { outPath: out, range: ranged ? range : null, handle, name: baseName() + (ranged ? ' (part)' : '') })
        : await prepareJob(getState().project, opts, (stage, p) => setPhase({ k: 'running', stage, p: p ?? 0 }));
      setPhase({ k: 'running', stage: 'Encoding', p: 0, jobId: job.jobId });
      const r = await api.startExport(job);
      if (r.ok) {
        trackExport();
        setPhase({ k: 'done', path: out, seconds: r.seconds, encoder: r.encoder });
      }
      else setPhase(r.error === 'Cancelled' ? { k: 'setup' } : { k: 'error', msg: r.error || 'Export failed' });
    } catch (e: any) {
      setPhase({ k: 'error', msg: e.message || String(e) });
    }
  };

  const close = () => phase.k !== 'running' && setState({ exportOpen: false });
  const frames = Math.max(1, Math.round(total * s.fps));
  const aafInfo = useMemo(() => {
    if (kind !== 'aaf') return null;
    const j = aafJob(project, { range: ranged ? range : null, handle, name: '' });
    const n = j.tracks.reduce((a, t) => a + t.events.reduce((b, e) => b + (e.srcChannels >= 2 && (e.chan ?? 'st') === 'st' ? 2 : 1), 0), 0);
    const mono = j.tracks.reduce((a, t) => a + (t.events.some((e) => e.srcChannels >= 2 && (e.chan ?? 'st') === 'st' || e.chan === 'onlyL' || e.chan === 'onlyR') ? 2 : 1), 0);
    const own = j.tracks.some((t) => t.events.some((e) => Math.abs(e.handle - handle) > 1e-6));
    return { tracks: mono, files: n, own };
  }, [kind, project, ranged, range, handle]);
  const summary = kind === 'aaf'
    ? `${aafInfo?.tracks ?? 0} mono tracks · ${aafInfo?.files ?? 0} WAV files · 48 kHz 24-bit · ${fmtDur(total)}`
    : kind === 'video'
    ? `${useLossless ? `${s.width}×${s.height} · stream copy` : `${outW}×${outH} · ${s.fps} fps`} · ${fmtDur(total)}${estMB !== null ? ` · ≈${estMB >= 1000 ? `${(estMB / 1000).toFixed(1)} GB` : `${estMB} MB`}` : ''}`
    : kind === 'gif' ? `${outW}×${outH} · ${gifFps} fps · ${fmtDur(total)} · ${Math.max(1, Math.round(total * gifFps))} frames`
    : kind === 'frame' ? `${outW}×${outH} · ${imgFmt.toUpperCase()} · ${fmtTime(frameT, s.fps)}`
    : `${outW}×${outH} · ${frames} ${imgFmt.toUpperCase()} files`;
  const imgSeg = (
    <span className="seg">
      {(['png', 'jpg', 'tiff'] as ImageFormat[]).map((f) => <button key={f} className={imgFmt === f ? 'on' : ''} onClick={() => setImgFmt(f)}>{f === 'png' ? 'PNG' : f === 'jpg' ? 'JPEG' : 'TIFF'}</button>)}
    </span>
  );
  const resSel = (
    <select value={res} onChange={(e) => setRes(Number(e.target.value))}>
      {resOptions.map((h) => <option key={h} value={h}>{even((s.width * h) / s.height)}×{h}{h === s.height ? ' · project' : ''}</option>)}
    </select>
  );

  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal export">
        <div className="modal-head">
          <span>Export</span>
          {phase.k !== 'running' && <button className="ghost icon small" onClick={close}><Icon name="x" size={14} /></button>}
        </div>

        {phase.k === 'setup' && (
          <>
            <KindPicker value={kind} onChange={setKind} />

            <div className="xbody">
              {isVideo && lossEl.ok && (
                <label className="lossless">
                  <input type="checkbox" checked={lossless} onChange={(e) => setLossless(e.target.checked)} />
                  <span>
                    <b>Lossless join</b> — no re-encoding, original quality, seconds instead of minutes.
                    <small>Cuts snap to the nearest keyframe.</small>
                  </span>
                </label>
              )}

              {isVideo && (
                <Group title="Format">
                  <fieldset disabled={useLossless}>
                    <XRow label="Codec">
                      <span className="seg">
                        {(['h264', 'hevc', 'prores'] as Codec[]).map((c) => (
                          <button key={c} className={codec === c ? 'on' : ''} onClick={() => setCodec(c)} disabled={!!caps && !caps[c].length}>{c === 'h264' ? 'H.264' : c === 'hevc' ? 'HEVC' : 'ProRes'}</button>
                        ))}
                      </span>
                    </XRow>
                    <XRow label="Resolution">{resSel}</XRow>
                    <XRow label="Quality">
                      <span className="seg">
                        {(['high', 'balanced', 'small'] as Quality[]).map((q) => <button key={q} className={quality === q ? 'on' : ''} onClick={() => setQuality(q)}>{q === 'high' ? 'High' : q === 'balanced' ? 'Balanced' : 'Small'}</button>)}
                      </span>
                    </XRow>
                    <XRow label="Encoder">
                      <label className="xcheck"><input type="checkbox" checked={hardware} onChange={(e) => setHardware(e.target.checked)} /> GPU <span className="dim">· {encoder ? ENC_LABEL[encoder] || encoder : 'detecting…'}</span></label>
                    </XRow>
                  </fieldset>
                </Group>
              )}

              {kind === 'gif' && (
                <Group title="Format">
                  <XRow label="Width">
                    <span className="seg">{GIF_W.map((w) => <button key={w} className={gifW === w ? 'on' : ''} onClick={() => setGifW(w)}>{w}</button>)}</span>
                  </XRow>
                  <XRow label="Frame rate">
                    <span className="seg">{GIF_FPS.map((f) => <button key={f} className={gifFps === f ? 'on' : ''} onClick={() => setGifFps(f)}>{f}</button>)}</span>
                  </XRow>
                  <XRow label="Loop">
                    <span className="seg">
                      <button className={gifLoop ? 'on' : ''} onClick={() => setGifLoop(true)}>Forever</button>
                      <button className={!gifLoop ? 'on' : ''} onClick={() => setGifLoop(false)}>Once</button>
                    </span>
                  </XRow>
                </Group>
              )}

              {(kind === 'frame' || kind === 'sequence') && (
                <Group title="Format">
                  <XRow label="File type">{imgSeg}</XRow>
                  <XRow label="Resolution">{resSel}</XRow>
                </Group>
              )}

              <Group title={kind === 'frame' ? 'Frame' : 'Range'}>
                {kind === 'frame' ? (
                  <XRow label="At"><span className="xmono">{fmtTime(frameT, s.fps)}</span><span className="dim"> · playhead</span></XRow>
                ) : (
                  <XRow label="Part">
                    <span className="seg">
                      <button className={!useRange ? 'on' : ''} onClick={() => setUseRange(false)}>Whole timeline</button>
                      <button className={useRange ? 'on' : ''} disabled={!range} onClick={() => { setUseRange(true); if (!edgeFade) setEdgeFade(0.1); }}
                        title={range ? undefined : 'Set In (I) and Out (O) on the timeline first'}>
                        In–Out{range ? ` · ${fmtTc(range.start)} – ${fmtTc(range.end)}` : ''}
                      </button>
                    </span>
                  </XRow>
                )}
              </Group>

              {isVideo && !useLossless && (
                <Group title="Sound">
                  <XRow label="Edges">
                    <span className="seg">
                      {EDGE_FADES.map((d) => <button key={d} className={edgeFade === d ? 'on' : ''} onClick={() => setEdgeFade(d)}>{d === 0 ? 'Off' : `${d}s fade`}</button>)}
                    </span>
                  </XRow>
                  <XRow label="Loudness">
                    <span className="seg wrap">
                      {LOUDNESS.map((l) => <button key={l.k} className={loud === l.k ? 'on' : ''} onClick={() => setLoud(l.k)}>{l.label}</button>)}
                    </span>
                  </XRow>
                  {loud !== 'off' && <p className="hint tight">{LOUDNESS.find((l) => l.k === loud)!.hint}</p>}
                </Group>
              )}

              {kind === 'aaf' && (
                <Group title="Sound">
                  <XRow label="Handles">
                    <span className="seg">
                      {AAF_HANDLES.map((h) => <button key={h} className={handle === h ? 'on' : ''} onClick={() => setHandle(h)}>{h === 0 ? 'None' : `${h}s`}</button>)}
                    </span>
                  </XRow>
                  <p className="hint tight">
                    Extra sound before and after every clip, so the mixer can open up cuts and fades. Each sound can have its own in the Inspector{aafInfo?.own ? ' (some do)' : ''}.
                    Media is embedded as WAV: one file opens in Pro Tools (Import Session Data) or Media Composer. Stereo comes as two mono tracks, L above R.
                  </p>
                </Group>
              )}

              {usesLuts && kind !== 'aaf' && (
                <Group title="Color">
                  <XRow label="LUTs">
                    <label className="xcheck"><input type="checkbox" checked={luts} onChange={(e) => setLuts(e.target.checked)} /> Apply <span className="dim">· clip LUTs and timeline look</span></label>
                  </XRow>
                </Group>
              )}

              <Group title="Save to">
                <div className="dest">
                  <span className="dest-path" title={outPath}>{outPath ? outPath.split(/[\\/]/).slice(-2).join(' / ') : '…'}</span>
                  <button className="ghost small" onClick={pickOut}><Icon name="folderopen" size={13} /> Change…</button>
                </div>
                {kind === 'sequence' && <p className="hint tight">A new folder with numbered files ({outPath.split(/[\\/]/).pop()}_000000.{IMG_EXT[imgFmt]} …).</p>}
              </Group>

              {isVideo && lossless && lossEl.ok && audioFx && <p className="hint">Lossless join is off: sound fades and loudness need the audio re-encoded.</p>}
              {isVideo && !lossEl.ok && project.clips.length > 1 && <p className="hint">Re-encoding: {lossEl.reason?.toLowerCase()}.</p>}
              {isVideo && grainBoost > 1 && codec !== 'prores' && <p className="hint">Film grain: bitrate raised ×{grainBoost.toFixed(1)} so the grain survives compression.</p>}
              {kind === 'gif' && total > 30 && <p className="hint warn">A {Math.round(total)}s GIF gets big — set In/Out for a short part.</p>}
            </div>
            <div className="modal-foot">
              <span className="dim xsum">{summary}</span>
              <button className="primary" onClick={start} disabled={total <= 0 || !outPath}><Icon name="export" /> Export</button>
            </div>
          </>
        )}

        {phase.k === 'running' && (
          <div className="section progress-wrap">
            <ExportCat p={phase.p} stage={phase.stage} />
            <div className="progress-label"><span>{phase.stage}</span><span>{Math.round(phase.p * 100)}%</span></div>
            <div className="progress"><div style={{ width: `${phase.p * 100}%` }} /></div>
            <div className="progress-meta dim">{phase.fps ? `${Math.round(phase.fps)} fps` : ''}{phase.speed && phase.speed !== 'N/A' ? ` · ${phase.speed}` : ''}{phase.eta !== undefined ? ` · ${fmtEta(phase.eta)}` : ''}</div>
            <div className="modal-foot"><span /><button className="ghost" onClick={() => phase.jobId && api.cancelExport(phase.jobId)}>Cancel</button></div>
          </div>
        )}

        {phase.k === 'done' && (
          <div className="section done">
            <div className="done-cat"><CatBubble text={doneQuip} /><PixelCat pose="sit" scale={3} blink /></div>
            <div className="done-title">✓ Exported in {phase.seconds.toFixed(1)}s</div>
            <div className="dim">{phase.path}</div>
            <div className="dim small">{phase.encoder && (ENC_LABEL[phase.encoder] || phase.encoder)}{phase.seconds > 0 ? ` · ${(total / phase.seconds).toFixed(1)}× realtime` : ''}</div>
            <div className="modal-foot">
              <button className="ghost" onClick={() => api.reveal(phase.path)}>Show in {api.platform === 'darwin' ? 'Finder' : 'Explorer'}</button>
              <button className="primary" onClick={close}>Done</button>
            </div>
          </div>
        )}

        {phase.k === 'error' && (
          <div className="section">
            <div className="done-cat small"><CatBubble text={QUIPS.error} /><PixelCat pose="sit" scale={2} blink /></div>
            <div className="error-title">Export failed</div>
            <pre className="error">{phase.msg}</pre>
            <div className="modal-foot"><span /><button className="ghost" onClick={() => setPhase({ k: 'setup' })}>Back</button></div>
          </div>
        )}
      </div>
    </div>
  );
}
