import { spawn, ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { cached } from './storage';
import type { EncoderCaps, MediaInfo } from '../shared/types';

function unpacked(p: string) {
  return p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

export const FFMPEG: string = unpacked(require('ffmpeg-static') as string);
export const FFPROBE: string = unpacked((require('ffprobe-static') as { path: string }).path);

export { cacheDir } from './storage';

/** FFmpeg's major version, read once. 7.0 replaced -filter_complex_script with -/filter_complex (value from a file). */
let ffMajor: number | null = null;
export function ffmpegMajor(): number {
  if (ffMajor == null) {
    try {
      const out = require('node:child_process').execFileSync(FFMPEG, ['-hide_banner', '-version'], { windowsHide: true }).toString();
      ffMajor = Number(/ffmpeg version n?(\d+)/.exec(out)?.[1] ?? 0) || 0;
    } catch {
      ffMajor = 0;
    }
  }
  return ffMajor;
}

/** The arguments that load a filter graph from a file, for whichever FFmpeg we ship. */
export const filterScriptArgs = (file: string) => (ffmpegMajor() >= 7 ? ['-/filter_complex', file] : ['-filter_complex_script', file]);

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(bin: string, args: string[], opts: { onStderr?: (s: string) => void; onStdout?: (s: string) => void; track?: (p: ChildProcess) => void; cwd?: string } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const p = spawn(bin, args, { windowsHide: true, cwd: opts.cwd });
    opts.track?.(p);
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => {
      const s = d.toString();
      stdout += s;
      opts.onStdout?.(s);
    });
    p.stderr.on('data', (d) => {
      const s = d.toString();
      stderr = (stderr + s).slice(-20000);
      opts.onStderr?.(s);
    });
    p.on('error', (e) => resolve({ code: -1, stdout, stderr: stderr + String(e) }));
    p.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tif', '.tiff', '.heic']);
const PLAYABLE_V = new Set(['h264', 'vp8', 'vp9', 'av1', ...(process.platform === 'darwin' ? ['hevc'] : [])]);
const PLAYABLE_A = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);
const PLAYABLE_CONTAINER = new Set(['.mp4', '.m4v', '.mov', '.webm', '.m4a', '.mp3', '.wav', '.ogg', '.flac', '.aac', '.opus']);

function parseRate(r?: string) {
  if (!r) return 0;
  const [a, b] = r.split('/').map(Number);
  if (!b) return a || 0;
  return a / b;
}

function hashKey(p: string) {
  const st = statSync(p);
  return createHash('sha1').update(`${p}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16);
}

export async function probe(file: string): Promise<MediaInfo> {
  const r = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  if (r.code !== 0) throw new Error(`Cannot read ${path.basename(file)}: ${r.stderr.trim().split('\n').pop()}`);
  const j = JSON.parse(r.stdout);
  const streams: any[] = j.streams || [];
  const ext = path.extname(file).toLowerCase();
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition?.attached_pic));
  const a = streams.find((s) => s.codec_type === 'audio');
  const duration = parseFloat(j.format?.duration ?? v?.duration ?? a?.duration ?? '0') || 0;

  let kind: MediaInfo['kind'];
  if (IMAGE_EXT.has(ext) || (v && (duration === 0 || ['png', 'mjpeg', 'webp', 'bmp', 'tiff'].includes(v.codec_name) && !a && duration < 0.05))) kind = 'image';
  else if (v) kind = 'video';
  else if (a) kind = 'audio';
  else throw new Error(`No audio/video in ${path.basename(file)}`);

  let width = v?.width ?? 0;
  let height = v?.height ?? 0;
  const rot = Number(v?.tags?.rotate ?? v?.side_data_list?.find((s: any) => s.rotation !== undefined)?.rotation ?? 0);
  if (Math.abs(rot) % 180 === 90) [width, height] = [height, width];

  const info: MediaInfo = {
    id: hashKey(file),
    path: file,
    name: path.basename(file),
    kind,
    duration: kind === 'image' ? 0 : duration,
    width,
    height,
    fps: kind === 'video' ? Math.round((parseRate(v?.avg_frame_rate) || parseRate(v?.r_frame_rate) || 30) * 1000) / 1000 : 0,
    hasAudio: !!a,
    vcodec: v?.codec_name,
    acodec: a?.codec_name,
    pixFmt: v?.pix_fmt,
    sampleRate: a ? Number(a.sample_rate) : undefined,
    channels: a ? Number(a.channels) || undefined : undefined,
    proxyState: 'none',
  };
  if (info.fps > 240 || !isFinite(info.fps)) info.fps = 30;
  return info;
}

export function needsProxy(m: MediaInfo): boolean {
  if (m.kind === 'image') return false;
  const ext = path.extname(m.path).toLowerCase();
  if (!PLAYABLE_CONTAINER.has(ext)) return true;
  if (m.kind === 'video') {
    if (!m.vcodec || !PLAYABLE_V.has(m.vcodec)) return true;
    if (m.vcodec === 'h264' && m.pixFmt && !/^yuvj?420p$/.test(m.pixFmt)) return true;
  }
  if (m.hasAudio && m.acodec && !PLAYABLE_A.has(m.acodec) && !(ext === '.wav' && m.acodec.startsWith('pcm'))) return true;
  return false;
}

/** Number of filmstrip frames: ~1 per second, 12..120. */
export function stripCount(m: MediaInfo) {
  return m.kind === 'image' ? 1 : Math.max(12, Math.min(120, Math.round(m.duration)));
}

const STRIP_H = 108;

/** Average seconds between keyframes, read from packet flags (demux only, no decoding). */
export async function keyframeInterval(m: MediaInfo): Promise<number> {
  const r = await run(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=flags', '-of', 'csv=p=0', m.path]);
  const k = (r.stdout.match(/K/g) || []).length;
  return k ? m.duration / k : m.duration;
}

/**
 * Filmstrip sprite (one row of `stripCount` frames), used for timeline tiles and hover-scrub in the media bin.
 * Pass 1 decodes keyframes only (very fast). If keyframes are sparser than the strip spacing,
 * `onRefined` later receives a frame-accurate strip from a full decode.
 */
export async function makeThumbs(m: MediaInfo, onRefined?: (p: string) => void): Promise<string | undefined> {
  if (m.kind === 'audio') return undefined;
  const fast = cached(`${m.id}_strip.jpg`);
  const exact = cached(`${m.id}_strip_exact.jpg`);
  if (existsSync(exact)) return exact;
  if (m.kind === 'image') {
    if (existsSync(fast)) return fast;
    const r = await run(FFMPEG, ['-y', '-v', 'error', '-i', m.path, '-vf', `scale=-2:${STRIP_H}`, '-frames:v', '1', '-q:v', '4', fast]);
    return r.code === 0 ? fast : undefined;
  }
  const n = stripCount(m);
  const dur = Math.max(m.duration, 0.1);
  // tpad keeps feeding frames after EOF so the tile is always completed
  const vf = `tpad=stop_mode=clone:stop=-1,fps=${n}/${dur.toFixed(3)},scale=-2:${STRIP_H}:flags=bilinear,tile=${n}x1`;
  let out: string | undefined;
  if (existsSync(fast)) out = fast;
  else {
    const r = await run(FFMPEG, ['-y', '-v', 'error', '-skip_frame', 'nokey', '-i', m.path, '-an', '-vf', vf, '-frames:v', '1', '-q:v', '5', fast]);
    if (r.code === 0 && existsSync(fast)) out = fast;
  }
  const refine = async () => {
    const kfi = await keyframeInterval(m);
    if (out && kfi <= (dur / n) * 1.5) return out; // keyframes are dense enough
    const hw = process.platform === 'darwin' ? ['-hwaccel', 'videotoolbox'] : ['-hwaccel', 'auto'];
    const r = await run(FFMPEG, ['-y', '-v', 'error', ...hw, '-i', m.path, '-an', '-vf', vf, '-frames:v', '1', '-q:v', '5', exact]);
    if (r.code === 0 && existsSync(exact)) return exact;
    return out;
  };
  if (!out) return refine();
  if (onRefined) refine().then((p) => p && p !== out && onRefined(p)).catch(() => {});
  return out;
}

export async function makeWaveform(m: MediaInfo): Promise<string | undefined> {
  if (!m.hasAudio) return undefined;
  const st = (m.channels ?? 1) >= 2;
  const out = cached(`${m.id}_wave${st ? '_st' : ''}.png`);
  if (existsSync(out)) return out;
  const w = Math.min(8000, Math.max(400, Math.round(m.duration * 40)));
  // stereo: left on top, right below (you can see at a glance whether both sides carry sound)
  const r = await run(FFMPEG, ['-y', '-v', 'error', '-i', m.path, '-vn', '-filter_complex',
    st ? `aformat=channel_layouts=stereo,compand=gain=4,showwavespic=s=${w}x64:split_channels=1:colors=#ffffff|#ffffff`
      : `aformat=channel_layouts=mono,compand=gain=4,showwavespic=s=${w}x64:colors=#ffffff`, '-frames:v', '1', out]);
  return r.code === 0 && existsSync(out) ? out : undefined;
}

let capsPromise: Promise<EncoderCaps> | null = null;

async function testEncoder(enc: string): Promise<boolean> {
  const args = ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:r=30:d=0.2'];
  if (enc.includes('prores')) args.push('-pix_fmt', 'yuv422p10le');
  else args.push('-pix_fmt', 'yuv420p');
  args.push('-c:v', enc, '-frames:v', '3', '-f', 'null', '-');
  const r = await run(FFMPEG, args);
  return r.code === 0;
}

export function encoderCaps(): Promise<EncoderCaps> {
  if (capsPromise) return capsPromise;
  capsPromise = (async () => {
    const list = (await run(FFMPEG, ['-hide_banner', '-encoders'])).stdout;
    const has = (e: string) => new RegExp(`\\s${e}\\s`).test(list);
    const cand = {
      h264: ['h264_videotoolbox', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264'],
      hevc: ['hevc_videotoolbox', 'hevc_nvenc', 'hevc_qsv', 'hevc_amf', 'libx265'],
      prores: ['prores_videotoolbox', 'prores_ks'],
    };
    const caps: EncoderCaps = { h264: [], hevc: [], prores: [] };
    for (const k of Object.keys(cand) as (keyof EncoderCaps)[]) {
      const ok = await Promise.all(cand[k].filter(has).map(async (e) => ((await testEncoder(e)) ? e : null)));
      caps[k] = ok.filter(Boolean) as string[];
    }
    return caps;
  })();
  return capsPromise;
}

export function proxyPath(m: MediaInfo) {
  return cached(`${m.id}_proxy.${m.kind === 'audio' ? 'm4a' : 'mp4'}`);
}

export function scrubPath(m: MediaInfo) {
  return cached(`${m.id}_scrub.mp4`);
}

/**
 * Does a scrub copy really decode? A hardware encoder can write a broken stream and still exit cleanly — then
 * scrubbing stutters and dissolves show the wrong frames. Checked at the start and in the middle.
 */
const scrubChecked = new Set<string>();
export async function scrubOk(file: string, dur: number): Promise<boolean> {
  if (scrubChecked.has(file)) return true;
  const at = async (ss: number) => {
    const r = await run(FFMPEG, ['-v', 'error', ...(ss > 0 ? ['-ss', String(ss)] : []), '-i', file, '-frames:v', '6', '-f', 'null', '-']);
    return r.code === 0 && !r.stderr.trim();
  };
  const ok = (await at(0)) && (dur < 4 || (await at(Math.floor(dur / 2))));
  if (ok) scrubChecked.add(file);
  return ok;
}

/** Small, keyframe-every-4-frames copy: any frame decodes almost instantly, so scrubbing stays fluid. */
export async function buildScrub(m: MediaInfo): Promise<string | undefined> {
  if (m.kind !== 'video') return undefined;
  const out = scrubPath(m);
  if (existsSync(out)) {
    if (await scrubOk(out, m.duration)) return out;
    console.warn('broken scrub copy, rebuilding', out);
    const { unlinkSync } = await import('node:fs');
    try { unlinkSync(out); } catch { /* gone already */ }
  }
  const tmp = out.replace(/\.mp4$/, '.part.mp4');
  const caps = await encoderCaps();
  const hw = caps.h264.find((e) => e !== 'libx264');
  const vf = "scale='if(gte(iw,ih),min(960,iw),-2)':'if(gte(iw,ih),-2,min(960,ih))':flags=bilinear,format=yuv420p";
  const dec = process.platform === 'darwin' ? ['-hwaccel', 'videotoolbox'] : [];
  const enc = hw ? ['-c:v', hw, '-b:v', '3M', '-g', '4', '-bf', '0'] : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-g', '4', '-bf', '0', '-tune', 'fastdecode'];
  let r = await run(FFMPEG, ['-y', '-v', 'error', ...dec, '-i', m.path, '-map', '0:v:0', '-an', '-vf', vf, ...enc, '-movflags', '+faststart', tmp]);
  if (r.code === 0 && hw && !(await scrubOk(tmp, m.duration))) r = { code: 1, stdout: '', stderr: 'hardware encoder wrote a broken stream' };
  if (r.code !== 0) r = await run(FFMPEG, ['-y', '-v', 'error', '-i', m.path, '-map', '0:v:0', '-an', '-vf', vf, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-g', '4', '-bf', '0', '-tune', 'fastdecode', '-movflags', '+faststart', tmp]);
  if (r.code !== 0) return undefined;
  const { renameSync } = await import('node:fs');
  renameSync(tmp, out);
  return out;
}

/** Build a light, scrub-friendly H.264 proxy for preview (export always uses the original). */
const proxyJobs = new Map<string, { job: Promise<string>; listeners: Set<(p: number) => void> }>();
/** One build per file: a second request for the same proxy joins the running one. */
export function buildProxy(m: MediaInfo, onProgress: (p: number) => void): Promise<string> {
  let j = proxyJobs.get(m.id);
  if (!j) {
    const listeners = new Set<(p: number) => void>();
    const job = makeProxy(m, (p) => listeners.forEach((l) => l(p))).finally(() => proxyJobs.delete(m.id));
    j = { job, listeners };
    proxyJobs.set(m.id, j);
  }
  j.listeners.add(onProgress);
  return j.job;
}

async function makeProxy(m: MediaInfo, onProgress: (p: number) => void): Promise<string> {
  const out = proxyPath(m);
  if (existsSync(out)) return out;
  const tmp = out.replace(/(\.\w+)$/, '.part$1');
  const caps = await encoderCaps();
  const args = ['-y', '-v', 'error', '-progress', 'pipe:1', '-nostats', '-i', m.path];
  if (m.kind === 'video') {
    const hw = caps.h264.find((e) => e !== 'libx264');
    args.push('-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale='min(1280,iw)':-2:flags=bilinear,format=yuv420p");
    if (hw === 'h264_videotoolbox') args.push('-c:v', hw, '-b:v', '5M', '-g', '15');
    else if (hw) args.push('-c:v', hw, '-b:v', '5M', '-g', '15');
    else args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-g', '15', '-tune', 'fastdecode');
  } else {
    args.push('-vn');
  }
  args.push('-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', tmp);
  const r = await run(FFMPEG, args, {
    onStdout: (s) => {
      const mm = /out_time_us=(\d+)/.exec(s);
      if (mm && m.duration > 0) onProgress(Math.min(1, Number(mm[1]) / 1e6 / m.duration));
    },
  });
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').slice(-3).join('\n'));
  const { renameSync } = await import('node:fs');
  renameSync(tmp, out);
  return out;
}
