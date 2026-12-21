import { useRef, useState } from 'react';
import { addImageOverlay, deleteMedia, importDialog } from '../lib/actions';
import { api, getState, mediaUrl, playhead, setState, update, useStore } from '../lib/store';
import { fmtDur } from '../lib/timeline';
import { openSource, srcRange } from '../lib/source';
import { armMediaDrag, useFolderOver } from '../lib/mdrag';
import type { MediaInfo } from '../../shared/types';
import { Icon } from './Icon';
import { findMedia, findMediaInFolder } from '../lib/offline';
import { FakeCutMenu } from './Settings';
import { deleteTimeline, duplicateTimeline, newTimeline, openTimeline, renameTimeline, timelineDuration, timelinesOf } from '../lib/timelines';
import type { TimelineEntry } from '../../shared/types';
import { deleteFolder, newFolder, openFolder, renameFolder } from '../lib/folders';

/** Folders of media: click to open (again to close), double-click the name to rename, drop media on one to file it. */
function Folders({ edit, setEdit }: { edit: string | null; setEdit: (id: string | null) => void }) {
  const folders = useStore((s) => s.project.folders);
  const media = useStore((s) => s.project.media);
  const open = useStore((s) => s.binFolder);
  const over = useFolderOver();
  if (!folders?.length) return null;
  return (
    <div className="tl-list folder-list">
      {folders.map((f) => (
        <div key={f.id} className={`tl-row folder ${f.id === open ? 'on' : ''} ${over === f.id ? 'drop' : ''}`}
          onClick={() => openFolder(f.id === open ? null : f.id)} title={f.id === open ? 'Click to go back to all media' : 'Click to open · drop media here to file it'}
          data-drop-folder={f.id}>
          <Icon name={f.id === open ? 'folderopen' : 'folder'} size={14} />
          {edit === f.id ? (
            <input autoFocus defaultValue={f.name} onFocus={(e) => e.currentTarget.select()} onClick={(e) => e.stopPropagation()}
              onBlur={(e) => { renameFolder(f.id, e.currentTarget.value); setEdit(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') setEdit(null); e.stopPropagation(); }} />
          ) : (
            <span className="tl-name" onDoubleClick={(e) => { e.stopPropagation(); setEdit(f.id); }}>{f.name}</span>
          )}
          <span className="tl-dur">{media.filter((m) => m.folder === f.id).length}</span>
          <span className="tl-acts">
            <button className="ghost icon small" onClick={(e) => { e.stopPropagation(); deleteFolder(f.id); }} title="Remove folder (its media moves to the top level)"><Icon name="trash" size={13} /></button>
          </span>
        </div>
      ))}
    </div>
  );
}

/** "‹ Media / Folder" above the grid while a folder is open; the back link also takes dropped media. */
function Crumb() {
  const open = useStore((s) => s.binFolder);
  const f = useStore((s) => s.project.folders?.find((x) => x.id === s.binFolder));
  const over = useFolderOver() === '<top>';
  if (!open || !f) return null;
  return (
    <div className="bin-crumb">
      <button className={`ghost small ${over ? 'drop' : ''}`} onClick={() => openFolder(null)} title="Back to all media · drop here to take media out of the folder" data-drop-folder="<top>">‹ Media</button>
      <span className="crumb-sep">/</span>
      <span className="crumb-name">{f.name}</span>
    </div>
  );
}

/** The project's timelines (versions of the cut): click to open, double-click the name to rename. */
function Timelines() {
  const p = useStore((s) => s.project);
  const { list, active } = timelinesOf(p);
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <div className="tl-list">
      {list.map((t: TimelineEntry) => (
        <div key={t.id} className={`tl-row ${t.id === active ? 'on' : ''}`} onClick={() => openTimeline(t.id)} title={t.id === active ? 'Open timeline' : 'Click to open this timeline'}>
          <Icon name="timeline" size={14} />
          {edit === t.id ? (
            <input autoFocus defaultValue={t.name} onFocus={(e) => e.currentTarget.select()} onClick={(e) => e.stopPropagation()}
              onBlur={(e) => { renameTimeline(t.id, e.currentTarget.value); setEdit(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') setEdit(null); e.stopPropagation(); }} />
          ) : (
            <span className="tl-name" onDoubleClick={(e) => { e.stopPropagation(); setEdit(t.id); }}>{t.name}</span>
          )}
          <span className="tl-dur">{fmtDur(timelineDuration(p, t))}</span>
          <span className="tl-acts">
            <button className="ghost icon small" onClick={(e) => { e.stopPropagation(); duplicateTimeline(t.id); }} title="Duplicate · another version of this cut"><Icon name="copy" size={13} /></button>
            {list.length > 1 && <button className="ghost icon small" onClick={(e) => { e.stopPropagation(); deleteTimeline(t.id); }} title="Delete timeline"><Icon name="trash" size={13} /></button>}
          </span>
        </div>
      ))}
    </div>
  );
}

/** A picture goes straight onto the timeline at the playhead (video and sound open in the source viewer first). */
function addImage(m: MediaInfo) {
  update((p) => {
    const it = addImageOverlay(p, m, playhead.get().time);
    setState({ selection: { kind: 'overlay', id: it.id } });
  });
}

/** Sprite frame `i` of `n` as CSS background props. */
function spriteStyle(m: MediaInfo, i: number): React.CSSProperties {
  const n = m.thumbCount || 1;
  if (m.kind === 'image' || n <= 1) return { backgroundImage: `url("${mediaUrl(m.thumbs!)}")`, backgroundSize: 'cover', backgroundPosition: 'center' };
  return {
    backgroundImage: `url("${mediaUrl(m.thumbs!)}")`,
    backgroundSize: `${n * 100}% 100%`,
    backgroundPosition: `${(i / (n - 1)) * 100}% 0`,
  };
}

/** Readable codec name for the list view. */
export function codecLabel(m: MediaInfo) {
  const c = (m.kind === 'video' ? m.vcodec : m.kind === 'audio' ? m.acodec : m.path.split('.').pop())?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    h264: 'H.264', hevc: 'HEVC', h265: 'HEVC', prores: 'ProRes', dnxhd: 'DNxHD', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg2video: 'MPEG-2',
    mjpeg: 'MJPEG', aac: 'AAC', mp3: 'MP3', flac: 'FLAC', opus: 'Opus', vorbis: 'Vorbis', alac: 'ALAC', ac3: 'AC-3',
    jpg: 'JPEG', jpeg: 'JPEG', png: 'PNG', webp: 'WebP', tif: 'TIFF', tiff: 'TIFF', gif: 'GIF', bmp: 'BMP',
  };
  if (c.startsWith('pcm_')) return 'PCM';
  return map[c] ?? c.toUpperCase();
}

function details(m: MediaInfo) {
  const v = m.kind === 'video' ? `${m.width}×${m.height} · ${+m.fps.toFixed(3)} fps · ${codecLabel(m)}` : m.kind === 'image' ? `${m.width}×${m.height} · ${codecLabel(m)}` : codecLabel(m);
  const a = m.hasAudio || m.kind === 'audio' ? ` · ${m.channels === 1 ? 'mono' : m.channels === 2 ? 'stereo' : m.channels ? `${m.channels} ch` : 'audio'}${m.sampleRate ? ` ${m.sampleRate / 1000} kHz` : ''}` : '';
  return `${m.name}\n${v}${a}${m.duration ? ` · ${fmtDur(m.duration)}` : ''}`;
}

/** Favourite on/off (for the whole selection when the item is part of it). */
function toggleFav(m: MediaInfo) {
  const sel = getState().binSel;
  const ids = sel.includes(m.id) ? sel : [m.id];
  const on = !m.fav;
  update((p) => p.media.forEach((x) => ids.includes(x.id) && (on ? (x.fav = true) : delete x.fav)));
}

/** Star, or a paw in the cat skins (CSS picks which one shows). */
function FavMark({ m }: { m: MediaInfo }) {
  return (
    <button className={`fav ${m.fav ? 'on' : ''}`} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); toggleFav(m); }} title={m.fav ? 'Favourite · click to unmark' : 'Mark as favourite'}>
      <span className="fav-star"><Icon name="star" size={12} filled={m.fav} /></span>
      <span className="fav-paw"><Icon name="paw" size={12} filled={m.fav} /></span>
    </button>
  );
}

function BinItem({ m, progress, selected, list }: { m: MediaInfo; progress?: number; selected: boolean; list: boolean }) {
  const marks = useStore((s) => s.srcMarks[m.id]);
  const range = marks && m.duration ? srcRange(m.id) : null;
  const open = useStore((s) => s.source === m.id);
  const off = useStore((s) => !!s.offline[m.id]);
  // hover-scrub: fraction 0..1 of the clip under the cursor (null = not hovering)
  const [hover, setHover] = useState<number | null>(null);
  const n = m.thumbCount || 1;
  const scrubbable = m.kind === 'video' && !!m.thumbs && n > 1;
  const frame = hover === null ? Math.floor(n / 3) : Math.min(n - 1, Math.floor(hover * n));
  const ar = m.width && m.height ? m.width / m.height : 16 / 9;
  // custom thumbnail (picked in the source viewer); falls back to the strip if its file is gone
  const [broken, setBroken] = useState<string | null>(null);
  const poster = m.posterPath && broken !== m.posterPath ? m.posterPath : null;

  const handlers = {
    'data-mid': m.id,
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const cur = getState().binSel;
      if (e.shiftKey || e.metaKey || e.ctrlKey) setState({ binSel: cur.includes(m.id) ? cur.filter((x) => x !== m.id) : [...cur, m.id], focus: 'bin' });
      else if (!cur.includes(m.id)) setState({ binSel: [m.id], focus: 'bin' });
      else setState({ focus: 'bin' });
      if (e.shiftKey || e.metaKey || e.ctrlKey) return; // that click was picking, not dragging
      // drag onto the timeline (just the part marked in the source viewer) or onto a folder (the whole selection)
      armMediaDrag(e, m, m.kind === 'image' ? null : srcRange(m.id), () => {
        const sel = getState().binSel;
        return sel.includes(m.id) ? sel : [m.id];
      });
    },
    onDoubleClick: () => (m.kind === 'image' ? addImage(m) : openSource(m.id)),
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!getState().binSel.includes(m.id)) setState({ binSel: [m.id], focus: 'bin' });
      openBinMenu({ x: e.clientX, y: e.clientY });
    },
    title: off
      ? `Media offline: ${m.path}\nRight-click → Find media…`
      : `${details(m)}\n${m.kind === 'image' ? 'Double-click to add' : 'Double-click to open in the monitor and mark In/Out'}`,
  };
  const icon = <Icon name={m.kind === 'audio' ? 'music' : m.kind === 'image' ? 'image' : 'film'} size={list ? 13 : 22} />;

  if (list)
    return (
      <div className={`bin-row ${off ? 'offline' : ''} ${selected ? 'sel' : ''} ${open ? 'open' : ''}`} {...handlers}>
        <div className="row-thumb">{poster ? <img className="bin-poster" src={mediaUrl(poster)} alt="" draggable={false} onError={() => setBroken(m.posterPath ?? null)} /> : m.thumbs ? <div className="bin-thumb-img" style={spriteStyle(m, Math.floor(n / 3))} /> : icon}</div>
        <span className="row-name">{m.name}</span>
        <span className="row-dur">{m.kind === 'image' ? '—' : fmtDur(range ? range.out - range.in : m.duration)}</span>
        {off
          ? <span className="row-codec off-tag">Offline</span>
          : m.proxyState === 'building'
          ? <span className="row-codec row-proxy" title={`Proxy ${Math.round((progress || 0) * 100)}%: a light preview copy for smooth playback. Export always uses the original.`}>
              proxy<i className="row-proxy-bar" style={{ width: Math.round((progress || 0) * 30) }} />
            </span>
          : <span className="row-codec">{codecLabel(m)}</span>}
        <FavMark m={m} />
      </div>
    );

  return (
    <div className={`bin-item ${off ? 'offline' : ''} ${selected ? 'sel' : ''} ${open ? 'open' : ''} ${m.fav ? 'is-fav' : ''}`} {...handlers}>
      <div
        className={`bin-thumb ${scrubbable ? 'scrub' : ''}`}
        onMouseMove={(e) => {
          if (!scrubbable) return;
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width)));
        }}
        onMouseLeave={() => setHover(null)}
      >
        {poster && hover === null ? (
          <img className="bin-poster" src={mediaUrl(poster)} alt="" draggable={false} onError={() => setBroken(m.posterPath ?? null)} />
        ) : m.thumbs ? (
          <div className="bin-thumb-img" style={{ ...spriteStyle(m, frame), aspectRatio: String(ar), ...(ar >= 1.6 ? { width: '100%' } : { height: '100%' }) }} />
        ) : icon}
        {hover !== null && (
          <>
            <div className="scrub-line" style={{ left: `${hover * 100}%` }} />
            <div className="scrub-bar"><div style={{ width: `${hover * 100}%` }} /></div>
          </>
        )}
        {range && <div className="bin-range" style={{ left: `${(range.in / m.duration) * 100}%`, width: `${((range.out - range.in) / m.duration) * 100}%` }} title="Marked part — only this goes to the timeline" />}
        {/* length shows on hover only (position / length while scrubbing) */}
        {m.kind !== 'image' && <span className="dur">{hover !== null ? `${fmtDur(hover * m.duration)} / ${fmtDur(m.duration)}` : fmtDur(range ? range.out - range.in : m.duration)}</span>}
        {off && <span className="off-badge">Offline</span>}
        {m.proxyState === 'building' && <span className="proxy" title="Making a light preview copy for smooth playback. Export always uses the original."><b>proxy</b> {Math.round((progress || 0) * 100)}%</span>}
        <FavMark m={m} />
      </div>
      <div className="bin-name">{m.name}</div>
    </div>
  );
}

type SortKey = 'none' | 'name' | 'dur' | 'codec' | 'fav';
const SORTS: { k: SortKey; label: string; cls: string }[] = [
  { k: 'name', label: 'Name', cls: 'row-name' },
  { k: 'dur', label: 'Length', cls: 'row-dur' },
  { k: 'codec', label: 'Codec', cls: 'row-codec' },
];
function sortMedia(list: MediaInfo[], k: SortKey, desc: boolean) {
  if (k === 'none') return list;
  const val = (m: MediaInfo): string | number => (k === 'name' ? m.name.toLowerCase() : k === 'dur' ? m.duration : k === 'codec' ? codecLabel(m) : m.fav ? 0 : 1);
  const out = [...list].sort((a, b) => {
    const x = val(a), y = val(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return desc ? out.reverse() : out;
}

export function MediaBin() {
  const allMedia = useStore((s) => s.project.media);
  const offCount = useStore((s) => Object.keys(s.offline).length);
  const folders = useStore((s) => s.project.folders);
  const binFolder = useStore((s) => s.binFolder);
  const [editFolder, setEditFolder] = useState<string | null>(null);
  const [view, setView] = useState<'grid' | 'list'>(() => (localStorage.getItem('binView') === 'list' ? 'list' : 'grid'));
  const [sort, setSort] = useState<{ k: SortKey; desc: boolean }>(() => {
    try {
      return JSON.parse(localStorage.getItem('binSort') || '') as { k: SortKey; desc: boolean };
    } catch {
      return { k: 'none', desc: false };
    }
  });
  const pickView = (v: 'grid' | 'list') => {
    setView(v);
    localStorage.setItem('binView', v);
  };
  // click a column: sort by it; again: reverse; a third time: back to import order
  const pickSort = (k: SortKey) => {
    const n = sort.k !== k ? { k, desc: k === 'fav' ? false : false } : !sort.desc ? { k, desc: true } : { k: 'none' as SortKey, desc: false };
    setSort(n);
    localStorage.setItem('binSort', JSON.stringify(n));
  };
  // the grid shows the open folder, or what is not filed in any folder
  const known = (id?: string) => !!id && !!folders?.some((f) => f.id === id);
  const open = known(binFolder ?? undefined) ? binFolder : null;
  const media = sortMedia(allMedia.filter((m) => (known(m.folder) ? m.folder! : null) === open), sort.k, sort.desc);
  const progress = useStore((s) => s.proxyProgress);
  const binSel = useStore((s) => s.binSel);
  const gridRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number; base: string[] } | null>(null);

  // lasso on empty space in the bin
  const local = (e: React.PointerEvent) => {
    const r = gridRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left + gridRef.current!.scrollLeft, y: e.clientY - r.top + gridRef.current!.scrollTop };
  };
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const { x, y } = local(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    const base = e.shiftKey || e.metaKey || e.ctrlKey ? getState().binSel : [];
    setBox({ x0: x, y0: y, x1: x, y1: y, base });
    setState({ binSel: base, focus: 'bin' });
  };
  const onMove = (e: React.PointerEvent) => {
    if (!box) return;
    const { x, y } = local(e);
    const b = { ...box, x1: x, y1: y };
    setBox(b);
    const g = gridRef.current!.getBoundingClientRect();
    const sx = gridRef.current!.scrollLeft, sy = gridRef.current!.scrollTop;
    const x0 = Math.min(b.x0, b.x1) + g.left - sx, x1 = Math.max(b.x0, b.x1) + g.left - sx;
    const y0 = Math.min(b.y0, b.y1) + g.top - sy, y1 = Math.max(b.y0, b.y1) + g.top - sy;
    const hits = [...b.base];
    gridRef.current!.querySelectorAll<HTMLElement>('[data-mid]').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.right < x0 || r.left > x1 || r.bottom < y0 || r.top > y1) return;
      if (!hits.includes(el.dataset.mid!)) hits.push(el.dataset.mid!);
    });
    setState({ binSel: hits });
  };
  const onUp = () => setBox(null);

  return (
    <aside className="panel bin">
      <BinMenu />
      <div className="panel-head">
        <span>Media</span>
        <span className="head-actions">
          {offCount > 0 && (
            <button className="ghost small off-count" onClick={() => findMedia(Object.keys(getState().offline))} title="Some files are not where they were (moved, renamed or the drive is unplugged). Click to find them.">
              {offCount} offline
            </button>
          )}
          {binSel.length > 0 && (
            <button className="ghost icon small" onClick={() => deleteMedia(getState().binSel)} title={`Remove ${binSel.length} from project (⌫)`}><Icon name="trash" /></button>
          )}
          <FakeCutMenu />
          <button className="ghost icon small" onClick={newTimeline} title="New timeline"><Icon name="timeline" /></button>
          <button className="ghost icon small" onClick={() => setEditFolder(newFolder())} title="New folder"><Icon name="newfolder" /></button>
          <button className="ghost icon small" onClick={importDialog} title="Import"><Icon name="plus" /></button>
        </span>
      </div>
      <Timelines />
      <Folders edit={editFolder} setEdit={setEditFolder} />
      <Crumb />
      {open && !media.length && <div className="folder-empty">Empty folder. Drag media here from <b>‹ Media</b>, or import while it is open.</div>}
      {!allMedia.length && (
        <div className="empty" onClick={importDialog}>
          <Icon name="film" size={28} />
          <p>Drop videos, images, music<br />or SRT here</p>
          <span className="hint">or click to browse</span>
        </div>
      )}
      {allMedia.length > 0 && (
        <div className="bin-bar">
          <span className="bin-count">{media.length} item{media.length === 1 ? '' : 's'}{sort.k !== 'none' ? ` · by ${sort.k === 'fav' ? 'favourites' : SORTS.find((x) => x.k === sort.k)?.label.toLowerCase()}` : ''}</span>
          <span className="view-seg">
            <button className={`ghost icon small ${view === 'grid' ? 'on' : ''}`} onClick={() => pickView('grid')} title="Thumbnails"><Icon name="grid" size={13} /></button>
            <button className={`ghost icon small ${view === 'list' ? 'on' : ''}`} onClick={() => pickView('list')} title="Details"><Icon name="list" size={13} /></button>
          </span>
        </div>
      )}
      <div className={view === 'list' ? 'bin-grid bin-list' : 'bin-grid'} ref={gridRef} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {view === 'list' && media.length > 0 && (
          <div className="bin-cols" onPointerDown={(e) => e.stopPropagation()}>
            <span className="row-thumb ghosted" />
            {SORTS.map((c) => (
              <button key={c.k} className={`col ${c.cls} ${sort.k === c.k ? 'on' : ''}`} onClick={() => pickSort(c.k)} title={`Sort by ${c.label.toLowerCase()} (again: reverse, third time: import order)`}>
                {c.label}{sort.k === c.k && <i className="col-arr">{sort.desc ? '↓' : '↑'}</i>}
              </button>
            ))}
            <button className={`col fav-col ${sort.k === 'fav' ? 'on' : ''}`} onClick={() => pickSort('fav')} title="Favourites first">
              <span className="fav-star"><Icon name="star" size={11} filled={sort.k === 'fav'} /></span>
              <span className="fav-paw"><Icon name="paw" size={11} filled={sort.k === 'fav'} /></span>
            </button>
          </div>
        )}
        {media.map((m) => (
          <BinItem key={m.id} m={m} progress={progress[m.id]} selected={binSel.includes(m.id)} list={view === 'list'} />
        ))}
        {box && (Math.abs(box.x1 - box.x0) > 3 || Math.abs(box.y1 - box.y0) > 3) && (
          <div className="marquee" style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }} />
        )}
      </div>
    </aside>
  );
}

/** Right-click menu on media in the panel: find offline files (the whole selection at once), or show them in Finder. */
type BinMenuAt = { x: number; y: number };
let openBinMenu: (at: BinMenuAt) => void = () => {};
function BinMenu() {
  const [at, setAt] = useState<BinMenuAt | null>(null);
  openBinMenu = setAt;
  const sel = useStore((s) => s.binSel);
  const offline = useStore((s) => s.offline);
  const media = useStore((s) => s.project.media);
  if (!at) return null;
  const off = sel.filter((id) => offline[id]);
  const first = media.find((m) => m.id === sel[0]);
  const close = () => setAt(null);
  const n = off.length;
  return (
    <>
      <div className="pop-shield" onPointerDown={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />
      <div className="pop-menu fake-menu bin-menu" style={{ left: Math.min(at.x, window.innerWidth - 200), top: Math.min(at.y, window.innerHeight - 130) }}>
        {n > 0 && <div className="bm-head">{n === 1 ? 'Media offline' : `${n} files offline`}</div>}
        {n > 0 && <button onClick={() => { close(); findMedia(off); }}><Icon name="folderopen" size={13} /> Find media…</button>}
        {n > 0 && <button onClick={() => { close(); findMediaInFolder(off); }}><Icon name="folder" size={13} /> Search folders…</button>}
        {first && !offline[first.id] && <button onClick={() => { close(); api.reveal(first.path); }}><Icon name="folderopen" size={13} /> Show in Finder</button>}
        <button onClick={() => { close(); deleteMedia(getState().binSel); }}><Icon name="trash" size={12} /> Remove from project</button>
      </div>
    </>
  );
}
