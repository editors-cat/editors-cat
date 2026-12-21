// Preview engine: plays the timeline through pooled <video>/<audio> elements and composites onto a canvas.
import { GL, knownLook } from '../../shared/transitions';
import type { AudioItem, BlurItem, ChanMode, ColorFx, LayerClip, MediaInfo, Project, VideoClip } from '../../shared/types';
import { getLut, onLutsChange } from './luts';
import { lutGL } from './lutgl';

/** the picture through the clip's LUT (drawn at w×h), or the original */
function withLut(src: CanvasImageSource, fx: ColorFx | undefined, w: number, h: number): CanvasImageSource {
  if (!fx?.lut) return src;
  const l = getLut(fx.lut);
  if (!l) return src;
  return lutGL.apply(src as TexImageSource, w, h, l, fx.lutMix ?? 1) ?? src;
}
const isNeutralFx = (fx: ColorFx) => !fx.brightness && fx.contrast === 1 && fx.saturation === 1 && !fx.vignette && !fx.blur && (fx.pixelate ?? 0) < 2;
import { drawBlockMask, drawImageItem, drawMaskAlpha, drawText, getBitmap, setBitmapListener } from './raster';
import { drawGrain } from './grainfx';
import { getState, mediaUrl, playhead, subscribe } from './store';
import { playable, isTrackOff, toFrame, blockPx, clipAt, clipDur, clipsAt, clipStarts, fadeGain, layerBox, layerEnd, layersAt, audioSpans, layerSpans, overlayOrder, totalDuration, trackOffset } from './timeline';

type MediaEl = HTMLVideoElement | HTMLAudioElement;

/** Fade length that turns a hard start / stop of a sound into silence instead of a click. */
const DECLICK = 0.005;
/** How long after `seeked` a jump still waits for its new frame to be drawable (ms). */
const FRAME_WAIT = 50;
/** How early a sound element is started (silently) so it's already playing at its cut. */
const LEAD = 0.12;
/** how early an upper-track video starts running (silently, slowly) before its clip begins */
const WARM = 0.6;
const WARM_CRAWL = 0.25;
/** How long a sound element keeps running (silent) after its end before it's paused. */
const TAIL = 0.06;

interface Pooled {
  el: MediaEl;
  src: string;
  gain: GainNode | null;
  node?: MediaElementAudioSourceNode;
  /** channel routing between node and gain (rebuilt only when the mode changes) */
  chan?: ChanMode;
  route?: AudioNode[];
  /** just started: silent until its sound actually flows (from `t0`), then it fades in instead of clicking on */
  fresh?: boolean;
  t0?: number;
  /** copy of the last frame it showed, drawn while it seeks to the next one (a seeking element draws nothing) */
  snap?: HTMLCanvasElement;
  snapAt?: number;
  /** when its current frame reached the screen (frame callback / loaded) */
  frameAt?: number;
  /** sent somewhere by `jump` and its new frame isn't on screen yet (drawing it now would give black) */
  wait?: boolean;
  seekedAt?: number;
  /** the fade to silence at its end is scheduled (once: re-planning it every frame from a jittery clock clicks) */
  ending?: boolean;
  /** catching up a real drift (a gentle speed change, until it's back within a few ms) */
  nudging?: boolean;
}

/** shuttle speeds (J/L pressed again) */
const SHUTTLE = [1, 2, 3, 5, 8];

class Engine {
  canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private pool = new Map<string, Pooled>();
  private actx: AudioContext | null = null;
  /** everything audible goes through `master` (stereo) → speakers, and is tapped for the level meter */
  private master: GainNode | null = null;
  private meters: [AnalyserNode, AnalyserNode] | null = null;
  private meterBuf = new Float32Array(2048);
  private raf = 0;
  private lastWall = 0;
  private renderQueued = false;
  private scratch = document.createElement('canvas');
  private maskC = document.createElement('canvas');
  private pixC = document.createElement('canvas');
  private activeClipId: string | null = null;
  /** latest wanted position per element while a seek is in flight (scrubbing) */
  private pendingSeek = new WeakMap<MediaEl, number>();
  /** canvas holds a valid composited frame we can keep showing */
  private hasFrame = false;
  private lastW = 0;
  private lastH = 0;
  /** while the user drags the playhead: use the keyframe-dense scrub copies (instant seeks) */
  private scrubbing = false;

  /** playing backwards (J): elements stay paused and get seeked frame by frame */
  private get reverse() {
    const ph = playhead.get();
    return ph.playing && ph.rate < 0;
  }
  /** elements are positioned by seeking (paused, or playing backwards) rather than by playing */
  private get seeks() {
    return !playhead.get().playing || playhead.get().rate < 0;
  }

  setScrubbing(on: boolean) {
    if (this.scrubbing === on) return;
    this.scrubbing = on;
    this.requestRender(); // on release: exact frame from the full-quality element
  }

  /** Element to show a video from: the scrub copy while scrubbing, otherwise the preview file. */
  private vid(key: string, m: MediaInfo): Pooled | null {
    const k = this.keyOf(key, m);
    return k === key ? this.el(key, m, 'video') : this.el(k, { ...m, previewPath: m.scrubPath }, 'video');
  }
  /** Pool key of the element `vid` uses for an item right now. */
  private keyOf(key: string, m: MediaInfo) {
    return (this.scrubbing || this.reverse) && m.scrubPath && this.seeks ? key + '#s' : key;
  }

  constructor() {
    subscribe(() => this.requestRender());
    setBitmapListener(() => this.requestRender());
    onLutsChange(() => this.requestRender());
  }

  attach(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    this.requestRender();
  }

  private audioCtx() {
    if (!this.actx) {
      const ac = (this.actx = new AudioContext({ latencyHint: 'playback' }));
      const m = (this.master = ac.createGain());
      m.channelCount = 2;
      m.channelCountMode = 'explicit'; // mono sources play on both sides (and show on both meters)
      m.channelInterpretation = 'speakers';
      m.connect(ac.destination);
      const split = ac.createChannelSplitter(2);
      m.connect(split);
      const mk = () => {
        const a = ac.createAnalyser();
        a.fftSize = 2048;
        return a;
      };
      this.meters = [mk(), mk()];
      split.connect(this.meters[0], 0);
      split.connect(this.meters[1], 1);
    }
    if (this.actx.state === 'suspended') this.actx.resume();
    return this.actx;
  }

  private media(p: Project, id: string): MediaInfo | undefined {
    return p.media.find((m) => m.id === id);
  }

  /** Get or create the element for a clip/audio item. */
  private el(key: string, m: MediaInfo, kind: 'video' | 'audio'): Pooled | null {
    const srcPath = m.previewPath;
    if (!srcPath || getState().offline[m.id]) return null; // offline: silent, the monitor shows the card
    const src = mediaUrl(srcPath);
    let p = this.pool.get(key);
    if (p && p.src !== src) {
      this.dispose(key);
      p = undefined;
    }
    if (!p) {
      const el = document.createElement(kind);
      el.preload = 'auto';
      el.crossOrigin = 'anonymous';
      if (el instanceof HTMLVideoElement) {
        el.playsInline = true;
        el.muted = false;
      }
      el.src = src;
      el.addEventListener('seeked', () => {
        const pq = this.pool.get(key);
        if (pq?.el === el && pq.wait) {
          pq.seekedAt = performance.now();
          setTimeout(() => this.requestRender(), FRAME_WAIT + 10); // in case no new frame comes (same picture)
        }
        const next = this.pendingSeek.get(el);
        this.pendingSeek.delete(el);
        if (this.reverse) {
          this.render(); // playing backwards: show each frame as it arrives
          if (next !== undefined && Math.abs(el.currentTime - next) > 0.001) el.currentTime = next;
          return;
        }
        // scrubbing on: the next screen refresh shows this frame, then goes after the newest position
        this.requestRender();
      });
      el.addEventListener('loadeddata', () => {
        const pq = this.pool.get(key);
        if (pq?.el === el) pq.frameAt = performance.now();
        this.requestRender();
      });
      let gain: GainNode | null = null;
      try {
        const ac = this.audioCtx();
        const node = ac.createMediaElementSource(el);
        gain = ac.createGain();
        gain.connect(this.master ?? ac.destination);
        node.connect(gain);
        p = { el, src, gain, node, chan: 'st' };
      } catch {
        gain = null;
      }
      p ??= { el, src, gain };
      this.pool.set(key, p);
    }
    return p;
  }

  private scopeBuf: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] | null = null;
  /** Left and right samples of the preview mix right now (for the stereo scope); null when not playing. */
  stereo(): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] | null {
    if (!this.meters || !playhead.get().playing) return null;
    if (!this.scopeBuf) this.scopeBuf = [new Float32Array(1024), new Float32Array(1024)];
    this.meters[0].getFloatTimeDomainData(this.scopeBuf[0]);
    this.meters[1].getFloatTimeDomainData(this.scopeBuf[1]);
    return this.scopeBuf;
  }

  /** Current peak and RMS level per channel (linear 0..1+), for the level meter. */
  levels(): { peak: [number, number]; rms: [number, number] } | null {
    if (!this.meters || !playhead.get().playing) return null;
    const out = { peak: [0, 0] as [number, number], rms: [0, 0] as [number, number] };
    this.meters.forEach((a, ch) => {
      const b = this.meterBuf;
      a.getFloatTimeDomainData(b);
      let pk = 0;
      let sq = 0;
      for (let i = 0; i < b.length; i++) {
        const v = Math.abs(b[i]);
        if (v > pk) pk = v;
        sq += b[i] * b[i];
      }
      out.peak[ch] = pk;
      out.rms[ch] = Math.sqrt(sq / b.length);
    });
    return out;
  }

  /** Drop the players of these media (they went offline or came back), so they open their file afresh. */
  forget(list: MediaInfo[]) {
    const urls = new Set(list.flatMap((m) => [m.previewPath, m.scrubPath].filter((x): x is string => !!x).map(mediaUrl)));
    for (const [key, p] of [...this.pool]) if (urls.has(p.src)) this.dispose(key);
  }

  /** Offline media in the picture: a quiet card with the file's name instead of the frame. */
  private drawOffline(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, w: number, h: number) {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    ctx.fillStyle = '#16171a';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#ff6b6b55';
    ctx.lineWidth = Math.max(1, h / 360);
    ctx.strokeRect(x + ctx.lineWidth / 2, y + ctx.lineWidth / 2, w - ctx.lineWidth, h - ctx.lineWidth);
    const u = Math.max(9, Math.min(w / 34, h / 20));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ff6b6b';
    ctx.font = `600 ${Math.round(u)}px system-ui`;
    ctx.letterSpacing = `${(u * 0.18).toFixed(1)}px`;
    ctx.fillText('MEDIA OFFLINE', x + w / 2, y + h / 2 - u * 0.55);
    ctx.letterSpacing = '0px';
    if (h > u * 3) {
      ctx.fillStyle = '#8b8e96';
      ctx.font = `${Math.round(u * 0.72)}px system-ui`;
      let t = name;
      while (t.length > 4 && ctx.measureText(t).width > w * 0.86) t = t.slice(0, -2);
      ctx.fillText(t === name ? t : t + '…', x + w / 2, y + h / 2 + u * 0.75);
    }
    ctx.restore();
  }

  private dispose(key: string) {
    const p = this.pool.get(key);
    if (!p) return;
    p.el.pause();
    p.el.removeAttribute('src');
    p.el.load();
    p.gain?.disconnect();
    p.route?.forEach((n) => n.disconnect());
    this.pool.delete(key);
  }

  /** Channel routing of an element (same as the export's pan): one side to both, mono mix, or panned. */
  private setChan(p: Pooled, mode: ChanMode = 'st') {
    if (!p.node || !p.gain || p.chan === mode) return;
    const ac = this.actx!;
    p.node.disconnect();
    p.route?.forEach((n) => n.disconnect());
    p.route = [];
    p.chan = mode;
    if (mode === 'st') {
      p.node.connect(p.gain);
      return;
    }
    if (mode === 'L' || mode === 'R') {
      const sp = ac.createChannelSplitter(2);
      const mg = ac.createChannelMerger(2);
      const k = mode === 'L' ? 0 : 1;
      p.node.connect(sp);
      sp.connect(mg, k, 0);
      sp.connect(mg, k, 1);
      mg.connect(p.gain);
      p.route = [sp, mg];
      return;
    }
    // mono mix (the master makes it both sides) or a mono mix panned hard to one side
    const mono = ac.createGain();
    mono.channelCount = 1;
    mono.channelCountMode = 'explicit';
    mono.channelInterpretation = 'speakers';
    p.node.connect(mono);
    if (mode === 'mix') {
      mono.connect(p.gain);
      p.route = [mono];
      return;
    }
    const pan = ac.createStereoPanner();
    pan.pan.value = mode === 'onlyL' ? -1 : 1;
    mono.connect(pan).connect(p.gain);
    p.route = [mono, pan];
  }

  /**
   * Level of one element's sound. Changes glide (no zipper steps from frame-by-frame fades), a sound that has
   * just started rises from 0 over 5 ms, and `left` (seconds to the item's end) makes it fall to 0 right at the
   * cut — an element only stops on the next frame, and a hard start/stop mid-waveform is a click.
   */
  private setVolume(p: Pooled, v: number, left = Infinity, wait = 0) {
    if (!p.gain || !this.actx) {
      p.el.volume = Math.max(0, Math.min(1, v));
      return;
    }
    const g = p.gain.gain;
    const now = this.actx.currentTime;
    const ending = left < 0.04 && wait <= 0;
    if (ending && p.ending) return;
    p.ending = ending;
    g.cancelScheduledValues(now);
    if (wait > 0) {
      // started early on purpose (silent): come in right at its start
      p.fresh = false;
      g.setValueAtTime(0, now);
      g.setValueAtTime(0, now + wait);
      g.linearRampToValueAtTime(v, now + wait + DECLICK);
    } else if (p.fresh) {
      // play() takes a moment before sound comes out: ramping during that wait would leave a hard onset
      g.setValueAtTime(0, now);
      if (p.el.paused || p.el.currentTime <= (p.t0 ?? 0) + 0.001) return;
      p.fresh = false;
      g.linearRampToValueAtTime(v, now + DECLICK);
    } else if (ending) {
      // the element runs a hair ahead of the clock and only stops on the next frame: be silent just before the cut
      g.setValueAtTime(g.value, now);
      const end = now + Math.max(DECLICK, left - 0.004);
      g.linearRampToValueAtTime(v, Math.max(now, end - DECLICK));
      g.linearRampToValueAtTime(0, end);
    } else g.setTargetAtTime(v, now, 0.01);
  }

  /** Start an element (its sound fades in instead of clicking on). */
  private start(pe: Pooled) {
    pe.fresh = true;
    pe.ending = false;
    pe.t0 = pe.el.currentTime;
    pe.nudging = false;
    pe.el.play().catch(() => {});
  }

  // ---------- transport ----------
  play(rate = 1) {
    const p = playable(getState().project);
    const total = totalDuration(p);
    if (total <= 0) return;
    this.audioCtx();
    if (rate > 0 && playhead.get().time >= total - 0.01) playhead.set({ time: 0 });
    if (rate < 0 && playhead.get().time <= 0) return; // nothing behind the start
    playhead.set({ playing: true, rate });
    this.applyRate();
    this.lastWall = performance.now();
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.tick);
  }

  pause() {
    // stop on a whole frame (the one on screen)
    const fps = getState().project.settings.fps;
    const was = playhead.get();
    // (backwards: the frame on screen is the one just reached, round up instead)
    const f = was.rate < 0 ? Math.ceil(was.time * fps - 1e-4) / fps : Math.floor(was.time * fps + 1e-4) / fps;
    playhead.set(was.playing ? { playing: false, rate: 1, time: f } : { playing: false, rate: 1 });
    cancelAnimationFrame(this.raf);
    for (const p of this.pool.values()) p.el.pause();
    this.requestRender();
  }

  toggle() {
    if (playhead.get().playing) this.pause();
    else this.play();
  }

  /**
   * J / L shuttle (Avid style): starts at normal speed in that direction; pressing the same
   * key again while playing goes 2×, 3×, 5×, 8×; the other key turns round at 1×.
   */
  shuttle(dir: 1 | -1) {
    const ph = playhead.get();
    const r = ph.playing ? ph.rate : 0;
    let next: number = dir;
    if (r && Math.sign(r) === dir && Math.abs(r) >= 1) {
      const i = SHUTTLE.indexOf(Math.abs(r));
      next = dir * SHUTTLE[Math.min(SHUTTLE.length - 1, i + 1)];
    }
    this.setRate(next);
  }

  /** Change speed/direction; starts playback if stopped. */
  setRate(rate: number) {
    const ph = playhead.get();
    if (!ph.playing) return this.play(rate);
    if (rate < 0 && ph.time <= 0) return this.pause();
    const wasRev = ph.rate < 0;
    playhead.set({ rate });
    this.lastWall = performance.now();
    this.activeClipId = null; // re-sync the master element at the new speed
    if (wasRev !== rate < 0) for (const p of this.pool.values()) if (!p.el.paused) p.el.pause();
    this.applyRate();
  }

  private applyRate() {
    const r = playhead.get().rate;
    for (const p of this.pool.values()) {
      if (r > 0) p.el.playbackRate = r;
      // faster / slower than normal sounds like tape, like a real shuttle (and a drift nudge stays clean)
      p.el.preservesPitch = false;
    }
  }

  seek(t: number) {
    const total = totalDuration(getState().project);
    if (!playhead.get().playing) t = toFrame(t, getState().project.settings.fps); // parked on whole frames
    t = Math.max(0, Math.min(t, total));
    playhead.set({ time: t });
    this.activeClipId = null;
    if (playhead.get().playing) {
      for (const p of this.pool.values()) p.el.pause();
      this.lastWall = performance.now();
    }
    this.syncPaused(t);
    this.requestRender();
  }

  step(frames: number) {
    const fps = getState().project.settings.fps;
    this.pause();
    const t = Math.round(playhead.get().time * fps + frames) / fps;
    this.seek(t);
  }

  /** While paused: put every visible video element on the exact frame. */
  private syncPaused(t: number) {
    const p = playable(getState().project);
    const total = totalDuration(p);
    if (total > 0 && t >= total) t = total - 0.5 / p.settings.fps;
    for (const h of clipsAt(p, t)) {
      const m = this.media(p, h.clip.mediaId);
      if (!m || m.kind !== 'video') continue;
      const pe = this.vid(h.clip.id, m);
      if (pe) this.seekTo(pe, h.clip.in + (t - h.start));
    }
    for (const v of layersAt(p, t)) {
      const m = this.media(p, v.mediaId);
      if (!m || m.kind !== 'video') continue;
      const pe = this.vid(v.id, m);
      if (pe) this.seekTo(pe, v.in + (t - v.start));
    }
    if (this.scrubbing) this.prewarm(p, t);
  }

  private lastScrubT = 0;
  /**
   * While scrubbing: get the Video 1 clip the mouse is heading into ready at its edge, so crossing the cut
   * shows a picture straight away instead of waiting for a fresh element to load.
   */
  private prewarm(p: Project, t: number) {
    const dir = Math.sign(t - this.lastScrubT);
    this.lastScrubT = t;
    if (!dir) return;
    const starts = clipStarts(p);
    const i = p.clips.findIndex((c, k) => t >= starts[k] && t < starts[k] + clipDur(c));
    if (i < 0) return;
    const j = i + dir;
    const c = p.clips[j];
    if (!c) return;
    const edge = dir > 0 ? starts[j] - t : t - starts[i];
    if (edge > 3) return; // only when it's close
    const m = this.media(p, c.mediaId);
    if (!m || m.kind !== 'video') return;
    const pe = this.vid(c.id, m);
    if (pe && !pe.el.seeking && !this.waiting(pe) && !this.pendingSeek.has(pe.el)) {
      const at = dir > 0 ? c.in : Math.max(c.in, c.out - 1 / p.settings.fps);
      if (Math.abs(pe.el.currentTime - at) > 0.05) this.jump(pe, at);
    }
  }

  /**
   * Seek without aborting an in-flight seek: while one runs only the newest wanted position is kept
   * (latest wins). The frame it shows now is copied first, so the picture stays up while it seeks.
   */
  private seekTo(pe: Pooled, src: number) {
    const el = pe.el;
    if (Math.abs(el.currentTime - src) <= 0.001 && !el.seeking) {
      this.pendingSeek.delete(el);
      return;
    }
    // the last jump's frame isn't on screen yet: let it get there (and be copied) first
    if (el.seeking || this.waiting(pe)) {
      this.pendingSeek.set(el, src);
      return;
    }
    this.pendingSeek.delete(el);
    this.snapshot(pe);
    this.jump(pe, src);
  }

  /** Seek and note when the new frame is really on screen (`seeked` comes a few ms before it is drawable). */
  private jump(pe: Pooled, src: number) {
    const el = pe.el;
    el.currentTime = src;
    if (!(el instanceof HTMLVideoElement) || !el.requestVideoFrameCallback) return;
    pe.wait = true;
    pe.seekedAt = undefined;
    el.requestVideoFrameCallback(() => {
      pe.wait = false;
      pe.frameAt = performance.now();
      this.requestRender();
    });
  }

  /** Still waiting for the frame of the last jump (gives up shortly after `seeked`: the picture may not change). */
  private waiting(pe: Pooled | null | undefined) {
    return !!pe?.wait && !(pe.seekedAt && performance.now() - pe.seekedAt > FRAME_WAIT);
  }

  /** Keep a copy of the element's current frame (at most every 10 ms — the screen shows ~60 a second anyway). */
  private snapshot(pe: Pooled) {
    const v = pe.el;
    if (!(v instanceof HTMLVideoElement) || v.readyState < 2 || !v.videoWidth || v.seeking || this.waiting(pe)) return;
    const now = performance.now();
    if (pe.snap && now - (pe.snapAt ?? 0) < 10) return;
    const c = (pe.snap ??= document.createElement('canvas'));
    if (c.width !== v.videoWidth || c.height !== v.videoHeight) {
      c.width = v.videoWidth;
      c.height = v.videoHeight;
    }
    c.getContext('2d')?.drawImage(v, 0, 0);
    pe.snapAt = now;
  }

  /**
   * What to draw for a video item: its element when it has the frame, else the last frame it showed,
   * else the same from its twin (full preview ↔ scrub copy, so switching between them never blanks).
   */
  private frameOf(key: string, pe: Pooled | null | undefined): { src: CanvasImageSource; w: number; h: number } | null {
    const twin = key.endsWith('#s') ? key.slice(0, -2) : key + '#s';
    const live = (q: Pooled | null | undefined) => {
      const v = q?.el;
      return v instanceof HTMLVideoElement && v.readyState >= 2 && !v.seeking && v.videoWidth && !this.waiting(q) ? v : null;
    };
    const own = live(pe);
    if (own) return { src: own, w: own.videoWidth, h: own.videoHeight };
    // otherwise the newest picture there is (an old copy from before a scrub would jump back in time)
    const tw = this.pool.get(twin);
    let best: { src: CanvasImageSource; w: number; h: number; at: number } | null = null;
    const offer = (src: CanvasImageSource, w: number, h: number, at = 0) => {
      if (!best || at > best.at) best = { src, w, h, at };
    };
    if (pe?.snap) offer(pe.snap, pe.snap.width, pe.snap.height, pe.snapAt);
    const tv = live(tw);
    if (tv) offer(tv, tv.videoWidth, tv.videoHeight, tw!.frameAt);
    else if (tw?.snap) offer(tw.snap, tw.snap.width, tw.snap.height, tw.snapAt);
    return best;
  }

  /**
   * True when a visible video has nothing at all to show yet (a fresh element still loading) — keep the
   * previous picture then instead of flashing black. A seeking one shows its last frame meanwhile.
   */
  private frameNotReady(p: Project, t: number): boolean {
    const keys: [string, MediaInfo | undefined][] = [
      ...clipsAt(p, t).map((h) => [h.clip.id, this.media(p, h.clip.mediaId)] as [string, MediaInfo | undefined]),
      ...layersAt(p, t).map((v) => [v.id, this.media(p, v.mediaId)] as [string, MediaInfo | undefined]),
    ];
    for (const [key, m] of keys) {
      if (!m || m.kind !== 'video' || !m.previewPath || m.proxyState === 'building' || getState().offline[m.id]) continue;
      const useScrub = (this.scrubbing || this.reverse) && m.scrubPath && this.seeks;
      const k = useScrub ? key + '#s' : key;
      const pe = this.pool.get(k);
      if ((pe?.el as HTMLVideoElement | undefined)?.error) continue;
      if (!this.frameOf(k, pe)) return true;
    }
    return false;
  }

  /** Keep a secondary element (outgoing dissolve clip, upper-track clip) playing in sync with the clock. */
  private follow(pe: Pooled, want: number) {
    const el = pe.el;
    const r = playhead.get().rate;
    if (el.paused) {
      if (Math.abs(el.currentTime - want) > 0.05) el.currentTime = want;
      el.playbackRate = r;
      el.preservesPitch = false;
      this.start(pe);
      return;
    }
    const drift = el.currentTime - want;
    if (Math.abs(drift) > 0.3 * Math.max(1, r)) {
      el.currentTime = want;
      el.playbackRate = r;
      pe.nudging = false;
    } else if (!el.seeking) {
      // Elements on one sound card don't really drift (a few ms of reading jitter), so leave them alone —
      // touching the speed every frame is what crackles. Only a real slip (> 40 ms) is caught up, with a
      // gentle speed change (resampled, no pitch correction artefacts) until it's back within 5 ms.
      if (!pe.nudging && Math.abs(drift) > 0.04 * Math.max(1, r)) pe.nudging = true;
      else if (pe.nudging && Math.abs(drift) < 0.005 * Math.max(1, r)) pe.nudging = false;
      const want_r = pe.nudging ? r * (1 - Math.max(-0.03, Math.min(0.03, (drift / r) * 0.5))) : r;
      if (el.playbackRate !== want_r) el.playbackRate = want_r;
    }
  }

  private tick = (now: number) => {
    const st = getState();
    const p = playable(st.project);
    const total = totalDuration(p);
    let t = playhead.get().time;
    const dt = Math.min(0.25, (now - this.lastWall) / 1000);
    this.lastWall = now;
    const rate = playhead.get().rate;

    if (rate < 0) {
      // backwards: no element can play in reverse, so step the clock and show each frame by seeking
      // (the keyframe-dense scrub copies make that instant); sound stays silent
      for (const pe of this.pool.values()) if (!pe.el.paused) pe.el.pause();
      t = Math.max(0, t + dt * rate);
      playhead.set({ time: t });
      this.syncPaused(t);
      this.render();
      if (t <= 0) {
        this.pause();
        return;
      }
      this.raf = requestAnimationFrame(this.tick);
      return;
    }

    const hit = clipAt(p, t);
    const m = hit && this.media(p, hit.clip.mediaId);
    let usedVideoClock = false;

    if (hit && m && m.kind === 'video') {
      const pe = this.el(hit.clip.id, m, 'video');
      if (pe) {
        const v = pe.el as HTMLVideoElement;
        const want = hit.clip.in + (t - hit.start);
        if (this.activeClipId !== hit.clip.id) {
          this.activeClipId = hit.clip.id;
          if (Math.abs(v.currentTime - want) > 0.05) v.currentTime = want;
        }
        if (v.playbackRate !== rate) {
          v.playbackRate = rate;
          v.preservesPitch = false;
        }
        // (never play() an ended element: that rewinds it to 0 — happens when a fast shuttle overshoots the end)
        if (v.paused && !v.ended && v.readyState >= 2 && !v.seeking) this.start(pe);
        if (!v.error) {
          // the video element is the master clock; while it buffers/seeks, time holds
          if (!v.paused && !v.seeking) t = hit.start + (v.currentTime - hit.clip.in);
          usedVideoClock = true;
        }
        const local = t - hit.start;
        const d = clipDur(hit.clip);
        const mixIn = clipsAt(p, t).find((c) => c.clip.id === hit.clip.id)?.mix ?? 1;
        const g = hit.clip.muted || hit.clip.detached ? 0 : hit.clip.volume * mixIn * fadeGain(local, d, hit.clip.fadeIn, hit.clip.fadeOut);
        this.setVolume(pe, g, d - local);
        // at shuttle speeds the element moves several frames per tick: stop that much earlier
        if (v.currentTime >= hit.clip.out - (0.5 / p.settings.fps) * Math.max(1, rate) || v.ended) {
          v.pause();
          t = hit.start + d + 1e-4;
          usedVideoClock = true;
        }
      }
    } else this.activeClipId = hit?.clip.id ?? null;

    if (!usedVideoClock) t += dt * rate;

    // pause non-active clip elements, pre-roll the next one
    const starts = clipStarts(p);
    const keep = new Set<string>();
    // outgoing clip of a cross dissolve keeps playing under the incoming one
    const vis = clipsAt(p, t);
    if (vis.length > 1) {
      const inc = vis[vis.length - 1];
      for (const o of vis.slice(0, -1)) {
        const om = this.media(p, o.clip.mediaId);
        if (om?.kind !== 'video') continue;
        const pe = this.el(o.clip.id, om, 'video');
        if (!pe) continue;
        keep.add(o.clip.id);
        this.follow(pe, o.clip.in + (t - o.start));
        this.setVolume(pe, o.clip.muted || o.clip.detached ? 0 : o.clip.volume * (1 - inc.mix) * fadeGain(t - o.start, clipDur(o.clip), o.clip.fadeIn, o.clip.fadeOut));
      }
    }
    // upper video tracks
    for (const v of layerSpans(p)) {
      const vm = this.media(p, v.mediaId);
      if (vm?.kind !== 'video') continue;
      const local = t - v.start;
      if (local < -2 || local >= v.duration) continue;
      const pe = this.el(v.id, vm, 'video');
      if (!pe) continue;
      keep.add(v.id);
      if (local < 0) {
        const el = pe.el;
        const runUp = v.in + local;
        if (local > -WARM && rate === 1 && !el.seeking && runUp >= 0) {
          // run-up: a video element started cold at the cut freezes for a few frames while its decoder spins up.
          // So it starts early, silent and at full speed, from just before its In point (unseen until the cut) —
          // by the cut it's playing steadily, exactly in step.
          if (el.paused) {
            el.currentTime = runUp;
            el.playbackRate = 1;
            this.setVolume(pe, 0, 0);
            this.start(pe);
          } else if (Math.abs(el.currentTime - runUp) > 0.15) el.currentTime = runUp;
          else this.setVolume(pe, 0, 0);
        } else if (local > -WARM_CRAWL && rate === 1 && !el.seeking) {
          // nothing before its In point to run up on: crawl (1/16 speed) from the In point instead
          if (el.paused) {
            if (Math.abs(el.currentTime - v.in) > 0.02) el.currentTime = v.in;
            el.playbackRate = 0.0625;
            this.setVolume(pe, 0, 0);
            this.start(pe);
          }
        } else if (el.paused && !el.seeking && Math.abs(el.currentTime - v.in) > 0.05) el.currentTime = v.in; // pre-roll
        continue;
      }
      this.follow(pe, v.in + local);
      this.setVolume(pe, v.muted || v.detached ? 0 : v.volume * fadeGain(local, v.duration, v.sndIn ?? v.fadeIn, v.sndOut ?? v.fadeOut, !!v.sndIn, !!v.sndOut), v.duration - local);
    }
    if (hit) {
      keep.add(hit.clip.id);
      const next = p.clips[hit.index + 1];
      if (next) {
        keep.add(next.id);
        const nm = this.media(p, next.mediaId);
        const remain = starts[hit.index + 1] - t;
        if (nm?.kind === 'video' && remain < 2) {
          const pe = this.el(next.id, nm, 'video');
          if (pe && pe.el.paused && Math.abs(pe.el.currentTime - next.in) > 0.05 && !pe.el.seeking) pe.el.currentTime = next.in;
        }
      }
    }

    // audio items
    for (const a of audioSpans(p)) {
      const am = this.media(p, a.mediaId);
      const local = t - a.start;
      const active = local >= 0 && local < a.duration;
      const tail = local >= a.duration && local < a.duration + TAIL; // just past its end: fading out, still running
      const soon = (local > -2 && local < a.duration) || tail;
      if (!am || !soon) continue;
      keep.add(a.id);
      const pe = this.el(a.id, am, 'audio'); // a video's sound plays from an <audio> element (no second picture decode)
      if (!pe) continue;
      const vol = a.muted ? 0 : a.volume * fadeGain(Math.max(0, local), a.duration, a.fadeIn, a.fadeOut, a.eqIn, a.eqOut);
      if (active) {
        this.follow(pe, a.in + local);
        this.setChan(pe, a.chan);
        this.setVolume(pe, vol, a.duration - local);
      } else if (tail) {
        if (!pe.el.paused) this.setVolume(pe, 0, 0); // stopping it mid-waveform would click: it's silent by now
      } else if (local > -LEAD && a.in + local >= 0 && rate === 1) {
        // a sound element takes a moment to start: run it silently just before its start, so at the cut its
        // sound is already flowing and only has to fade in (no gap, no hard onset)
        this.follow(pe, a.in + local);
        this.setChan(pe, a.chan);
        this.setVolume(pe, vol, Infinity, -local);
      } else if (!pe.el.paused) pe.el.pause();
      else if (local < 0 && !pe.el.seeking && Math.abs(pe.el.currentTime - a.in) > 0.05) pe.el.currentTime = a.in; // pre-roll
    }

    for (const [k, pe] of this.pool) {
      if (!keep.has(k)) {
        if (!pe.el.paused) pe.el.pause();
        if (!this.isNear(p, k, t)) this.dispose(k);
      }
    }

    if (t >= total) {
      playhead.set({ time: total });
      this.pause();
      return;
    }
    playhead.set({ time: t });
    this.render();
    this.raf = requestAnimationFrame(this.tick);
  };

  private isNear(p: Project, key: string, t: number) {
    key = key.replace(/#s$/, '');
    const starts = clipStarts(p);
    const i = p.clips.findIndex((c) => c.id === key);
    if (i >= 0) return Math.abs(starts[i] - t) < 30 || (t >= starts[i] && t < starts[i] + clipDur(p.clips[i]));
    const v = layerSpans(p).find((x) => x.id === key);
    if (v) return t > v.start - 10 && t < layerEnd(v);
    const a = audioSpans(p).find((x) => x.id === key);
    return !!a && t > a.start - 10 && t < a.start + a.duration;
  }

  // ---------- rendering ----------
  requestRender() {
    if (this.renderQueued || playhead.get().playing) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      if (!playhead.get().playing) {
        this.syncPaused(getState().peek?.t ?? playhead.get().time);
        this.render();
      }
    });
  }

  render() {
    const c = this.canvas;
    const ctx = this.ctx;
    if (!c || !ctx) return;
    const st = getState();
    const p = playable(st.project);
    const W = c.width;
    const H = c.height;
    const total = totalDuration(p);
    let t = st.peek && !playhead.get().playing ? st.peek.t : playhead.get().time;
    if (total > 0 && t >= total) t = total - 0.5 / p.settings.fps; // show the last frame at the end

    // canvas was resized → its content is gone
    if (W !== this.lastW || H !== this.lastH) {
      this.lastW = W;
      this.lastH = H;
      this.hasFrame = false;
    }
    // video still seeking/decoding: keep showing the previous frame instead of flashing black;
    // the element's 'seeked'/'loadeddata' event triggers the next render
    if (this.hasFrame && this.frameNotReady(p, t)) return;

    ctx.save();
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = p.settings.bg;
    ctx.fillRect(0, 0, W, H);

    for (const h of isTrackOff(p, 'v1') ? [] : clipsAt(p, t)) {
      if (h.mix < 1 && knownLook(h.clip.disStyle) === 'glitch') {
        // a dissolve look: the incoming clip on its own canvas, then both shots through the look
        const b = this.lookB;
        if (b.width !== W || b.height !== H) {
          b.width = W;
          b.height = H;
        }
        const bx = b.getContext('2d')!;
        bx.globalAlpha = 1;
        bx.globalCompositeOperation = 'source-over';
        bx.fillStyle = p.settings.bg;
        bx.fillRect(0, 0, W, H);
        this.drawClip(bx, p, h.clip, t - h.start, W, H, 1);
        this.drawLook(ctx, b, h.mix, W, H, p.settings.width, p.settings.height);
        continue;
      }
      if (h.mix < 1) {
        // incoming clip of a dissolve: blend the whole frame (incl. letterbox) like export's xfade
        ctx.globalAlpha = h.mix;
        ctx.fillStyle = p.settings.bg;
        ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = 1;
      }
      this.drawClip(ctx, p, h.clip, t - h.start, W, H, h.mix);
    }
    for (const v of layersAt(p, t)) this.drawLayer(ctx, p, v, t, W, H);
    // timeline look: one LUT over all video tracks (titles and graphics stay as they are)
    const look = p.look?.lut ? getLut(p.look.lut) : null;
    if (look) {
      const out = lutGL.apply(ctx.canvas, W, H, look, p.look!.mix ?? 1);
      if (out) {
        ctx.save();
        ctx.globalCompositeOperation = 'copy';
        ctx.globalAlpha = 1;
        ctx.drawImage(out, 0, 0, W, H);
        ctx.restore();
      }
    }
    this.hasFrame = true;

    const { blurs, imageLayers, textLayers } = overlayOrder(p);
    const active = (o: { start: number; duration: number }) => t >= o.start && t < o.start + o.duration;
    // stopped with a title/graphic selected: show it fully even inside its fade, so you see what you type
    const sel = getState().selection;
    const held = !playhead.get().playing && sel?.kind === 'overlay' ? sel.id : null;
    const gain = (o: { id: string; start: number; duration: number; fadeIn: number; fadeOut: number }) =>
      o.id === held ? 1 : fadeGain(t - o.start, o.duration, o.fadeIn, o.fadeOut);
    for (const b of blurs) if (active(b) && b.type === 'blur') this.drawBlur(ctx, b, W, H, t, p.settings.height);
    for (const g of p.overlays) if (g.type === 'grain' && active(g)) drawGrain(ctx, g, W, H, t, p.settings.fps, p.settings.height, 1);
    for (const layer of imageLayers)
      for (const o of layer) {
        if (!active(o) || o.type !== 'image') continue;
        const m = this.media(p, o.mediaId);
        if (m && getState().offline[m.id]) continue; // a missing graphic just isn't there; the timeline shows why
        const bmp = m && getBitmap(m);
        if (bmp) drawImageItem(ctx, o, bmp, W, H, gain(o));
      }
    for (const layer of textLayers)
      for (const o of layer) {
        if (!active(o) || o.type !== 'text') continue;
        drawText(ctx, o, W, H, gain(o));
      }
    ctx.restore();
  }

  private drawLayer(ctx: CanvasRenderingContext2D, p: Project, v: LayerClip, t: number, W: number, H: number) {
    const m = this.media(p, v.mediaId);
    if (!m) return;
    if (getState().offline[m.id]) {
      const b = layerBox(v, m, W, H);
      return this.drawOffline(ctx, m.name, b.x, b.y, b.w, b.h);
    }
    let src: CanvasImageSource | null = null;
    if (m.kind === 'image') src = getBitmap(m) ?? null;
    else if (m.kind === 'video') {
      const pe = this.vid(v.id, m);
      src = pe ? (this.frameOf(this.keyOf(v.id, m), pe)?.src ?? null) : null;
    }
    if (!src) return;
    const b = layerBox(v, m, W, H);
    src = withLut(src, v.fx, b.w, b.h);
    const graded = v.fx && !isNeutralFx(v.fx) ? this.gradeLayer(src, v.fx, b.w, b.h, H, p.settings.height) : null;
    ctx.save();
    ctx.globalAlpha = v.opacity * fadeGain(t - v.start, v.duration, v.fadeIn, v.fadeOut);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(graded ?? src, b.x, b.y, b.w, b.h);
    ctx.restore();
  }

  private layerCanvas = document.createElement('canvas');
  private layerTmp = document.createElement('canvas');
  /** An upper-track clip with its color and effects, at the size it is drawn (same steps as export: grade, vignette, blur, pixel blocks). */
  private gradeLayer(src: CanvasImageSource, fx: ColorFx, bw: number, bh: number, H: number, projH: number): HTMLCanvasElement | null {
    const w = Math.max(1, Math.round(bw));
    const h = Math.max(1, Math.round(bh));
    if (w > 8192 || h > 8192) return null;
    const c = this.layerCanvas;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const x = c.getContext('2d')!;
    x.save();
    x.globalCompositeOperation = 'copy';
    const filters: string[] = [];
    if (fx.contrast !== 1) filters.push(`contrast(${fx.contrast})`);
    if (fx.saturation !== 1) filters.push(`saturate(${fx.saturation})`);
    if ((fx.blur ?? 0) > 0) filters.push(`blur(${(fx.blur ?? 0) * (H / 1080)}px)`);
    x.filter = filters.join(' ') || 'none';
    x.imageSmoothingQuality = 'high';
    x.drawImage(src, 0, 0, w, h);
    x.filter = 'none';
    x.globalCompositeOperation = 'source-atop';
    if (fx.brightness !== 0) {
      x.globalCompositeOperation = fx.brightness > 0 ? 'lighter' : 'source-atop';
      x.globalAlpha = Math.abs(fx.brightness);
      x.fillStyle = fx.brightness > 0 ? '#fff' : '#000';
      x.fillRect(0, 0, w, h);
      x.globalAlpha = 1;
      x.globalCompositeOperation = 'source-atop';
    }
    if (fx.vignette > 0) {
      const r = Math.hypot(w, h) / 2;
      const grad = x.createRadialGradient(w / 2, h / 2, r * (0.75 - fx.vignette * 0.45), w / 2, h / 2, r);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(0,0,0,${0.35 + fx.vignette * 0.6})`);
      x.fillStyle = grad;
      x.fillRect(0, 0, w, h);
    }
    // 'lighter' also lights up transparent pixels: keep only the clip's own shape
    x.globalCompositeOperation = 'destination-in';
    x.drawImage(src, 0, 0, w, h);
    x.restore();
    if ((fx.pixelate ?? 0) >= 2) {
      const n = Math.max(2, (blockPx(fx.pixelate ?? 0, projH) * H) / projH);
      const cols = Math.max(1, Math.ceil(w / n));
      const rows = Math.max(1, Math.ceil(h / n));
      const t = this.layerTmp;
      t.width = cols;
      t.height = rows;
      const tx = t.getContext('2d')!;
      tx.imageSmoothingQuality = 'high';
      tx.drawImage(c, 0, 0, cols, rows);
      x.save();
      x.globalCompositeOperation = 'copy';
      x.imageSmoothingEnabled = false;
      x.drawImage(t, 0, 0, cols, rows, 0, 0, cols * n, rows * n);
      x.restore();
    }
    return c;
  }

  private drawClip(ctx: CanvasRenderingContext2D, p: Project, clip: VideoClip, local: number, W: number, H: number, mix = 1) {
    const m = this.media(p, clip.mediaId);
    if (!m) return;
    if (getState().offline[m.id]) {
      ctx.save();
      ctx.globalAlpha = mix;
      this.drawOffline(ctx, m.name, 0, 0, W, H);
      ctx.restore();
      return;
    }
    let src: CanvasImageSource | null = null;
    let sw = m.width;
    let sh = m.height;
    if (m.kind === 'image') {
      const b = getBitmap(m);
      if (b) {
        src = b;
        sw = b.width;
        sh = b.height;
      }
    } else if (m.kind === 'video') {
      const pe = this.vid(clip.id, m);
      const f = pe ? this.frameOf(this.keyOf(clip.id, m), pe) : null;
      if (f) {
        src = f.src;
        sw = f.w;
        sh = f.h;
      } else if (!m.previewPath || m.proxyState === 'building') {
        const pr = getState().proxyProgress[m.id] ?? 0;
        ctx.fillStyle = '#888';
        ctx.font = `${Math.round(H / 30)}px system-ui`;
        ctx.textAlign = 'center';
        ctx.fillText(`Preparing preview… ${Math.round(pr * 100)}%`, W / 2, H / 2);
        return;
      }
    }
    if (!src || !sw || !sh) return;

    const scale = clip.fit === 'fill' ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    const g = fadeGain(local, clipDur(clip), clip.fadeIn, clip.fadeOut) * mix;
    const fx = clip.fx;
    src = withLut(src, fx, Math.min(dw, sw), Math.min(dh, sh));

    ctx.save();
    ctx.globalAlpha = g;
    const filters: string[] = [];
    if (fx.contrast !== 1) filters.push(`contrast(${fx.contrast})`);
    if (fx.saturation !== 1) filters.push(`saturate(${fx.saturation})`);
    ctx.filter = filters.join(' ') || 'none';
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh);
    ctx.filter = 'none';
    if (fx.brightness !== 0) {
      ctx.globalCompositeOperation = fx.brightness > 0 ? 'lighter' : 'source-over';
      ctx.globalAlpha = Math.abs(fx.brightness) * g;
      ctx.fillStyle = fx.brightness > 0 ? '#fff' : '#000';
      ctx.fillRect(Math.max(0, (W - dw) / 2), Math.max(0, (H - dh) / 2), Math.min(W, dw), Math.min(H, dh));
      ctx.globalCompositeOperation = 'source-over';
    }
    if (fx.vignette > 0) {
      const r = Math.hypot(W, H) / 2;
      const grad = ctx.createRadialGradient(W / 2, H / 2, r * (0.75 - fx.vignette * 0.45), W / 2, H / 2, r);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(0,0,0,${0.35 + fx.vignette * 0.6})`);
      ctx.globalAlpha = g;
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();
    // whole-frame blur / pixelate (same order as export: applied to the full padded frame)
    const k = H / 1080;
    if ((fx.blur ?? 0) > 0 || (fx.pixelate ?? 0) >= 2) this.processFrame(ctx, W, H, (fx.blur ?? 0) * k, (fx.pixelate ?? 0) >= 2 ? (blockPx(fx.pixelate ?? 0, p.settings.height) * H) / p.settings.height : 0);
  }

  /** Whole-frame blur and/or pixelate (same order as export: blur first, then pixel blocks). */
  private processFrame(ctx: CanvasRenderingContext2D, W: number, H: number, blurPx: number, pixN: number) {
    const s = this.scratch;
    if (s.width !== W || s.height !== H) {
      s.width = W;
      s.height = H;
    }
    const sx = s.getContext('2d')!;
    sx.globalCompositeOperation = 'copy';
    let src: CanvasImageSource = ctx.canvas;
    if (blurPx > 0) {
      sx.filter = `blur(${blurPx}px)`;
      sx.drawImage(src, 0, 0);
      sx.filter = 'none';
      src = s;
    }
    if (pixN) this.pixelateInto(sx, src, W, H, pixN);
    sx.globalCompositeOperation = 'source-over';
    ctx.drawImage(s, 0, 0);
  }

  private lookA = document.createElement('canvas');
  private lookB = document.createElement('canvas');
  private lookT = document.createElement('canvas');

  /** Signal Loss (src/shared/transitions.ts; the export draws the same tears in main/looks.ts).
   *  ctx holds the outgoing shot A, b the incoming B; q = 0 → 1. OW×OH is the output size the bands are in. */
  private drawLook(ctx: CanvasRenderingContext2D, b: HTMLCanvasElement, q: number, W: number, H: number, OW: number, OH: number) {
    const k = H / OH; // output px → canvas px
    const fit = (c: HTMLCanvasElement, w: number, h: number) => {
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      return c.getContext('2d')!;
    };
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    ctx.globalCompositeOperation = 'source-over';
    {
      const a = fit(this.lookA, W, H);
      a.globalCompositeOperation = 'copy';
      a.drawImage(ctx.canvas, 0, 0);
      const t = this.lookT;
      for (let j = 0; j < GL.bands; j++) {
        // same rows as the export (output rows → canvas)
        const y0 = Math.round((Math.ceil((j * OH) / GL.bands) * H) / OH);
        const y1 = Math.round((Math.ceil(((j + 1) * OH) / GL.bands) * H) / OH);
        const bh = y1 - y0;
        if (bh <= 0) continue;
        const g = GL.band(j, q);
        const src = g.b ? b : this.lookA;
        const dx = Math.round(g.dx * OW) * k;
        const sp = Math.round(g.split * OW) * k;
        if (!sp) {
          shifted(ctx, src, y0, bh, dx, W, y0);
          continue;
        }
        // colour split: red, green and blue sampled at their own offsets, added back together
        const tx = fit(t, W, bh);
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = '#000';
        ctx.fillRect(0, y0, W, bh);
        for (const [col, off] of [['#f00', dx - sp], ['#0f0', dx], ['#00f', dx + sp]] as const) {
          tx.globalCompositeOperation = 'copy';
          shifted(tx, src, y0, bh, off, W, 0);
          tx.globalCompositeOperation = 'multiply';
          tx.fillStyle = col;
          tx.fillRect(0, 0, W, bh);
          ctx.globalCompositeOperation = 'lighter';
          ctx.drawImage(t, 0, y0);
        }
        ctx.globalCompositeOperation = 'source-over';
      }
    }
    ctx.restore();
  }

  /** Pixel blocks of size n on a grid anchored at the frame origin (matches export). */
  private pixelateInto(sx: CanvasRenderingContext2D, src: CanvasImageSource, W: number, H: number, n: number) {
    const cols = Math.ceil(W / n);
    const rows = Math.ceil(H / n);
    const pc = this.pixC;
    if (pc.width !== cols || pc.height !== rows) {
      pc.width = cols;
      pc.height = rows;
    }
    const px = pc.getContext('2d')!;
    px.imageSmoothingEnabled = true;
    px.imageSmoothingQuality = 'high';
    px.drawImage(src, 0, 0, cols * n, rows * n, 0, 0, cols, rows);
    sx.globalCompositeOperation = 'copy';
    sx.imageSmoothingEnabled = false;
    sx.drawImage(pc, 0, 0, cols * n, rows * n);
    sx.imageSmoothingEnabled = true;
  }

  private drawBlur(ctx: CanvasRenderingContext2D, b: BlurItem, W: number, H: number, t: number, outH: number) {
    if (!b.shapes.length) return;
    const s = this.scratch;
    if (s.width !== W || s.height !== H) {
      s.width = W;
      s.height = H;
    }
    const sx = s.getContext('2d')!;
    const k = H / 1080;
    let [dx, dy] = trackOffset(b, t);
    const mc = this.maskC;
    if (mc.width !== W || mc.height !== H) {
      mc.width = W;
      mc.height = H;
    }
    const mx = mc.getContext('2d')!;
    mx.clearRect(0, 0, W, H);
    if (b.mode === 'pixelate') {
      const n = (blockPx(b.strength, outH) * H) / outH;
      dx = (Math.round((dx * W) / n) * n) / W;
      dy = (Math.round((dy * H) / n) * n) / H;
      this.pixelateInto(sx, this.canvas!, W, H, n);
      drawBlockMask(mx, b, W, H, n, 0, 0, W, H, dx, dy);
    } else {
      sx.globalCompositeOperation = 'copy';
      sx.filter = `blur(${b.strength * k}px)`;
      sx.drawImage(this.canvas!, 0, 0);
      sx.filter = 'none';
      drawMaskAlpha(mx, b, W, H, -dx * W, -dy * H);
    }
    sx.globalCompositeOperation = 'destination-in';
    sx.drawImage(mc, 0, 0);
    sx.globalCompositeOperation = 'source-over';
    ctx.drawImage(s, 0, 0);
  }

}

export const engine = new Engine();
export type { AudioItem };

/** A band of src (rows y0..y0+h) drawn at dy, sampled dx to the right (out(x) = src(x + dx)); the edge smears
 *  into the gap, like FFmpeg's displace=edge=smear. */
function shifted(c: CanvasRenderingContext2D, src: CanvasImageSource, y0: number, h: number, dx: number, W: number, dy: number) {
  c.drawImage(src, 0, y0, W, h, -dx, dy, W, h);
  const prev = c.globalCompositeOperation;
  if (prev === 'copy') c.globalCompositeOperation = 'source-over';
  if (dx > 0) c.drawImage(src, W - 1, y0, 1, h, W - dx, dy, dx, h);
  else if (dx < 0) c.drawImage(src, 0, y0, 1, h, 0, dy, -dx, h);
  c.globalCompositeOperation = prev;
}
