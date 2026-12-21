import { NEUTRAL_FX } from '../../shared/types';
import { knownLook } from '../../shared/transitions';
import type { AafEvent, AafJob, AafTrack, AudioItem, Codec, ExportKind, ImageFormat, ExportClip, ExportJob, ExportLayer, GrainItem, OverlayItem, Project, Quality, VideoClip } from '../../shared/types';
import { blurRegion, drawBlockMask, drawImageItem, drawMaskAlpha, drawText, loadBitmap } from './raster';
import { api, uid } from './store';
import { cubeText, loadLut, lutName } from './luts';
import { isTrackOff, playable, blockPx, clipDur, clipStarts, layerBox, audioLanes, audioSpans, layerSpans, layoutV1, overlayOrder, totalDuration, trackOffset, xfadeAt } from './timeline';

export interface ExportOptions {
  outPath: string;
  width: number;
  height: number;
  fps: number;
  codec: Codec;
  quality: Quality;
  hardware: boolean;
  lossless: boolean;
  /** export only this part of the timeline (In/Out) */
  range?: { start: number; end: number } | null;
  /** fade the sound in/out at the very start/end of the export, s */
  edgeFade?: number;
  loudness?: { i: number; tp: number } | null;
  /** export without any LUT (clip LUTs and the timeline look) */
  noLuts?: boolean;
  /** movie (default), one still at range.start, an image sequence (outPath = folder) or a GIF */
  kind?: ExportKind;
  image?: ImageFormat;
  gif?: { fps: number; loop: boolean };
}

/** A clip's own sound, moved to the Audio track and left exactly as it was (still a plain join). */
const pristineSound = (p: Project, a: AudioItem) =>
  !!a.link && p.clips.some((c) => c.id === a.link) && !!a.lk && Math.abs(a.lk.off) < 1e-6 && Math.abs(a.lk.endOff) < 1e-6 && Math.abs(a.lk.slip) < 1e-6 && a.volume === 1 && !a.muted && !a.fadeIn && !a.fadeOut && (!a.chan || a.chan === 'st');

/** The part [s, e] of a project as a project of its own (time 0 = s): what an In/Out export renders. */
export function cropProject(src: Project, s: number, e: number): Project {
  const p: Project = structuredClone(src);
  delete p.marks;
  const starts = clipStarts(src);
  const clips: VideoClip[] = [];
  const placedAt: { c: VideoClip; s: number }[] = [];
  src.clips.forEach((c, i) => {
    const a = starts[i];
    const b = a + clipDur(c);
    if (b <= s + 1e-6 || a >= e - 1e-6) return;
    // a cut inside a cross dissolve keeps only the clip that carries on
    if (i + 1 < src.clips.length && starts[i + 1] <= s + 1e-6) return;
    if (i > 0 && a > s && starts[i - 1] + clipDur(src.clips[i - 1]) >= e - 1e-6) return;
    const cc = structuredClone(c);
    const cutL = Math.max(0, s - a);
    const cutR = Math.max(0, b - e);
    cc.in += cutL;
    cc.out -= cutR;
    if (cutL > 0) cc.fadeIn = 0;
    if (cutR > 0) cc.fadeOut = 0;
    if (!clips.length) cc.xfade = 0;
    placedAt.push({ c: cc, s: Math.max(a, s) - s }); // black in front stays as on the original timeline
    clips.push(cc);
  });
  layoutV1(p, placedAt);
  const cut = <T extends { start: number; duration: number; fadeIn: number; fadeOut: number }>(o: T, hasIn: boolean): T | null => {
    const a = o.start;
    const b = o.start + o.duration;
    if (b <= s + 1e-6 || a >= e - 1e-6) return null;
    const x = structuredClone(o);
    const cutL = Math.max(0, s - a);
    x.start = Math.max(a, s) - s;
    x.duration = Math.min(b, e) - Math.max(a, s);
    if (hasIn) (x as unknown as { in: number }).in += cutL;
    if (cutL > 0) x.fadeIn = 0;
    if (b > e) x.fadeOut = 0;
    return x;
  };
  p.vclips = src.vclips.map((v) => cut(v, true)).filter((v): v is NonNullable<typeof v> => !!v);
  p.audio = src.audio.map((a) => cut(a, true)).filter((a): a is NonNullable<typeof a> => !!a);
  p.overlays = src.overlays
    .map((o) => {
      const x = cut(o, false);
      if (x?.type === 'blur' && x.track) x.track = { ...x.track, t0: x.track.t0 - s, anchor: x.track.anchor - s };
      return x;
    })
    .filter((o): o is NonNullable<typeof o> => !!o);
  return p;
}

/** Lossless (stream copy) join is possible when nothing requires re-encoding. */
export function losslessEligible(p: Project): { ok: boolean; reason?: string } {
  if (p.tracksOff?.length) return { ok: false, reason: 'Some tracks are switched off' };
  if (!p.clips.length) return { ok: false, reason: 'No clips' };
  if (p.overlays.length || p.audio.some((a) => !pristineSound(p, a)) || p.vclips.length) return { ok: false, reason: 'Titles, graphics, FX, upper video tracks or extra audio need re-encoding' };
  if (p.clips.some((c, i) => xfadeAt(p, i) > 0)) return { ok: false, reason: 'Cross dissolves need re-encoding' };
  if (p.clips.some((c) => (c.gap ?? 0) > 0)) return { ok: false, reason: 'Black gaps need re-encoding' };
  const ms = p.clips.map((c) => p.media.find((m) => m.id === c.mediaId)!);
  if (ms.some((m) => !m || m.kind !== 'video')) return { ok: false, reason: 'Still images need re-encoding' };
  const a = ms[0];
  const same = ms.every((m) => m.vcodec === a.vcodec && m.width === a.width && m.height === a.height && Math.abs(m.fps - a.fps) < 0.01 && m.pixFmt === a.pixFmt && m.acodec === a.acodec && m.sampleRate === a.sampleRate);
  if (!same) return { ok: false, reason: 'Clips differ in codec, size or frame rate' };
  const edited = p.clips.some((c) => c.volume !== 1 || c.muted || c.fadeIn || c.fadeOut || c.fx.brightness || c.fx.contrast !== 1 || c.fx.saturation !== 1 || c.fx.vignette || c.fx.blur || c.fx.pixelate || c.fx.lut) || !!p.look?.lut;
  if (edited) return { ok: false, reason: 'Effects, fades or volume changes need re-encoding' };
  return { ok: true };
}

export function exportClips(p: Project): ExportClip[] {
  return p.clips.flatMap((c, i) => {
    const m = p.media.find((x) => x.id === c.mediaId)!;
    // black filler in front of the clip (empty space on Video 1)
    const gap: ExportClip[] = (c.gap ?? 0) > 0
      ? [{ path: '', kind: 'image', gap: true, in: 0, dur: c.gap!, hasAudio: false, volume: 0, muted: true, fadeIn: 0, fadeOut: 0, fit: 'fit', fx: { ...NEUTRAL_FX }, xfade: 0 }]
      : [];
    return [...gap, {
      path: m.path,
      kind: m.kind === 'image' ? 'image' : 'video',
      in: c.in,
      dur: clipDur(c),
      hasAudio: m.hasAudio,
      volume: c.volume,
      muted: c.muted || !!c.detached, // its sound is exported from the Audio track instead
      fadeIn: c.fadeIn,
      fadeOut: c.fadeOut,
      fit: c.fit,
      fx: c.fx,
      xfade: xfadeAt(p, i),
      ...(knownLook(c.disStyle) !== 'fade' && xfadeAt(p, i) > 0 ? { xstyle: knownLook(c.disStyle) } : {}),
    }];
  });
}

/** Default AAF handle when a sound has none of its own, seconds. */
export const AAF_HANDLES = [0, 1, 2, 5, 10];

/**
 * The sound of a project as AAF tracks for a mix (Pro Tools): Video 1 sound, then each upper video track, then each
 * audio track — in the timeline's order. Overlaps on one track are crossfades only where the edit has a dissolve;
 * any other overlap moves the later sound to a track of its own below.
 */
export function aafJob(full: Project, o: { range?: { start: number; end: number } | null; handle: number; name: string }): AafJob {
  full = playable(full);
  const p = o.range ? cropProject(full, o.range.start, o.range.end) : full;
  const total = o.range ? o.range.end - o.range.start : totalDuration(p);
  const media = (id: string) => p.media.find((m) => m.id === id);
  type Ev = AafEvent & { x: boolean }; // x: crossfades with the sound before it
  const ev = (mediaId: string, s: { start: number; in: number; dur: number; volume: number; fadeIn: number; fadeOut: number; handle?: number; chan?: AafEvent['chan'] }, x: boolean): Ev | null => {
    const m = media(mediaId);
    if (!m || m.kind !== 'video' && m.kind !== 'audio' || !m.hasAudio || s.volume <= 0) return null;
    const dur = Math.min(s.dur, total - s.start);
    if (dur <= 1e-3) return null;
    return { path: m.path, name: m.name.replace(/\.[^.]+$/, ''), srcDur: m.duration, srcChannels: m.channels ?? 2, start: s.start, in: s.in, dur, volume: s.volume, fadeIn: Math.min(s.fadeIn, dur), fadeOut: Math.min(s.fadeOut, dur), chan: s.chan, handle: Math.max(0, s.handle ?? o.handle), x };
  };
  /** one timeline track → one or more AAF tracks with no overlaps except crossfades */
  const rows = (name: string, evs: (Ev | null)[]): AafTrack[] => {
    const out: Ev[][] = [];
    for (const e of evs.filter((e): e is Ev => !!e).sort((a, b) => a.start - b.start)) {
      const endOf = (row: Ev[]) => row[row.length - 1].start + row[row.length - 1].dur;
      // a crossfade stays with the sound it fades from; anything else takes the first free track
      let r = e.x ? out.findIndex((row) => endOf(row) > e.start + 1e-6 && endOf(row) - e.start < Math.min(row[row.length - 1].dur, e.dur) - 1e-6) : -1;
      if (r < 0) r = out.findIndex((row) => e.start >= endOf(row) - 1e-6);
      if (r < 0) r = out.push([]) - 1;
      out[r].push(e);
    }
    return out.map((evs, i) => ({ name: i ? `${name} ${i + 1}` : name, events: evs.map(({ x: _x, ...e }) => e) }));
  };
  const tracks: AafTrack[] = [];
  // Video 1: its clips' own sound (a dissolve overlaps them)
  const starts = clipStarts(p);
  tracks.push(...rows('V1', p.clips.map((c, i) => (c.muted || c.detached ? null : ev(c.mediaId, { start: starts[i], in: c.in, dur: clipDur(c), volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut, handle: c.handle }, xfadeAt(p, i) > 0)))));
  // upper video tracks
  const ls = layerSpans(p);
  for (const t of [...new Set(ls.map((v) => v.track))].sort((a, b) => a - b))
    tracks.push(...rows(`V${t}`, ls.filter((v) => v.track === t).map((v) => (v.muted || v.detached ? null : ev(v.mediaId, { start: v.start, in: v.in, dur: v.duration, volume: v.volume, fadeIn: v.sndIn ?? v.fadeIn, fadeOut: v.sndOut ?? v.fadeOut, handle: v.handle }, !!v.sndIn)))));
  // audio tracks
  const lanes = audioLanes(p);
  const spans = audioSpans(p);
  for (const l of [...new Set(spans.map((a) => lanes.get(a.id) ?? 0))].sort((a, b) => a - b))
    tracks.push(...rows(`A${l + 1}`, spans.filter((a) => (lanes.get(a.id) ?? 0) === l).map((a) => (a.muted ? null : ev(a.mediaId, { start: a.start, in: a.in, dur: a.duration, volume: a.volume, fadeIn: a.fadeIn, fadeOut: a.fadeOut, handle: a.handle, chan: a.chan }, !!a.eqIn)))));
  return { name: o.name, fps: p.settings.fps, tcStart: 3600, tracks: tracks.filter((t) => t.events.length) };
}

/** An export job that writes only the AAF (the main process renders the media and the file). */
export async function prepareAafJob(full: Project, o: { outPath: string; range?: { start: number; end: number } | null; handle: number; name: string }): Promise<ExportJob> {
  const aaf = aafJob(full, o);
  if (!aaf.tracks.length) throw new Error('There is no sound to export — every clip is silent, muted or switched off.');
  const s = full.settings;
  return {
    jobId: uid(), tmpDir: await api.prepareExport(), outPath: o.outPath, width: s.width, height: s.height, fps: s.fps, bg: s.bg,
    codec: 'h264', quality: 'high', hardware: false, lossless: false, total: o.range ? o.range.end - o.range.start : totalDuration(playable(full)),
    clips: [], vclips: [], layers: [], blurs: [], audio: [], kind: 'aaf', aaf,
  };
}

async function toPng(c: OffscreenCanvas): Promise<ArrayBuffer> {
  c.getContext('2d'); // a canvas must have a context before it can be encoded (no-op if it already has one)
  const b = await c.convertToBlob({ type: 'image/png' });
  return b.arrayBuffer();
}

export async function prepareJob(full: Project, o: ExportOptions, onStage: (s: string, prog?: number) => void): Promise<ExportJob> {
  full = playable(full); // switched-off tracks are not exported
  const tmpDir = await api.prepareExport();
  const W = o.width;
  const H = o.height;
  const p = o.range ? cropProject(full, o.range.start, o.range.end) : full;
  const total = o.range ? o.range.end - o.range.start : totalDuration(p);
  const job: ExportJob = {
    jobId: uid(),
    tmpDir,
    outPath: o.outPath,
    width: W,
    height: H,
    fps: o.fps,
    bg: p.settings.bg,
    codec: o.codec,
    quality: o.quality,
    hardware: o.hardware,
    lossless: o.lossless,
    total,
    clips: [],
    vclips: [],
    layers: [],
    blurs: [],
    audio: [],
    edgeFade: o.edgeFade || undefined,
    loudness: o.loudness ?? undefined,
    hideBase: isTrackOff(full, 'v1') || undefined,
    mask: full.settings.mask && full.settings.mask.burn !== false ? { aspect: full.settings.mask.aspect, opacity: full.settings.mask.opacity } : undefined,
  };

  job.clips = exportClips(p);
  for (const a of audioSpans(p)) {
    if (a.muted || a.volume <= 0) continue;
    if (o.lossless && pristineSound(p, a)) continue; // a lossless join copies the clips' own sound
    const m = p.media.find((x) => x.id === a.mediaId)!;
    job.audio.push({ path: m.path, start: a.start, in: a.in, dur: a.duration, volume: a.volume, fadeIn: a.fadeIn, fadeOut: a.fadeOut, eqIn: a.eqIn, eqOut: a.eqOut, chan: a.chan, mono: m.channels === 1 || undefined });
  }
  // bottom track first
  for (const v of [...layerSpans(p)].sort((a, b) => a.track - b.track || a.start - b.start)) {
    const m = p.media.find((x) => x.id === v.mediaId);
    if (!m || v.start >= total) continue;
    const b = layerBox(v, m, W, H);
    const w = Math.max(2, Math.round(b.w / 2) * 2);
    const h = Math.max(2, Math.round(b.h / 2) * 2);
    const dur = Math.min(v.duration, total - v.start);
    if (v.opacity > 0) job.vclips.push({ path: m.path, kind: m.kind === 'image' ? 'image' : 'video', start: v.start, in: v.in, dur, x: Math.round(b.x), y: Math.round(b.y), w, h, opacity: v.opacity, fadeIn: v.fadeIn, fadeOut: v.fadeOut, fx: v.fx });
    if (m.kind === 'video' && m.hasAudio && !v.muted && !v.detached && v.volume > 0)
      job.audio.push({ path: m.path, start: v.start, in: v.in, dur, volume: v.volume, fadeIn: v.sndIn ?? v.fadeIn, fadeOut: v.sndOut ?? v.fadeOut, eqIn: !!v.sndIn, eqOut: !!v.sndOut });
  }
    if (o.lossless) return job;
  if (o.kind && o.kind !== 'video') {
    // pictures only: no sound, no audio processing
    job.kind = o.kind;
    job.image = o.image;
    job.gif = o.gif;
    job.audio = [];
    job.loudness = undefined;
    job.edgeFade = undefined;
  }

  // LUTs: one .cube per LUT and strength, written next to the job (FFmpeg reads them by name)
  const lutFiles = new Map<string, string>();
  const lutFile = async (ref: string | undefined, mix: number) => {
    if (!ref || o.noLuts || mix <= 0) return undefined;
    const key = `${ref}|${mix}`;
    let name = lutFiles.get(key);
    if (!name) {
      const l = await loadLut(ref);
      if (!l) throw new Error(`The LUT “${lutName(ref)}” can't be read. Pick it again in Color, or export with LUTs off.`);
      name = `lut${lutFiles.size}.cube`;
      const bytes = new TextEncoder().encode(cubeText(l, mix));
      await api.writeFile(tmpDir, name, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      lutFiles.set(key, name);
    }
    return name;
  };
  for (const c of job.clips) if (!c.gap) c.lutFile = await lutFile(c.fx.lut, c.fx.lutMix ?? 1);
  for (const v of job.vclips) v.lutFile = await lutFile(v.fx?.lut, v.fx?.lutMix ?? 1);
  job.lutFile = await lutFile(p.look?.lut, p.look?.mix ?? 1);

  const { blurs, imageLayers, textLayers } = overlayOrder(p);

  job.grains = p.overlays
    .filter((o): o is GrainItem => o.type === 'grain' && o.amount > 0 && o.start < total)
    .map((o) => ({ start: o.start, end: Math.min(total, o.start + o.duration), amount: o.amount, size: o.size }));

  // blur masks
  for (const b of blurs) {
    if (b.type !== 'blur' || !b.shapes.length) continue;
    const pix = b.mode === 'pixelate';
    const N = pix ? blockPx(b.strength, H) : 2;
    const r0 = blurRegion(b, W, H);
    // snap the region to the pixel-block grid so mask edges follow whole blocks
    const x0 = Math.floor(r0.x / N) * N;
    const y0 = Math.floor(r0.y / N) * N;
    const r = { x: x0, y: y0, w: Math.max(2, Math.min(W, Math.ceil((r0.x + r0.w) / N) * N) - x0), h: Math.max(2, Math.min(H, Math.ceil((r0.y + r0.h) / N) * N) - y0) };
    const c = new OffscreenCanvas(r.w, r.h);
    const x = c.getContext('2d')!;
    x.fillStyle = '#000';
    x.fillRect(0, 0, r.w, r.h);
    if (pix) drawBlockMask(x, b, W, H, N, r.x, r.y, r.w, r.h);
    else drawMaskAlpha(x, b, W, H, r.x, r.y);
    const name = `mask_${b.id}.png`;
    await api.writeFile(tmpDir, name, await toPng(c));
    const k = H / 1080;
    const end = Math.min(total, b.start + b.duration);
    let motion: number[] | undefined;
    if (b.track) {
      motion = [];
      const nF = Math.max(1, Math.round((end - b.start) * o.fps));
      let moving = false;
      for (let j = 0; j < nF; j++) {
        const [dx, dy] = trackOffset(b, b.start + j / o.fps);
        // pixelate: move in whole blocks so the mask stays on the grid
        const ox = Math.round((dx * W) / N) * N;
        const oy = Math.round((dy * H) / N) * N;
        if (ox || oy) moving = true;
        motion.push(ox, oy);
      }
      if (!moving) motion = undefined;
    }
    job.blurs.push({
      mask: name,
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
      start: b.start,
      end,
      mode: b.mode,
      strength: pix ? N : b.strength * k,
      invert: b.invert,
      motion,
    });
  }

  // rasterized overlay layers
  const layers = [...imageLayers, ...textLayers];
  const nItems = layers.reduce((s, l) => s + l.length, 0);
  if (nItems) {
    const blank = new OffscreenCanvas(W, H);
    await api.writeFile(tmpDir, 'blank.png', await toPng(blank));
  }
  let done = 0;
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d')!;
  const frameDur = 1 / o.fps;

  const render = async (it: OverlayItem, alpha: number, name: string) => {
    ctx.clearRect(0, 0, W, H);
    if (it.type === 'text') drawText(ctx, it, W, H, alpha);
    else if (it.type === 'image') {
      const m = p.media.find((x) => x.id === it.mediaId);
      const bmp = m && (await loadBitmap(m));
      if (bmp) drawImageItem(ctx, it, bmp, W, H, alpha);
    }
    await api.writeFile(tmpDir, name, await toPng(canvas));
    return name;
  };

  for (const layer of layers) {
    const L: ExportLayer = { frames: [] };
    let cursor = 0;
    for (const it of layer) {
      if (it.start >= total) continue;
      const end = Math.min(total, it.start + it.duration);
      if (it.start > cursor + 1e-6) L.frames.push({ file: '', dur: it.start - cursor });
      const start = Math.max(it.start, cursor);
      const dur = end - start;
      const fi = Math.min(it.fadeIn, dur / 2);
      const fo = Math.min(it.fadeOut, dur / 2);
      const nIn = Math.round(fi * o.fps);
      const nOut = Math.round(fo * o.fps);
      for (let j = 0; j < nIn; j++) L.frames.push({ file: await render(it, (j + 0.5) / nIn, `ov_${it.id}_i${j}.png`), dur: frameDur });
      const hold = dur - (nIn + nOut) * frameDur;
      if (hold > 0) L.frames.push({ file: await render(it, 1, `ov_${it.id}.png`), dur: hold });
      for (let j = 0; j < nOut; j++) L.frames.push({ file: await render(it, 1 - (j + 0.5) / nOut, `ov_${it.id}_o${j}.png`), dur: frameDur });
      cursor = end;
      onStage('Rendering overlays', ++done / nItems);
    }
    if (cursor < total - 1e-6) L.frames.push({ file: '', dur: total - cursor });
    if (L.frames.length) job.layers.push(L);
  }
  return job;
}
