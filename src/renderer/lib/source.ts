import { engine } from './engine';
import type { MediaInfo } from '../../shared/types';
import { api, getState, mediaUrl, playhead, setState, toast, update } from './store';
import { clipStarts, newAudio, newAudioLane, placeClip, toFrame, type SrcRange } from './timeline';

/** The <video> element of the source viewer (set by SourceView while it is open). */
export const srcEl: { el: HTMLVideoElement | null } = { el: null };

/** Where each file was left in the source viewer, so reopening it continues there. */
export const lastPos = new Map<string, number>();

/**
 * Show a media file in the monitor to pick a part of it (double-click in Media, or on a timeline clip:
 * then it opens at the frame under the playhead and shows which part that clip uses).
 */
export function openSource(id: string, at?: number, used?: SrcRange) {
  engine.pause();
  if (at !== undefined) lastPos.set(id, at);
  setState({ source: id, srcUsed: used ?? null });
}

/** Double-click on a timeline clip or sound: open its file as source. */
export function openSourceFor(kind: 'clip' | 'vclip' | 'audio', id: string) {
  const p = getState().project;
  const t = playhead.get().time;
  let it: { mediaId: string; in: number; dur: number; start: number } | null = null;
  if (kind === 'clip') {
    const i = p.clips.findIndex((c) => c.id === id);
    const c = p.clips[i];
    if (c) it = { mediaId: c.mediaId, in: c.in, dur: c.out - c.in, start: clipStarts(p)[i] };
  } else {
    const o = (kind === 'vclip' ? p.vclips : p.audio).find((x) => x.id === id);
    if (o) it = { mediaId: o.mediaId, in: o.in, dur: o.duration, start: o.start };
  }
  const m = it && p.media.find((x) => x.id === it!.mediaId);
  if (!it || !m || m.kind === 'image') return;
  const inside = t >= it.start && t < it.start + it.dur;
  openSource(m.id, it.in + (inside ? t - it.start : 0), { in: it.in, out: it.in + it.dur });
}

/** Back to the timeline in the monitor. */
export function closeSource() {
  if (!getState().source) return;
  srcEl.el?.pause();
  setState({ source: null, srcUsed: null });
  engine.seek(playhead.get().time);
}

/** The part of a media file marked in the source viewer, or null for the whole file. */
export function srcRange(id: string): SrcRange | null {
  const st = getState();
  const m = st.project.media.find((x) => x.id === id);
  const mk = st.srcMarks[id];
  if (!m || !mk || (mk.in === undefined && mk.out === undefined) || m.kind === 'image') return null;
  const a = Math.max(0, mk.in ?? 0);
  const b = Math.min(m.duration, mk.out ?? m.duration);
  return b - a >= 0.05 ? { in: a, out: b } : null;
}

export function setSrcMark(which: 'in' | 'out' | 'clear') {
  const st = getState();
  const id = st.source;
  const el = srcEl.el;
  if (!id) return;
  const marks = { ...st.srcMarks };
  if (which === 'clear') delete marks[id];
  else {
    const t = toFrame(el?.currentTime ?? 0, st.project.settings.fps); // marks on whole frames
    const mk = { ...(marks[id] ?? {}), [which]: t };
    if (mk.in !== undefined && mk.out !== undefined && mk.out <= mk.in) delete mk[which === 'in' ? 'out' : 'in'];
    marks[id] = mk;
  }
  setState({ srcMarks: marks });
}

export function srcFps() {
  const st = getState();
  const m = st.project.media.find((x) => x.id === st.source);
  return m?.fps || st.project.settings.fps || 30;
}

// ---------- J / K / L shuttle in the source viewer ----------
const SHUTTLE = [1, 2, 3, 5, 8];
let revRaf = 0;

function stopReverse() {
  if (revRaf) cancelAnimationFrame(revRaf);
  revRaf = 0;
}

/** Current source speed: negative while running backwards, 0 when stopped. */
function srcCurrentRate() {
  const el = srcEl.el;
  if (!el) return 0;
  if (revRaf) return getState().srcRate;
  return el.paused ? 0 : el.playbackRate;
}

/** Play the source at a speed (negative = backwards, 0 = stop). */
export function srcSetRate(r: number) {
  const el = srcEl.el;
  if (!el) return;
  stopReverse();
  if (r === 0) {
    el.pause();
    const f = srcFps();
    el.currentTime = Math.round(el.currentTime * f) / f; // park on a whole frame
    setState({ srcRate: 0 });
    return;
  }
  setState({ srcRate: r === 1 ? 0 : r });
  el.preservesPitch = false; // shuttle sounds like tape; at 1× the sound passes through untouched
  if (r > 0) {
    if (el.ended || el.currentTime >= (el.duration || 0) - 0.02) el.currentTime = 0;
    el.playbackRate = r;
    void el.play();
    return;
  }
  // backwards: the element can't play in reverse, so seek frame by frame (no sound)
  el.pause();
  let pos = el.currentTime;
  let last = performance.now();
  const loop = (now: number) => {
    pos = Math.max(0, pos + (Math.min(0.25, (now - last) / 1000)) * r);
    last = now;
    if (!el.seeking) el.currentTime = pos;
    if (pos <= 0) {
      revRaf = 0;
      setState({ srcRate: 0 });
      return;
    }
    revRaf = requestAnimationFrame(loop);
  };
  revRaf = requestAnimationFrame(loop);
}

/** J (−1) / L (+1): start, speed up when pressed again, turn round on the other key. */
export function srcShuttle(dir: 1 | -1) {
  const r = srcCurrentRate();
  let next: number = dir;
  if (r && Math.sign(r) === dir && Math.abs(r) >= 1) {
    const i = SHUTTLE.indexOf(Math.abs(r));
    next = dir * SHUTTLE[Math.min(SHUTTLE.length - 1, Math.max(0, i) + 1)];
  }
  srcSetRate(next);
}

export function srcToggle() {
  const el = srcEl.el;
  if (!el) return;
  if (revRaf || el.playbackRate !== 1) {
    // Space during a shuttle: just stop
    const running = !!revRaf || !el.paused;
    stopReverse();
    el.playbackRate = 1;
    setState({ srcRate: 0 });
    if (running) {
      el.pause();
      return;
    }
  }
  if (el.paused) {
    const r = getState().source ? srcRange(getState().source!) : null;
    // at the Out mark (or the end): start again from In
    if (r && (el.currentTime >= r.out - 0.02 || el.currentTime < r.in - 0.02)) el.currentTime = r.in;
    else if (el.ended || el.currentTime >= el.duration - 0.02) el.currentTime = r?.in ?? 0;
    void el.play();
  } else el.pause();
}

export function srcStep(frames: number) {
  const el = srcEl.el;
  if (!el) return;
  if (revRaf || getState().srcRate) srcSetRate(0);
  el.pause();
  const f = srcFps();
  el.currentTime = Math.max(0, Math.min(el.duration || 0, Math.round(el.currentTime * f + frames) / f));
}

/** Put the marked part at the end of the timeline (sound files: at the playhead). */
export function insertSource() {
  const st = getState();
  const id = st.source;
  const m = st.project.media.find((x) => x.id === id);
  if (!id || !m) return;
  const r = srcRange(id) ?? undefined;
  update((p) => {
    if (m.kind === 'video') {
      const c = placeClip(p, m, p.clips.length, r);
      setState({ selection: { kind: 'clip', id: c.id } });
    } else p.audio.push({ ...newAudio(m, playhead.get().time, r), lane: newAudioLane(p) });
  });
  closeSource();
}

/** The little chip that follows the pointer while media is dragged (picture strip, sound, length). */
export function makeDragGhost(m: MediaInfo, range: SrcRange | null): HTMLElement {
  const dur = range ? range.out - range.in : m.kind === 'image' ? 5 : m.duration;
  // a small chip up-left of the pointer; over the timeline the real-size ghost shows where it lands
  const w = Math.round(Math.max(24, Math.min(150, dur * getState().zoom)));
  const vh = m.kind === 'audio' ? 0 : 40;
  const ah = m.kind === 'audio' || m.hasAudio ? 22 : 0;
  const box = document.createElement('div');
  box.className = 'drag-ghost';
  box.style.width = `${w}px`;
  if (vh) {
    const v = document.createElement('div');
    v.className = 'dg-video';
    v.style.height = `${vh}px`;
    if (m.thumbs) {
      const n = m.thumbCount || 1;
      const ar = m.width && m.height ? m.width / m.height : 16 / 9;
      const tw = Math.max(20, vh * ar);
      const t0 = range?.in ?? 0;
      for (let k = 0; k < Math.min(30, Math.ceil(w / tw)); k++) {
        const tile = document.createElement('div');
        tile.className = 'dg-tile';
        const t = t0 + ((k + 0.5) * tw * dur) / w;
        const fi = m.kind === 'image' || n <= 1 ? 0 : Math.max(0, Math.min(n - 1, Math.floor((t / Math.max(0.01, m.duration)) * n)));
        Object.assign(tile.style, {
          left: `${k * tw}px`, width: `${tw}px`, backgroundImage: `url("${mediaUrl(m.thumbs)}")`,
          backgroundSize: m.kind === 'image' || n <= 1 ? 'cover' : `${n * 100}% 100%`,
          backgroundPosition: m.kind === 'image' || n <= 1 ? 'center' : `${(fi / Math.max(1, n - 1)) * 100}% 0`,
        });
        v.appendChild(tile);
      }
    }
    const label = document.createElement('span');
    label.textContent = m.name;
    v.appendChild(label);
    box.appendChild(v);
  }
  if (ah) {
    const a = document.createElement('div');
    a.className = 'dg-audio';
    a.style.height = `${ah}px`;
    if (m.waveform) {
      Object.assign(a.style, { backgroundImage: `url("${mediaUrl(m.waveform)}")`, backgroundSize: `${(m.duration / dur) * w}px 100%`, backgroundPositionX: `${-((range?.in ?? 0) / dur) * w}px` });
    }
    if (!vh) {
      const label = document.createElement('span');
      label.textContent = m.name;
      a.appendChild(label);
    }
    box.appendChild(a);
  }
  const tag = document.createElement('em');
  tag.textContent = `${dur.toFixed(2)} s`;
  box.appendChild(tag);
  return box;
}

/** The frame showing in the source viewer becomes the clip's thumbnail in the Media panel. */
export async function setPosterFromSource(id: string) {
  const v = srcEl.el;
  const m = getState().project.media.find((x) => x.id === id);
  if (!v || !m || m.kind !== 'video' || !v.videoWidth) return;
  const w = Math.min(480, v.videoWidth);
  const h = Math.round((w * v.videoHeight) / v.videoWidth);
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d')!.drawImage(v, 0, 0, w, h);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.86 });
  const t = v.currentTime;
  const file = await api.writePoster(id, Math.round(t * srcFps()), await blob.arrayBuffer());
  update((p) => {
    const x = p.media.find((y) => y.id === id);
    if (x) Object.assign(x, { poster: t, posterPath: file }); // file name carries the frame: a new pick is a new picture
  });
  toast('Thumbnail set. People do judge clips by their cover.');
}

export function clearPoster(id: string) {
  update((p) => {
    const x = p.media.find((y) => y.id === id);
    if (x) {
      delete x.poster;
      delete x.posterPath;
    }
  });
}
