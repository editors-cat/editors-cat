import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { maskArea, type BlurItem, type BlurShape, type ImageItem, type LayerClip, type OverlayItem, type TextItem } from '../../shared/types';
import { engine } from '../lib/engine';
import { getBitmap, imageBox, layoutText, shapePath, type Box } from '../lib/raster';
import { beginTx, endTx, getState, playhead, setState, update, usePlayhead, useStore, type Tool } from '../lib/store';
import { clipAt, fmtTime, layerBox, layersAt, overlayOrder, totalDuration, trackOffset } from '../lib/timeline';
import { cancelTracking, clearTrack, trackBlur } from '../lib/actions';
import { Icon } from './Icon';
import { SourceView } from './SourceView';
import { timelinesOf } from '../lib/timelines';

const measureCtx = document.createElement('canvas').getContext('2d')!;

type Drag =
  | { kind: 'move'; id: string; ox: number; oy: number; x0: number; y0: number }
  | { kind: 'scale'; id: string; cx: number; cy: number; d0: number; v0: number }
  | { kind: 'shape'; id: string; index: number; x0: number; y0: number; pts0: number[] }
  | { kind: 'draw'; id: string; shape: BlurShape };

export function Preview() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const settings = useStore((s) => s.project.settings);
  const project = useStore((s) => s.project);
  const selection = useStore((s) => s.selection);
  const tool = useStore((s) => s.tool);
  const playing = usePlayhead((p) => p.playing);
  const time = usePlayhead((p) => (p.playing ? -1 : p.time));
  const [drag, setDrag] = useState<Drag | null>(null);
  const [draft, setDraft] = useState<BlurShape | null>(null);
  const source = useStore((s) => s.source);
  const peek = useStore((s) => s.peek);

  useEffect(() => {
    if (canvasRef.current) engine.attach(canvasRef.current);
  }, []);

  useLayoutEffect(() => {
    const el = wrapRef.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const ar = settings.width / settings.height;
      let w = r.width;
      let h = w / ar;
      if (h > r.height) {
        h = r.height;
        w = h * ar;
      }
      setSize({ w: Math.floor(w), h: Math.floor(h) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [settings.width, settings.height]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !size.w) return;
    const dpr = window.devicePixelRatio || 1;
    const k = Math.min(1, settings.width / (size.w * dpr));
    c.width = Math.round(size.w * dpr * k);
    c.height = Math.round(size.h * dpr * k);
    engine.requestRender();
  }, [size, settings.width]);

  const sel = selection?.kind === 'overlay' ? project.overlays.find((o) => o.id === selection.id) : undefined;
  // tracked blur: shapes are shown/edited where they are at the current frame
  const [odx, ody] = sel?.type === 'blur' && time >= 0 ? trackOffset(sel, time) : [0, 0];
  const shifted = (sh: BlurShape): BlurShape => ({ ...sh, pts: sh.pts.map((v, i) => v + (i % 2 ? ody : odx)) });

  // boxes of visible overlays in display px
  const boxes = useMemo(() => {
    if (time < 0 || !size.w) return [] as { item: OverlayItem | LayerClip; box: Box }[];
    const W = size.w;
    const H = size.h;
    const { imageLayers, textLayers } = overlayOrder(project);
    const out: { item: OverlayItem | LayerClip; box: Box }[] = [];
    for (const v of layersAt(project, time)) out.push({ item: v, box: layerBox(v, project.media.find((m) => m.id === v.mediaId), W, H) });
    const active = (o: OverlayItem) => time >= o.start && time < o.start + o.duration;
    for (const L of imageLayers)
      for (const o of L) {
        if (!active(o) || o.type !== 'image') continue;
        const m = project.media.find((x) => x.id === o.mediaId);
        const b = m && getBitmap(m);
        if (b) out.push({ item: o, box: imageBox(o, b, W, H) });
      }
    for (const L of textLayers)
      for (const o of L) if (active(o) && o.type === 'text') out.push({ item: o, box: layoutText(measureCtx, o, W, H).box });
    return out;
  }, [project, time, size]);

  const toNorm = (e: React.PointerEvent) => {
    const r = (e.currentTarget as SVGElement).getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };

  const inside = (b: Box, x: number, y: number) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (playing) engine.pause();
    const n = toNorm(e);
    const px = n.x * size.w;
    const py = n.y * size.h;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);

    // drawing a blur shape
    if (sel?.type === 'blur' && tool !== 'select') {
      const shape: BlurShape = tool === 'lasso' ? { kind: 'path', pts: [n.x, n.y] } : { kind: tool === 'rect' ? 'rect' : 'ellipse', pts: [n.x, n.y, n.x, n.y] };
      setDraft(shape);
      setDrag({ kind: 'draw', id: sel.id, shape });
      return;
    }
    // moving a blur shape
    if (sel?.type === 'blur') {
      for (let i = sel.shapes.length - 1; i >= 0; i--) {
        const p2 = new Path2D();
        shapePath(p2, shifted(sel.shapes[i]), size.w, size.h);
        if (measureCtx.isPointInPath(p2, px, py)) {
          beginTx();
          setDrag({ kind: 'shape', id: sel.id, index: i, x0: n.x, y0: n.y, pts0: sel.shapes[i].pts.slice() });
          return;
        }
      }
    }
    // scale handle
    const selBox = boxes.find((b) => b.item.id === selection?.id);
    if (selBox && Math.hypot(px - (selBox.box.x + selBox.box.w), py - (selBox.box.y + selBox.box.h)) < 10) {
      const it = selBox.item as TextItem | ImageItem | LayerClip;
      const cx = it.x * size.w;
      const cy = it.y * size.h;
      beginTx();
      setDrag({ kind: 'scale', id: it.id, cx, cy, d0: Math.hypot(px - cx, py - cy), v0: 'type' in it && it.type === 'text' ? it.style.fontSize : it.scale });
      return;
    }
    // hit-test overlays (topmost first)
    const hit = [...boxes].reverse().find((b) => inside(b.box, px, py));
    if (hit) {
      const it = hit.item as TextItem | ImageItem | LayerClip;
      setState({ selection: { kind: 'type' in it ? 'overlay' : 'vclip', id: it.id } });
      beginTx();
      setDrag({ kind: 'move', id: it.id, ox: it.x, oy: it.y, x0: n.x, y0: n.y });
      return;
    }
    const c = clipAt(getState().project, playhead.get().time);
    setState({ selection: c ? { kind: 'clip', id: c.clip.id } : null });
  };

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    const n = toNorm(e);
    const cl = (v: number) => Math.max(0, Math.min(1, v));
    if (drag.kind === 'draw') {
      const s = drag.shape;
      if (s.kind === 'path') {
        const lx = s.pts[s.pts.length - 2];
        const ly = s.pts[s.pts.length - 1];
        if (Math.hypot((n.x - lx) * size.w, (n.y - ly) * size.h) > 3) s.pts.push(cl(n.x), cl(n.y));
      } else {
        s.pts[2] = cl(n.x);
        s.pts[3] = cl(n.y);
        if (e.shiftKey) {
          const dx = (s.pts[2] - s.pts[0]) * size.w;
          const dy = (s.pts[3] - s.pts[1]) * size.h;
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          s.pts[2] = s.pts[0] + (Math.sign(dx) * d) / size.w;
          s.pts[3] = s.pts[1] + (Math.sign(dy) * d) / size.h;
        }
      }
      setDraft({ ...s, pts: s.pts.slice() });
    } else if (drag.kind === 'move') {
      let x = drag.ox + (n.x - drag.x0);
      let y = drag.oy + (n.y - drag.y0);
      // snap to center lines
      if (Math.abs(x - 0.5) * size.w < 6) x = 0.5;
      if (Math.abs(y - 0.5) * size.h < 6) y = 0.5;
      update((p) => {
        const o = (p.overlays.find((q) => q.id === drag.id) ?? p.vclips.find((q) => q.id === drag.id)) as TextItem | ImageItem | LayerClip;
        o.x = x;
        o.y = y;
      });
    } else if (drag.kind === 'scale') {
      const r = (e.currentTarget as SVGElement).getBoundingClientRect();
      const d = Math.hypot(e.clientX - r.left - drag.cx, e.clientY - r.top - drag.cy);
      const f = Math.max(0.05, d / Math.max(1, drag.d0));
      update((p) => {
        const o = (p.overlays.find((q) => q.id === drag.id) ?? p.vclips.find((q) => q.id === drag.id)) as TextItem | ImageItem | LayerClip;
        if ('type' in o && o.type === 'text') o.style.fontSize = Math.max(8, Math.round(drag.v0 * f));
        else o.scale = Math.max(0.01, Math.min(3, drag.v0 * f));
      });
    } else if (drag.kind === 'shape') {
      const dx = n.x - drag.x0;
      const dy = n.y - drag.y0;
      update((p) => {
        const o = p.overlays.find((q) => q.id === drag.id) as BlurItem;
        o.shapes[drag.index].pts = drag.pts0.map((v, i) => (i % 2 ? v + dy : v + dx));
      });
    }
  };

  const onUp = () => {
    if (drag?.kind === 'draw' && draft) {
      const s = draft;
      const big = s.kind === 'path' ? s.pts.length >= 6 : Math.abs(s.pts[2] - s.pts[0]) * size.w > 4 && Math.abs(s.pts[3] - s.pts[1]) * size.h > 4;
      const base = { ...s, pts: s.pts.map((v, i) => v - (i % 2 ? ody : odx)) };
      if (big) update((p) => void (p.overlays.find((q) => q.id === drag.id) as BlurItem).shapes.push(base));
    } else if (drag) endTx();
    setDrag(null);
    setDraft(null);
  };

  const drawing = sel?.type === 'blur' && tool !== 'select';
  const selBox = boxes.find((b) => b.item.id === selection?.id);

  return (
    <section className="preview">
      <div className="preview-stage" ref={wrapRef}>
        <ShuttleBadge />
        <div className="canvas-wrap" style={{ width: size.w, height: size.h }}>
          <canvas ref={canvasRef} style={{ width: size.w, height: size.h }} />
          <FrameGuides w={size.w} h={size.h} />
          <svg
            className={`overlay-ui ${drawing ? 'drawing' : ''}`}
            width={size.w}
            height={size.h}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          >
            {sel?.type === 'blur' && !(playing && sel.track) && <BlurOutline item={sel} W={size.w} H={size.h} dx={odx} dy={ody} />}
            {draft && <ShapeSvg s={draft} W={size.w} H={size.h} cls="draft" />}
            {selBox && (
              <g>
                <rect className="sel-box" x={selBox.box.x} y={selBox.box.y} width={selBox.box.w} height={selBox.box.h} />
                <circle className="handle" cx={selBox.box.x + selBox.box.w} cy={selBox.box.y + selBox.box.h} r={5} />
              </g>
            )}
          </svg>
        </div>
      </div>
      {peek && (
        <div className={`trim-tag ${peek.edge}`}>{peek.edge === 'in' ? 'Trim start' : 'Trim end'} · {fmtTime(peek.src, settings.fps)}</div>
      )}
      {sel?.type === 'blur' && <BlurTools item={sel} />}
      <Transport />
      {source && <SourceView key={source} id={source} />}
    </section>
  );
}

/** Which timeline the monitor shows: beside the timecode, the dot lights up while it plays. */
function ProgramName({ playing }: { playing: boolean }) {
  const name = useStore((s) => {
    const { list, active } = timelinesOf(s.project);
    return list.find((t) => t.id === active)?.name ?? 'Timeline';
  });
  return (
    <span className="pv-title" title="The monitor shows this timeline">
      <span className={`pv-dot ${playing ? 'on' : ''}`} /> {/^timeline\b/i.test(name) ? name : `Timeline · ${name}`}
    </span>
  );
}

function ShapeSvg({ s, W, H, cls }: { s: BlurShape; W: number; H: number; cls: string }) {
  const p = s.pts;
  if (s.kind === 'rect')
    return <rect className={cls} x={Math.min(p[0], p[2]) * W} y={Math.min(p[1], p[3]) * H} width={Math.abs(p[2] - p[0]) * W} height={Math.abs(p[3] - p[1]) * H} />;
  if (s.kind === 'ellipse')
    return <ellipse className={cls} cx={((p[0] + p[2]) / 2) * W} cy={((p[1] + p[3]) / 2) * H} rx={(Math.abs(p[2] - p[0]) * W) / 2} ry={(Math.abs(p[3] - p[1]) * H) / 2} />;
  const pts = [];
  for (let i = 0; i < p.length; i += 2) pts.push(`${p[i] * W},${p[i + 1] * H}`);
  return <polygon className={cls} points={pts.join(' ')} />;
}

function BlurOutline({ item, W, H, dx, dy }: { item: BlurItem; W: number; H: number; dx: number; dy: number }) {
  // motion path of the shapes' center
  const path = useMemo(() => {
    const tr = item.track;
    if (!tr || !item.shapes.length) return '';
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
    for (const s of item.shapes)
      for (let i = 0; i < s.pts.length; i += 2) {
        x0 = Math.min(x0, s.pts[i]);
        x1 = Math.max(x1, s.pts[i]);
        y0 = Math.min(y0, s.pts[i + 1]);
        y1 = Math.max(y1, s.pts[i + 1]);
      }
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const pts: string[] = [];
    for (let i = 0; i < tr.d.length; i += 2) pts.push(`${((cx + tr.d[i]) * W).toFixed(1)},${((cy + tr.d[i + 1]) * H).toFixed(1)}`);
    return pts.join(' ');
  }, [item.track, item.shapes, W, H]);
  return (
    <g>
      {path && <polyline className="track-path" points={path} />}
      <g transform={`translate(${dx * W} ${dy * H})`}>
        {item.shapes.map((s, i) => (
          <ShapeSvg key={i} s={s} W={W} H={H} cls="blur-shape" />
        ))}
      </g>
    </g>
  );
}

function BlurTools({ item }: { item: BlurItem }) {
  const tool = useStore((s) => s.tool);
  const tracking = useStore((s) => s.tracking);
  const edit = (fn: (o: BlurItem) => void, history = true) => update((p) => fn(p.overlays.find((o) => o.id === item.id) as BlurItem), { history });
  const max = item.mode === 'blur' ? 80 : 120;
  const tools: { t: Tool; icon: string; label: string }[] = [
    { t: 'select', icon: 'cursor', label: 'Move shapes' },
    { t: 'rect', icon: 'rect', label: 'Rectangle' },
    { t: 'ellipse', icon: 'ellipse', label: 'Ellipse' },
    { t: 'lasso', icon: 'lasso', label: 'Freehand' },
  ];
  return (
    <div className="blur-tools">
      {tools.map((x) => (
        <button key={x.t} className={`ghost icon ${tool === x.t ? 'active' : ''}`} title={x.label} onClick={() => setState({ tool: x.t })}>
          <Icon name={x.icon} />
        </button>
      ))}
      <span className="tb-sep" />
      <span className="seg">
        <button className={item.mode === 'blur' ? 'on' : ''} onClick={() => edit((o) => { o.mode = 'blur'; o.strength = Math.min(o.strength, 80); })}>Blur</button>
        <button className={item.mode === 'pixelate' ? 'on' : ''} onClick={() => edit((o) => { o.mode = 'pixelate'; o.strength = Math.max(o.strength, 12); })}>Pixelate</button>
      </span>
      <span className="tb-sep" />
      <span className="tb-label">Intensity</span>
      <input
        type="range" min={2} max={max} step={1} value={item.strength} title="Intensity"
        onPointerDown={beginTx} onPointerUp={endTx}
        onChange={(e) => edit((o) => void (o.strength = Number(e.target.value)), false)}
      />
      <span className="tb-val">{item.strength}</span>
      {item.shapes.length > 0 && (
        <>
          <span className="tb-sep" />
          {tracking?.itemId === item.id ? (
            <>
              <span className="tb-label">Tracking {Math.round(tracking.progress * 100)}%</span>
              <button className="ghost icon" title="Stop tracking" onClick={cancelTracking}><Icon name="x" /></button>
            </>
          ) : (
            <>
              <button className="ghost" disabled={!!tracking} title="Follow the object under the mask through the clip (tracks forward and backward from the playhead)" onClick={() => trackBlur(item.id)}>
                <Icon name="target" /> {item.track ? 'Re-track' : 'Track'}
              </button>
              {item.track && <button className="ghost icon" title="Remove tracking" onClick={() => clearTrack(item.id)}><Icon name="x" /></button>}
            </>
          )}
        </>
      )}
      {!item.shapes.length && <span className="hint">Draw the area · Shift = square/circle</span>}
    </div>
  );
}

function Transport() {
  const time = usePlayhead((p) => p.time);
  const playing = usePlayhead((p) => p.playing);
  const project = useStore((s) => s.project);
  const total = totalDuration(project);
  const fps = project.settings.fps;
  return (
    <div className="transport">
      <span className="tr-left">
        <span className="tc">{fmtTime(time, fps)}</span>
        <ProgramName playing={playing} />
      </span>
      <div className="transport-btns">
        <button className="ghost icon" onClick={() => engine.seek(0)} title="Start (Home)"><Icon name="back" /></button>
        <button className="play" onClick={() => engine.toggle()} title="Play/Pause (Space)"><Icon name={playing ? 'pause' : 'play'} size={18} /></button>
        <button className="ghost icon" onClick={() => engine.seek(1e9)} title="End (End)"><Icon name="fwd" /></button>
      </div>
      <span className="tc dim">{fmtTime(total, fps)}</span>
    </div>
  );
}

/** Letterbox/pillarbox mask and safe-area guides over the monitor: plain divs, no per-frame work. */
function FrameGuides({ w, h }: { w: number; h: number }) {
  const mask = useStore((s) => s.project.settings.mask);
  const guides = useStore((s) => s.project.settings.guides);
  const W = useStore((s) => s.project.settings.width);
  const H = useStore((s) => s.project.settings.height);
  if (!mask && !guides) return null;
  const a = mask ? maskArea(W, H, mask.aspect) : null;
  const sx = w / W;
  const sy = h / H;
  const bar = (k: string, x: number, y: number, bw: number, bh: number) =>
    bw > 0 && bh > 0 ? <div key={k} className="mask-bar" style={{ left: x * sx, top: y * sy, width: bw * sx, height: bh * sy, opacity: mask!.opacity }} /> : null;
  return (
    <div className="frame-guides">
      {a && a.h < H && [bar('t', 0, 0, W, a.y), bar('b', 0, a.y + a.h, W, H - a.y - a.h)]}
      {a && a.w < W && [bar('l', 0, 0, a.x, H), bar('r', a.x + a.w, 0, W - a.x - a.w, H)]}
      {guides && (
        <>
          <div className="safe action" title="Action safe 93%" />
          <div className="safe title" title="Title safe 90%" />
          <div className="safe-cross" />
        </>
      )}
    </div>
  );
}

/** Speed/direction while shuttling with J/L (hidden at normal forward play). */
export function shuttleLabel(r: number) {
  const a = Math.abs(r);
  const arrow = r < 0 ? (a > 1 ? '◀◀' : '◀') : a > 1 ? '▶▶' : '▶';
  return `${arrow} ${a === 0.25 ? '¼' : a}×`;
}

function ShuttleBadge() {
  const r = usePlayhead((p) => (p.playing ? p.rate : 1));
  if (r === 1) return null;
  return <div className="shuttle-badge">{shuttleLabel(r)}</div>;
}
