import { useEffect, useRef, useState } from 'react';
import type { Project } from '../../shared/types';
import { mediaUrl, useStore } from '../lib/store';
import { findMedia } from '../lib/offline';
import { shuttleLabel } from './Preview';
import { armMediaDrag, justDragged } from '../lib/mdrag';
import { clearPoster, closeSource, insertSource, setPosterFromSource, lastPos, setSrcMark, srcEl, srcFps, srcRange, srcStep, srcToggle } from '../lib/source';
import { fmtTime } from '../lib/timeline';
import { Icon } from './Icon';
import { addMarkerAtSource, goToMarker } from '../lib/markers';

/**
 * Monitor showing one media file (double-click in Media): play it, mark In/Out,
 * then drag the picture to the timeline (only the marked part goes there).
 */
/**
 * The parts of a file used anywhere in the timeline (Video 1, upper tracks, sound that isn't just a clip's own),
 * merged, with how many times each bit is used.
 */
function usedSpans(p: Project, id: string) {
  const r: [number, number][] = [];
  for (const c of p.clips) if (c.mediaId === id) r.push([c.in, c.out]);
  for (const v of p.vclips) if (v.mediaId === id) r.push([v.in, v.in + v.duration]);
  for (const a of p.audio) if (a.mediaId === id && !a.link) r.push([a.in, a.in + a.duration]);
  // sweep: split where the count changes
  const ev = r.flatMap(([a, b]) => [[a, 1], [b, -1]] as [number, number][]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: { in: number; out: number; n: number }[] = [];
  let n = 0, at = 0;
  for (const [t, d] of ev) {
    if (n > 0 && t > at + 1e-6) {
      const last = out[out.length - 1];
      if (last && last.n === n && Math.abs(last.out - at) < 1e-6) last.out = t;
      else out.push({ in: at, out: t, n });
    }
    n += d; at = t;
  }
  return out;
}

export function SourceView({ id }: { id: string }) {
  const m = useStore((s) => s.project.media.find((x) => x.id === id));
  const mk = useStore((s) => s.srcMarks[id]);
  const used = useStore((s) => s.srcUsed);
  const uses = useStore((s) => s.project); // every part of this file the timeline uses (blue)
  const spans = usedSpans(uses, id);
  const rate = useStore((s) => s.srcRate);
  const off = useStore((s) => !!s.offline[id]);
  const vref = useRef<HTMLVideoElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [dur, setDur] = useState(m?.duration ?? 0);
  const [drag, setDrag] = useState<null | 'scrub' | 'in' | 'out'>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [hov, setHov] = useState<string | null>(null); // marker under the pointer: its little card

  useEffect(() => {
    const el = vref.current!;
    srcEl.el = el;
    let raf = 0;
    const loop = () => {
      const r = srcRange(id);
      if (r && !el.paused && el.currentTime >= r.out) {
        el.pause(); // play stops at the Out mark
        el.currentTime = r.out;
      }
      setT(el.currentTime);
      setPlaying(!el.paused);
      if (el.readyState >= 1) lastPos.set(id, el.currentTime); // not before the file is loaded (would overwrite the start position)
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      el.pause();
      if (srcEl.el === el) srcEl.el = null;
    };
  }, [id]);

  if (!m) return null;
  const fps = srcFps();
  const D = dur || m.duration || 1;
  const r = srcRange(id);
  const a = mk?.in;
  const b = mk?.out;

  const tAt = (clientX: number) => {
    const rc = barRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(D, ((clientX - rc.left) / rc.width) * D));
  };
  /** ⌘ held: land exactly on the nearest marker (or In / Out) within a few pixels. */
  const snapT = (x: number, e: React.PointerEvent) => {
    if (!(e.metaKey || e.ctrlKey)) return x;
    const w = barRef.current?.getBoundingClientRect().width || 1;
    const pts = [...(m.markers ?? []).map((k) => k.t), ...(mk?.in !== undefined ? [mk.in] : []), ...(mk?.out !== undefined ? [mk.out] : [])];
    let best = x, bd = 14;
    for (const p of pts) {
      const d = (Math.abs(p - x) / D) * w;
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  };
  const barDown = (e: React.PointerEvent) => {
    const what = ((e.target as HTMLElement).dataset.h as 'in' | 'out' | undefined) ?? 'scrub';
    e.currentTarget.setPointerCapture(e.pointerId);
    vref.current!.pause();
    setDrag(what);
    if (what === 'scrub') vref.current!.currentTime = snapT(tAt(e.clientX), e);
  };
  const barMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const x = snapT(tAt(e.clientX), e);
    vref.current!.currentTime = x;
    if (drag !== 'scrub') setSrcMark(drag); // dragging a mark handle moves the mark (and shows that frame)
  };

  return (
    <div className="source-view">
      <div className="src-head">
        <span className="src-title"><Icon name={m.kind === 'audio' ? 'music' : 'film'} size={13} /> Source · {m.name}</span>
        <button className="ghost small" onClick={closeSource} title="Show the timeline again (Esc)"><Icon name="x" size={12} /> Back to timeline</button>
      </div>
      <div
        className="src-stage"
        onPointerDown={(e) => armMediaDrag(e, m, r, () => [id], () => vref.current?.pause())}
        onClick={() => !justDragged() && srcToggle()}
        onContextMenu={(e) => {
          if (m.kind === 'image') return;
          e.preventDefault();
          vref.current?.pause();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        title="Drag onto the timeline to add the marked part · click to play/pause · right-click: use this frame as the thumbnail"
      >
        {rate !== 0 && <div className="shuttle-badge">{shuttleLabel(rate)}</div>}
        {off && (
          <div className="src-offline" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
            <b>Media offline</b>
            <span title={m.path}>{m.path}</span>
            <button className="ghost small" onClick={() => findMedia([id])}><Icon name="folderopen" size={13} /> Find media…</button>
          </div>
        )}
        <video
          ref={vref}
          src={mediaUrl(m.previewPath ?? m.path)}
          preload="auto"
          playsInline
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            setDur(el.duration || m.duration);
            el.currentTime = lastPos.get(id) ?? mk?.in ?? 0;
          }}
          style={m.kind === 'audio' && m.waveform ? { backgroundImage: `url("${mediaUrl(m.waveform)}")` } : undefined}
          className={m.kind === 'audio' ? 'audio' : ''}
        />
      </div>
      {menu && (
        <>
          <div className="pop-shield" onPointerDown={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }} />
          <div className="pop-menu fake-menu src-menu" style={{ left: menu.x, top: menu.y }}>
            <button onClick={() => { setMenu(null); addMarkerAtSource(); }}><Icon name="marker" size={13} /> Add marker here <kbd>M</kbd></button>
            {m.kind === 'video' && <button onClick={() => { setMenu(null); setPosterFromSource(id); }}><Icon name="image" size={13} /> Set as thumbnail</button>}
            {m.kind === 'video' && m.posterPath && <button onClick={() => { setMenu(null); clearPoster(id); }}><Icon name="x" size={12} /> Reset thumbnail</button>}
          </div>
        </>
      )}
      <div className="src-bar" ref={barRef} onPointerDown={barDown} onPointerMove={barMove} onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)}>
        {spans.map((u, k) => (
          <div key={k} className={`src-used ${u.n > 1 ? 'multi' : ''}`} style={{ left: `${(u.in / D) * 100}%`, width: `${Math.max(0.3, ((u.out - u.in) / D) * 100)}%` }} />
        ))}
        {used && <div className="src-used this" style={{ left: `${(used.in / D) * 100}%`, width: `${((used.out - used.in) / D) * 100}%` }} />}
        {r && <div className="src-range" style={{ left: `${(r.in / D) * 100}%`, width: `${((r.out - r.in) / D) * 100}%` }} />}
        {a !== undefined && <div className="src-h in" data-h="in" style={{ left: `${(a / D) * 100}%` }} title="In — drag to move" />}
        {b !== undefined && <div className="src-h out" data-h="out" style={{ left: `${(b / D) * 100}%` }} title="Out — drag to move" />}
        {m.markers?.map((k) => (
          <div
            key={k.id}
            className={`src-marker mk-${k.color ?? 'red'}`}
            style={{ left: `${(k.t / D) * 100}%` }}
            onPointerEnter={() => setHov(k.id)}
            onPointerLeave={() => setHov((h) => (h === k.id ? null : h))}
            onPointerDown={(e) => {
              e.stopPropagation();
              goToMarker(id, k.t);
            }}
          />
        ))}
        {(() => {
          const k = hov && !drag ? m.markers?.find((x) => x.id === hov) : undefined;
          if (!k) return null;
          const here = Math.abs(k.t - t) < 0.5 / fps;
          return (
            <div className={`src-mk-card mk-${k.color ?? 'red'}`} style={{ left: `${(k.t / D) * 100}%` }}>
              <i />
              <b>{fmtTime(k.t, fps)}</b>
              {k.note ? <span>{k.note}</span> : <em>no note</em>}
              {!here && <kbd>click · go</kbd>}
            </div>
          );
        })()}
        <div className="src-ph" style={{ left: `${(t / D) * 100}%` }} />
      </div>
      <div className="src-io-row">
        {r ? (
          <span className="src-io" title="⌥X clears In/Out">
            <span><b>In</b> {fmtTime(r.in, fps)}</span>
            <span><b>Out</b> {fmtTime(r.out, fps)}</span>
            <span className="dur"><b>Duration</b> {fmtTime(r.out - r.in, fps)}</span>
            <button className="ghost icon small" onClick={() => setSrcMark('clear')} title="Clear In/Out (⌥X)"><Icon name="x" size={11} /></button>
          </span>
        ) : (
          <span className="src-io dim">Mark In (I) and Out (O)</span>
        )}
      </div>
      <div className="src-controls">
        <span className="tc">
          {fmtTime(t, fps)}
          <span className="tc-of" title="Length of the clip"> / {fmtTime(D, fps)}</span>
        </span>
        <div className="transport-btns">
          <button className="ghost icon" onClick={() => setSrcMark('in')} title="Mark In (I)"><Icon name="markin" /></button>
          <button className="ghost icon" onClick={() => srcStep(-1)} title="Previous frame (←)"><Icon name="back" /></button>
          <button className="play" onClick={srcToggle} title="Play/Pause (Space)"><Icon name={playing ? 'pause' : 'play'} size={18} /></button>
          <button className="ghost icon" onClick={() => srcStep(1)} title="Next frame (→)"><Icon name="fwd" /></button>
          <button className="ghost icon" onClick={() => setSrcMark('out')} title="Mark Out (O)"><Icon name="markout" /></button>
          <button className="ghost icon" onClick={() => addMarkerAtSource()} title="Add marker (M) · [ and ] jump between markers"><Icon name="marker" /></button>
        </div>
        <div className="src-right">
          <button className="ghost small" onClick={insertSource} title={m.kind === 'video' ? 'Add the marked part to the end of the timeline' : 'Add the marked part at the playhead'}><Icon name="plus" size={12} /> Add</button>
        </div>
      </div>
    </div>
  );
}
