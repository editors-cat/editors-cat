import { ChildProcess } from 'node:child_process';
import { runAaf } from './aaf/aaf';
import { lookGraph } from './looks';
import { mkdirSync, writeFileSync } from 'node:fs';
import { GRAIN_STD, grainPlate, grainSigma } from '../shared/grain';
import path from 'node:path';
import { chanPan, maskArea, type ColorFx, type ExportJob, type ExportProgress, type LoudnessMeasure } from '../shared/types';
import { encoderCaps, FFMPEG, filterScriptArgs, run } from './ffmpeg';

const f = (n: number) => (Math.round(n * 1000) / 1000).toString();
const q = (p: string) => `'${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;

function hex(c: string) {
  return /^#[0-9a-f]{6}$/i.test(c) ? `0x${c.slice(1)}` : 'black';
}

/** Target bitrate in Mbit/s for HW encoders. */
function bitrate(job: ExportJob, hevc: boolean) {
  const base = { high: 22, balanced: 12, small: 6 }[job.quality];
  const px = (job.width * job.height) / (1920 * 1080);
  const fr = Math.pow(job.fps / 30, 0.7);
  return Math.max(1, base * px * fr * (hevc ? 0.65 : 1) * grainBoost(job));
}

/** Film grain is high-entropy detail: encoders smooth it away unless they get more bits. */
function grainBoost(job: ExportJob) {
  const a = Math.max(0, ...(job.grains ?? []).map((g) => g.amount));
  return a > 0 ? Math.min(3, 1.5 + a * 4) : 1;
}

function encoderArgs(job: ExportJob, enc: string): string[] {
  const hevc = job.codec === 'hevc';
  const b = bitrate(job, hevc);
  const br = [`-b:v`, `${b.toFixed(1)}M`, '-maxrate', `${(b * 1.6).toFixed(1)}M`, '-bufsize', `${(b * 2).toFixed(1)}M`];
  const tag = hevc ? ['-tag:v', 'hvc1'] : [];
  switch (enc) {
    case 'libx264':
      return ['-c:v', enc, '-preset', job.quality === 'high' ? 'medium' : 'fast', '-crf', String({ high: 17, balanced: 21, small: 25 }[job.quality]), ...(grainBoost(job) > 1 ? ['-tune', 'grain'] : []), '-pix_fmt', 'yuv420p'];
    case 'libx265':
      return ['-c:v', enc, '-preset', 'fast', '-crf', String({ high: 19, balanced: 23, small: 27 }[job.quality]), ...(grainBoost(job) > 1 ? ['-tune', 'grain'] : []), '-pix_fmt', 'yuv420p', ...tag];
    case 'h264_videotoolbox':
    case 'hevc_videotoolbox':
      return ['-c:v', enc, ...br, '-pix_fmt', 'yuv420p', ...tag, ...(hevc ? [] : ['-profile:v', 'high'])];
    case 'h264_nvenc':
    case 'hevc_nvenc':
      return ['-c:v', enc, '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', ...br, '-pix_fmt', 'yuv420p', ...tag];
    case 'h264_qsv':
    case 'hevc_qsv':
      return ['-c:v', enc, '-preset', 'slow', ...br, '-pix_fmt', 'nv12', ...tag];
    case 'h264_amf':
    case 'hevc_amf':
      return ['-c:v', enc, '-quality', 'quality', '-rc', 'vbr_peak', ...br, '-pix_fmt', 'yuv420p', ...tag];
    case 'prores_videotoolbox':
      return ['-c:v', enc, '-profile:v', job.quality === 'small' ? '2' : '3', '-pix_fmt', 'p210le'];
    case 'prores_ks':
      return ['-c:v', enc, '-profile:v', job.quality === 'small' ? '2' : '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le'];
    default:
      return ['-c:v', enc];
  }
}

/** Pixel blocks of size N anchored at the frame/region origin: area-average down, nearest up (always crisp squares). */
function pixelate(w: number, h: number, N: number) {
  const cols = Math.max(1, Math.ceil(w / N));
  const rows = Math.max(1, Math.ceil(h / N));
  return `scale=${cols}:${rows}:flags=area,scale=${cols * N}:${rows * N}:flags=neighbor,crop=${w}:${h}:0:0`;
}

/**
 * A 3D LUT (file in tmpDir, strength baked in) on RGB, like the preview: video (YUV, BT.709) → RGB 16-bit → lut3d → back.
 * `rgbIn`: the input is already RGB (stills) — keep it RGB so the rest of the chain converts it as usual.
 */
function lutChain(file: string, rgbIn = false): string[] {
  if (rgbIn) return ['format=gbrp16le', `lut3d=file=${file}:interp=trilinear`, 'format=rgb24'];
  return [
    'scale=in_color_matrix=bt709:out_color_matrix=bt709:out_range=pc',
    'format=gbrp16le',
    `lut3d=file=${file}:interp=trilinear`,
    'scale=in_color_matrix=bt709:out_color_matrix=bt709:in_range=pc:out_range=tv',
    'format=yuv420p',
  ];
}

/** Color and whole-clip effects of a clip as FFmpeg filters (`w`×`h` = the clip's own pixels, `H` = frame height). */
function fxChain(fx: ColorFx | undefined, w: number, h: number, H: number): string[] {
  const v: string[] = [];
  if (!fx) return v;
  if (fx.brightness !== 0 || fx.contrast !== 1 || fx.saturation !== 1)
    v.push(`eq=brightness=${f(fx.brightness)}:contrast=${f(fx.contrast)}:saturation=${f(fx.saturation)}`);
  if (fx.vignette > 0) v.push(`vignette=angle=${f(0.15 + fx.vignette * 0.85)}`);
  if ((fx.blur ?? 0) > 0) v.push(`gblur=sigma=${f(((fx.blur ?? 0) * H) / 1080)}:steps=3`);
  if ((fx.pixelate ?? 0) >= 2) v.push(pixelate(w, h, Math.max(2, 2 * Math.round(((fx.pixelate ?? 0) * H) / 1080 / 2))));
  return v;
}

/**
 * opts.videoOnly: picture only (tracker). opts.audioOnly: the sound mix only, ending in a loudness
 * measurement (`measure`) — used for the first pass of loudness normalization.
 */
export function buildFilterGraph(
  job: ExportJob,
  hwDecode: boolean,
  opts: { videoOnly?: boolean; audioOnly?: boolean; measured?: LoudnessMeasure | null; pictures?: boolean } = {},
): { inputs: string[]; graph: string; files: { name: string; data: string | Buffer }[] } {
  const ao = !!opts.audioOnly;
  const files: { name: string; data: string | Buffer }[] = [];
  const W = job.width;
  const H = job.height;
  const FPS = f(job.fps);
  const BG = hex(job.bg);
  const inputs: string[] = [];
  const g: string[] = [];
  let idx = 0;
  const addInput = (args: string[]) => {
    inputs.push(...args);
    return idx++;
  };

  // ---- main track ----
  const clipsTotal = job.clips.reduce((s, c, i) => s + c.dur - (i > 0 ? c.xfade || 0 : 0), 0);
  if (job.clips.length) {
    const pairs: string[] = [];
    job.clips.forEach((c, i) => {
      let n = -1;
      if (c.gap) {
        if (!ao) n = addInput(['-f', 'lavfi', '-t', f(c.dur), '-i', `color=c=${BG}:s=${W}x${H}:r=${FPS}`]);
      } else if (c.kind === 'image') {
        if (!ao) n = addInput(['-loop', '1', '-framerate', FPS, '-t', f(c.dur), '-i', c.path]);
      } else if (!ao || (c.hasAudio && !c.muted && c.volume > 0)) n = addInput([...(hwDecode && !ao ? ['-hwaccel', 'auto'] : []), '-ss', f(c.in), '-t', f(c.dur), '-i', c.path]);

      const v: string[] = [];
      // the LUT goes on the picture itself, before the letterbox is added (the preview never grades the bars)
      const lut = c.lutFile && !c.gap ? lutChain(c.lutFile, c.kind === 'image') : [];
      if (c.fit === 'fill') v.push(`scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos`, `crop=${W}:${H}`, ...lut);
      else v.push(`scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos`, ...lut, `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${BG}`);
      v.push('setsar=1', `fps=${FPS}`, 'format=yuv420p');
      v.push(...fxChain(c.fx, W, H, H));
      if (c.fadeIn > 0) v.push(`fade=t=in:st=0:d=${f(c.fadeIn)}:c=${BG}`);
      if (c.fadeOut > 0) v.push(`fade=t=out:st=${f(Math.max(0, c.dur - c.fadeOut))}:d=${f(c.fadeOut)}:c=${BG}`);
      v.push(`trim=duration=${f(c.dur)}`, 'setpts=PTS-STARTPTS');
      if (!ao) g.push(`[${n}:v]${v.join(',')}[v${i}]`);

      if (opts.videoOnly) {
        pairs.push(`[v${i}]`);
        return;
      }
      if (c.kind === 'video' && c.hasAudio && !c.muted && c.volume > 0) {
        const a = ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo'];
        if (c.volume !== 1) a.push(`volume=${f(c.volume)}`);
        if (c.fadeIn > 0) a.push(`afade=t=in:st=0:d=${f(c.fadeIn)}`);
        if (c.fadeOut > 0) a.push(`afade=t=out:st=${f(Math.max(0, c.dur - c.fadeOut))}:d=${f(c.fadeOut)}`);
        a.push('apad', `atrim=0:${f(c.dur)}`, 'asetpts=PTS-STARTPTS');
        g.push(`[${n}:a]${a.join(',')}[a${i}]`);
      } else {
        g.push(`anullsrc=r=48000:cl=stereo,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${f(c.dur)},asetpts=PTS-STARTPTS[a${i}]`);
      }
      pairs.push(ao ? `[a${i}]` : `[v${i}][a${i}]`);
    });
    const anyX = job.clips.some((c, i) => i > 0 && c.xfade > 0);
    if (!anyX) {
      if (ao) g.push(`${pairs.join('')}concat=n=${job.clips.length}:v=0:a=1[acat]`);
      else if (opts.videoOnly) g.push(`${pairs.join('')}concat=n=${job.clips.length}:v=1:a=0[vcat]`);
      else g.push(`${pairs.join('')}concat=n=${job.clips.length}:v=1:a=1[vcat][acat]`);
    } else {
      // join pairwise: cross dissolves via xfade/acrossfade, hard cuts via concat
      let av = 'v0';
      let aa = 'a0';
      let len = job.clips[0].dur;
      for (let i = 1; i < job.clips.length; i++) {
        const c = job.clips[i];
        const last = i === job.clips.length - 1;
        const ov = last ? 'vcat' : `jv${i}`;
        const oa = last ? 'acat' : `ja${i}`;
        if (c.xfade > 0) {
          if (!ao) {
            g.push(`[${av}]fps=${FPS},settb=AVTB[xl${i}]`, `[v${i}]fps=${FPS},settb=AVTB[xr${i}]`);
            const N = Math.round(c.xfade * job.fps);
            if (c.xstyle === 'glitch' && N >= 2) {
              // a look: A's head · the look over the overlap · B's tail (what xfade does, with our own middle)
              const off = Math.round(Math.max(0, len - c.xfade) * job.fps);
              g.push(
                `[xl${i}]split[xla${i}][xlb${i}]`,
                `[xla${i}]trim=end_frame=${off},setpts=PTS-STARTPTS[xh${i}]`,
                `[xlb${i}]trim=start_frame=${off},setpts=PTS-STARTPTS,trim=end_frame=${N}[xa${i}]`,
                `[xr${i}]split[xra${i}][xrb${i}]`,
                `[xra${i}]trim=end_frame=${N},setpts=PTS-STARTPTS[xb${i}]`,
                `[xrb${i}]trim=start_frame=${N},setpts=PTS-STARTPTS[xt${i}]`,
              );
              lookGraph({ i, W, H, fps: job.fps, N, addInput, files, g }, `xa${i}`, `xb${i}`, `xm${i}`);
              g.push(`[xh${i}][xm${i}][xt${i}]concat=n=3:v=1:a=0[${ov}]`);
            } else g.push(`[xl${i}][xr${i}]xfade=transition=fade:duration=${f(c.xfade)}:offset=${f(Math.max(0, len - c.xfade))}[${ov}]`);
          }
          if (!opts.videoOnly) g.push(`[${aa}][a${i}]acrossfade=d=${f(c.xfade)}:c1=tri:c2=tri[${oa}]`);
          len += c.dur - c.xfade;
        } else {
          if (ao) g.push(`[${aa}][a${i}]concat=n=2:v=0:a=1[${oa}]`);
          else if (opts.videoOnly) g.push(`[${av}][v${i}]concat=n=2:v=1:a=0[${ov}]`);
          else g.push(`[${av}][${aa}][v${i}][a${i}]concat=n=2:v=1:a=1[${ov}][${oa}]`);
          len += c.dur;
        }
        av = ov;
        aa = oa;
      }
    }
  } else {
    if (!ao) g.push(`color=c=${BG}:s=${W}x${H}:r=${FPS}:d=${f(job.total)},format=yuv420p[vcat]`);
    if (!opts.videoOnly) g.push(`anullsrc=r=48000:cl=stereo,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${f(job.total)}[acat]`);
  }

  let cur = 'vcat';
  let acur = 'acat';
  const pad = job.total - (job.clips.length ? clipsTotal : job.total);
  if (pad > 0.001) {
    // fps= first: xfade outputs AVTB timestamps, which make tpad add too few frames
    if (!ao) g.push(`[vcat]fps=${FPS},tpad=stop_mode=add:stop_duration=${f(pad)}:color=${BG}[vpad]`);
    if (!opts.videoOnly) g.push(`[acat]apad=whole_dur=${f(job.total)}[apad]`);
    cur = 'vpad';
    acur = 'apad';
  }

  if (job.hideBase && !ao) {
    // main Video track switched off: keep its timing and sound, paint its picture with the background
    g.push(`[${cur}]drawbox=x=0:y=0:w=iw:h=ih:color=${BG}:t=fill[vbase]`);
    cur = 'vbase';
  }

  // ---- upper video tracks (Video 2, 3, …) ----
  (ao ? [] : job.vclips ?? []).forEach((v, i) => {
    const n = v.kind === 'image'
      ? addInput(['-loop', '1', '-framerate', FPS, '-t', f(v.dur), '-i', v.path])
      : addInput([...(hwDecode ? ['-hwaccel', 'auto'] : []), '-ss', f(v.in), '-t', f(v.dur), '-i', v.path]);
    const ch = [`scale=${v.w}:${v.h}:flags=lanczos`, 'setsar=1', `fps=${FPS}`, 'format=yuva420p'];
    const grade = [...(v.lutFile ? lutChain(v.lutFile) : []), ...fxChain(v.fx, v.w, v.h, H)];
    if (grade.length) {
      // eq & co. work on plain YUV: grade the colour, then put the clip's own alpha back
      g.push(`[${n}:v]${ch.join(',')},split[lg${i}][la${i}]`);
      g.push(`[la${i}]alphaextract[lal${i}]`);
      g.push(`[lg${i}]format=yuv420p,${grade.join(',')},format=yuva420p[lgc${i}]`);
      g.push(`[lgc${i}][lal${i}]alphamerge[lgm${i}]`);
      ch.length = 0;
    }
    if (v.fadeIn > 0) ch.push(`fade=t=in:st=0:d=${f(v.fadeIn)}:alpha=1`);
    if (v.fadeOut > 0) ch.push(`fade=t=out:st=${f(Math.max(0, v.dur - v.fadeOut))}:d=${f(v.fadeOut)}:alpha=1`);
    if (v.opacity < 1) ch.push(`colorchannelmixer=aa=${f(v.opacity)}`);
    ch.push(`trim=duration=${f(v.dur)}`, `setpts=PTS-STARTPTS+${f(v.start)}/TB`);
    g.push(grade.length ? `[lgm${i}]${ch.join(',')}[lv${i}]` : `[${n}:v]${ch.join(',')}[lv${i}]`);
    g.push(`[${cur}][lv${i}]overlay=x=${Math.round(v.x)}:y=${Math.round(v.y)}:eof_action=pass:format=auto[vo${i}]`);
    cur = `vo${i}`;
  });

  // ---- timeline look: one LUT over all video tracks, below blurs, grain, graphics and titles ----
  if (job.lutFile && !ao) {
    g.push(`[${cur}]${lutChain(job.lutFile).join(',')}[vlook]`);
    cur = 'vlook';
  }

  // ---- shape blurs (applied to picture, below graphics/titles) ----
  (ao ? [] : job.blurs).forEach((b, i) => {
    const pix = b.mode === 'pixelate';
    const N = pix ? Math.max(2, Math.round(b.strength)) : 2;
    // region to process: the mask box, or the union of all its tracked positions
    let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
    const mo = b.motion;
    if (mo) {
      for (let j = 0; j < mo.length; j += 2) {
        x0 = Math.min(x0, b.x + mo[j]);
        x1 = Math.max(x1, b.x + b.w + mo[j]);
        y0 = Math.min(y0, b.y + mo[j + 1]);
        y1 = Math.max(y1, b.y + b.h + mo[j + 1]);
      }
    }
    // snap to the block grid (pixelate) or to even px (4:2:0), clamp to the frame
    x0 = Math.max(0, Math.floor(x0 / N) * N);
    y0 = Math.max(0, Math.floor(y0 / N) * N);
    x1 = Math.min(W, Math.ceil(x1 / N) * N);
    y1 = Math.min(H, Math.ceil(y1 / N) * N);
    const w = Math.max(2, x1 - x0);
    const h = Math.max(2, y1 - y0);
    const proc = pix ? pixelate(w, h, N) : `gblur=sigma=${f(Math.max(0.5, b.strength))}:steps=3`;
    g.push(`[${cur}]split=2[bm${i}][bb${i}]`);
    g.push(`[bb${i}]trim=start=${f(b.start)}:end=${f(b.end)},crop=${w}:${h}:${x0}:${y0},${proc},format=yuva420p[bf${i}]`);
    if (!mo) {
      const m = addInput(['-loop', '1', '-framerate', FPS, '-t', f(b.end), '-i', path.join(job.tmpDir, b.mask)]);
      g.push(`[${m}:v]format=gray,scale=${w}:${h}[bk${i}]`);
    } else {
      // moving mask: a static mask image overlaid on a blank canvas, its position updated every frame by sendcmd
      // (sendcmd targets the instance name after "@")
      const dur = b.end - b.start;
      const m = addInput(['-loop', '1', '-framerate', FPS, '-t', f(dur), '-i', path.join(job.tmpDir, b.mask)]);
      const px = (j: number) => Math.round(b.x + mo[j * 2] - x0);
      const py = (j: number) => Math.round(b.y + mo[j * 2 + 1] - y0);
      const cmds: string[] = [];
      const nF = mo.length / 2;
      for (let j = 1; j < nF; j++) {
        if (px(j) === px(j - 1) && py(j) === py(j - 1)) continue;
        const ts = b.start + (j - 0.5) / job.fps;
        cmds.push(`${f(ts)}-${f(b.end + 1)} [enter] bmv${i} x ${px(j)}, [enter] bmv${i} y ${py(j)};`);
      }
      const cmdName = `blur${i}.cmd`;
      files.push({ name: cmdName, data: cmds.join('\n') + '\n' });
      const fill = b.invert ? 'white' : 'black';
      g.push(`color=c=${fill}:s=${w}x${h}:r=${FPS}:d=${f(dur)},format=yuv420p,setpts=PTS+${f(b.start)}/TB${cmds.length ? `,sendcmd=f=${cmdName}` : ''}[bc${i}]`);
      g.push(`[${m}:v]format=gray,format=yuv420p,setpts=PTS+${f(b.start)}/TB[bmk${i}]`);
      g.push(`[bc${i}][bmk${i}]overlay@bmv${i}=x=${px(0)}:y=${py(0)}:eval=frame,format=gray[bk${i}]`);
    }
    g.push(`[bf${i}][bk${i}]alphamerge[ba${i}]`);
    g.push(`[bm${i}][ba${i}]overlay=${x0}:${y0}:eof_action=pass[bo${i}]`);
    cur = `bo${i}`;
  });

  // ---- film grain: grey plates (new one + random offset every frame) blended in overlay mode on luma ----
  if ((!opts.videoOnly || opts.pictures) && !ao)
    (job.grains ?? []).forEach((gr, i) => {
      const P = 64;
      const nPlates = H > 1500 ? 6 : 8;
      const pw = W + P;
      const ph = H + P;
      const sigma = grainSigma(gr.size, H);
      const plates: Buffer[] = [];
      for (let k = 0; k < nPlates; k++) {
        const pl = grainPlate(pw, ph, sigma, gr.amount * GRAIN_STD, i * 101 + k + 1);
        plates.push(Buffer.from(pl.buffer, pl.byteOffset, pl.byteLength));
      }
      const name = `grain${i}.raw`;
      files.push({ name, data: Buffer.concat(plates) });
      const n = addInput(['-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${pw}x${ph}`, '-framerate', FPS, '-stream_loop', '-1', '-i', name]);
      g.push(`[${n}:v]crop=${W}:${H}:x='floor(random(1)*${P})':y='floor(random(2)*${P})',format=yuv420p[gp${i}]`);
      g.push(`[${cur}]format=yuv420p[gb${i}]`);
      g.push(`[gb${i}][gp${i}]blend=c0_mode=overlay:c1_mode=normal:c2_mode=normal:shortest=1:enable='between(t,${f(gr.start)},${f(gr.end)})'[go${i}]`);
      cur = `go${i}`;
    });

  // ---- rasterized layers: graphics + titles ----
  (ao ? [] : job.layers).forEach((L, i) => {
    const list = ['ffconcat version 1.0'];
    for (const fr of L.frames) {
      list.push(`file ${q(path.join(job.tmpDir, fr.file || 'blank.png'))}`, `duration ${f(fr.dur)}`);
    }
    const last = L.frames[L.frames.length - 1];
    list.push(`file ${q(path.join(job.tmpDir, last?.file || 'blank.png'))}`);
    const listPath = path.join(job.tmpDir, `layer${i}.ffconcat`);
    writeFileSync(listPath, list.join('\n'));
    const n = addInput(['-f', 'concat', '-safe', '0', '-i', listPath]);
    g.push(`[${n}:v]fps=${FPS},format=rgba[L${i}]`);
    g.push(`[${cur}][L${i}]overlay=0:0:eof_action=pass:format=auto[lo${i}]`);
    cur = `lo${i}`;
  });

  // ---- extra audio ----
  if (job.audio.length) {
    const labels = [`[${acur}]`];
    job.audio.forEach((a, i) => {
      const n = addInput(['-ss', f(a.in), '-t', f(a.dur), '-i', a.path]);
      const ch = a.mono
        ? ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=mono', 'pan=stereo|c0=c0|c1=c0']
        : ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo'];
      const pan = chanPan(a.chan);
      if (pan) ch.push(pan);
      if (a.volume !== 1) ch.push(`volume=${f(a.volume)}`);
      if (a.fadeIn > 0) ch.push(`afade=t=in:st=0:d=${f(a.fadeIn)}${a.eqIn ? ':curve=qsin' : ''}`);
      if (a.fadeOut > 0) ch.push(`afade=t=out:st=${f(Math.max(0, a.dur - a.fadeOut))}:d=${f(a.fadeOut)}${a.eqOut ? ':curve=qsin' : ''}`);
      ch.push('asetpts=PTS-STARTPTS');
      if (a.start > 0) ch.push(`adelay=delays=${Math.round(a.start * 1000)}:all=1`);
      g.push(`[${n}:a]${ch.join(',')}[x${i}]`);
      labels.push(`[x${i}]`);
    });
    g.push(`${labels.join('')}amix=inputs=${labels.length}:duration=first:dropout_transition=0:normalize=0[amix]`);
    acur = 'amix';
  }

  const pix = job.codec === 'prores' ? 'yuv422p10le' : 'yuv420p';
  if (!ao && job.mask) {
    // letterbox / pillarbox mask (same geometry as the monitor shows)
    const a = maskArea(W, H, job.mask.aspect);
    const col = `black@${f(Math.max(0, Math.min(1, job.mask.opacity)))}`;
    const boxes = a.h < H
      ? [`drawbox=x=0:y=0:w=${W}:h=${a.y}:color=${col}:t=fill`, `drawbox=x=0:y=${a.y + a.h}:w=${W}:h=${H - a.y - a.h}:color=${col}:t=fill`]
      : a.w < W ? [`drawbox=x=0:y=0:w=${a.x}:h=${H}:color=${col}:t=fill`, `drawbox=x=${a.x + a.w}:y=0:w=${W - a.x - a.w}:h=${H}:color=${col}:t=fill`] : [];
    if (boxes.length) {
      g.push(`[${cur}]${boxes.join(',')}[vmask]`);
      cur = 'vmask';
    }
  }
  if (!ao && opts.pictures) {
    // stills / GIF: full-range RGB, read the way a player shows the movie (BT.709)
    g.push(`[${cur}]scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24[vout]`);
  } else if (!ao) g.push(`[${cur}]format=${pix}[vout]`);
  if (!opts.videoOnly) {
    // master: soft edges of the export (no click when it starts/ends mid-sound), then loudness or a safety limiter
    const m: string[] = [`atrim=0:${f(job.total)}`];
    const ef = Math.min(job.edgeFade ?? 0, job.total / 2);
    if (ef > 0) m.push(`afade=t=in:st=0:d=${f(ef)}`, `afade=t=out:st=${f(job.total - ef)}:d=${f(ef)}`);
    const L = job.loudness;
    if (L && ao) m.push(`loudnorm=I=${L.i}:TP=${L.tp}:LRA=11:print_format=json`);
    else if (L && opts.measured) {
      const ms = opts.measured;
      m.push(`loudnorm=I=${L.i}:TP=${L.tp}:LRA=11:measured_I=${ms.input_i}:measured_TP=${ms.input_tp}:measured_LRA=${ms.input_lra}:measured_thresh=${ms.input_thresh}:offset=${ms.target_offset}:linear=true:print_format=none`, 'aresample=48000');
    } else m.push('alimiter=limit=0.98:level=disabled');
    g.push(`[${acur}]${m.join(',')}[aout]`);
  }
  return { inputs, graph: g.join(';\n'), files };
}

const running = new Map<string, ChildProcess>();
const cancelled = new Set<string>();

export function cancelExport(jobId: string) {
  cancelled.add(jobId);
  running.get(jobId)?.kill('SIGKILL');
}

function progressParser(job: ExportJob, stage: string, emit: (p: ExportProgress) => void) {
  let buf = '';
  let fps: number | undefined;
  let speed: string | undefined;
  return (s: string) => {
    buf += s;
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const l of lines) {
      const [k, v] = l.split('=');
      if (k === 'fps') fps = Number(v);
      else if (k === 'speed') speed = v?.trim();
      else if (k === 'out_time_us' || k === 'out_time_ms') {
        const t = Number(v) / 1e6;
        if (!isFinite(t)) continue;
        const p = Math.max(0, Math.min(1, t / job.total));
        const sp = parseFloat(speed || '');
        emit({ jobId: job.jobId, progress: p, fps, speed, eta: sp > 0 ? (job.total - t) / sp : undefined, stage });
      }
    }
  };
}

async function runLossless(job: ExportJob, emit: (p: ExportProgress) => void) {
  const list = ['ffconcat version 1.0'];
  for (const c of job.clips) {
    list.push(`file ${q(c.path)}`);
    if (c.in > 0.001) list.push(`inpoint ${f(c.in)}`);
    list.push(`outpoint ${f(c.in + c.dur)}`);
  }
  const listPath = path.join(job.tmpDir, 'join.ffconcat');
  writeFileSync(listPath, list.join('\n'));
  const args = ['-y', '-hide_banner', '-v', 'error', '-progress', 'pipe:1', '-nostats', '-f', 'concat', '-safe', '0', '-i', listPath,
    '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', job.outPath];
  const r = await run(FFMPEG, args, { onStdout: progressParser(job, 'Lossless join', emit), track: (p) => running.set(job.jobId, p) });
  running.delete(job.jobId);
  return r;
}

const IMG_ARGS: Record<string, string[]> = {
  png: ['-c:v', 'png', '-compression_level', '3'],
  jpg: ['-c:v', 'mjpeg', '-q:v', '2', '-pix_fmt', 'yuvj444p'],
  tiff: ['-c:v', 'tiff', '-compression_algo', 'lzw'],
};

/** One still, a numbered image sequence or an animated GIF: picture only, no sound. */
async function runPictures(job: ExportJob, emit: (p: ExportProgress) => void, t0: number) {
  const kind = job.kind!;
  const hw = job.hardware && process.platform === 'darwin';
  let lastErr = '';
  for (const hwDecode of hw ? [true, false] : [false]) {
    const built = buildFilterGraph(job, hwDecode, { videoOnly: true, pictures: true });
    let graph = built.graph;
    let map = '[vout]';
    let out: string[];
    const fmt = job.image ?? 'png';
    if (kind === 'gif') {
      const gf = job.gif ?? { fps: 15, loop: true };
      // two-pass quality in one go: a palette made from the whole clip, then dithered with it
      graph += `;
[vout]fps=${f(gf.fps)},split[ga][gb];
[ga]palettegen=max_colors=256:stats_mode=diff[gp];
[gb][gp]paletteuse=dither=sierra2_4a:diff_mode=rectangle[gout]`;
      map = '[gout]';
      out = ['-loop', gf.loop ? '0' : '-1', '-t', f(job.total), job.outPath];
    } else if (kind === 'frame') {
      out = [...IMG_ARGS[fmt], '-frames:v', '1', '-update', '1', job.outPath];
    } else {
      mkdirSync(job.outPath, { recursive: true });
      const base = path.basename(job.outPath);
      out = [...IMG_ARGS[fmt], '-start_number', '0', '-t', f(job.total), path.join(job.outPath, `${base}_%06d.${fmt === 'jpg' ? 'jpg' : fmt === 'tiff' ? 'tif' : 'png'}`)];
    }
    const script = path.join(job.tmpDir, 'graph.txt');
    writeFileSync(script, graph);
    for (const fl of built.files) writeFileSync(path.join(job.tmpDir, fl.name), fl.data);
    const args = ['-y', '-hide_banner', '-v', 'error', '-progress', 'pipe:1', '-nostats', ...built.inputs, ...filterScriptArgs(script), '-map', map, ...out];
    writeFileSync(path.join(job.tmpDir, 'command.txt'), [FFMPEG, ...args].map((x) => (/\s/.test(x) ? JSON.stringify(x) : x)).join(' '));
    const stage = kind === 'gif' ? 'Rendering GIF' : kind === 'frame' ? 'Rendering frame' : 'Rendering frames';
    emit({ jobId: job.jobId, progress: 0, stage });
    const r = await run(FFMPEG, args, { onStdout: progressParser(job, stage, emit), track: (p) => running.set(job.jobId, p), cwd: job.tmpDir });
    running.delete(job.jobId);
    if (cancelled.has(job.jobId)) return { ok: false, error: 'Cancelled', seconds: 0 };
    if (r.code === 0) return { ok: true, encoder: kind === 'gif' ? 'GIF' : fmt.toUpperCase(), seconds: (Date.now() - t0) / 1000 };
    lastErr = tail(r.stderr);
  }
  return { ok: false, error: lastErr, seconds: 0 };
}

export async function runExport(job: ExportJob, emit: (p: ExportProgress) => void): Promise<{ ok: boolean; error?: string; encoder?: string; seconds: number }> {
  const t0 = Date.now();
  cancelled.delete(job.jobId);
  if (job.kind === 'aaf' && job.aaf)
    return runAaf(job.aaf, job.outPath, job.tmpDir, job.jobId, emit, { cancelled: () => cancelled.has(job.jobId), track: (p) => running.set(job.jobId, p) });
  if (job.kind && job.kind !== 'video') return runPictures(job, emit, t0);
  if (job.lossless) {
    const r = await runLossless(job, emit);
    if (cancelled.has(job.jobId)) return { ok: false, error: 'Cancelled', seconds: 0 };
    return r.code === 0 ? { ok: true, encoder: 'stream copy', seconds: (Date.now() - t0) / 1000 } : { ok: false, error: tail(r.stderr), seconds: 0 };
  }

  const caps = await encoderCaps();
  let encoders = caps[job.codec].slice();
  if (!job.hardware) encoders = encoders.filter((e) => e.startsWith('lib') || e === 'prores_ks');
  if (!encoders.length) encoders = job.codec === 'hevc' ? ['libx265'] : job.codec === 'prores' ? ['prores_ks'] : ['libx264'];

  const attempts: { enc: string; hwDecode: boolean }[] = [];
  for (const e of encoders) attempts.push({ enc: e, hwDecode: job.hardware && process.platform === 'darwin' });
  if (job.hardware && process.platform === 'darwin') attempts.push({ enc: encoders[encoders.length - 1], hwDecode: false });

  let measured: LoudnessMeasure | null = null;
  if (job.loudness) {
    emit({ jobId: job.jobId, progress: 0, stage: 'Measuring loudness' });
    measured = await measureLoudness(job, emit);
    if (cancelled.has(job.jobId)) return { ok: false, error: 'Cancelled', seconds: 0 };
  }

  let lastErr = '';
  for (const a of attempts) {
    const { inputs, graph, files } = buildFilterGraph(job, a.hwDecode, { measured });
    const script = path.join(job.tmpDir, 'graph.txt');
    writeFileSync(script, graph);
    for (const fl of files) writeFileSync(path.join(job.tmpDir, fl.name), fl.data);
    const audio = job.codec === 'prores' ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', '256k'];
    const args = ['-y', '-hide_banner', '-v', 'error', '-progress', 'pipe:1', '-nostats', ...inputs,
      ...filterScriptArgs(script), '-map', '[vout]', '-map', '[aout]',
      ...encoderArgs(job, a.enc), '-r', f(job.fps), ...audio, '-ar', '48000', '-t', f(job.total),
      ...(job.codec === 'prores' ? [] : ['-movflags', '+faststart']), job.outPath];
    writeFileSync(path.join(job.tmpDir, 'command.txt'), [FFMPEG, ...args].map((x) => (/\s/.test(x) ? JSON.stringify(x) : x)).join(' '));
    emit({ jobId: job.jobId, progress: 0, stage: `Encoding (${a.enc})` });
    const r = await run(FFMPEG, args, { onStdout: progressParser(job, `Encoding (${a.enc})`, emit), track: (p) => running.set(job.jobId, p), cwd: job.tmpDir });
    running.delete(job.jobId);
    if (cancelled.has(job.jobId)) return { ok: false, error: 'Cancelled', seconds: 0 };
    if (r.code === 0) return { ok: true, encoder: a.enc, seconds: (Date.now() - t0) / 1000 };
    lastErr = tail(r.stderr);
    console.error(`[export] ${a.enc} failed:`, lastErr);
  }
  return { ok: false, error: lastErr, seconds: 0 };
}

/** First pass of loudness normalization: render only the sound mix and measure it (EBU R128). */
async function measureLoudness(job: ExportJob, emit: (p: ExportProgress) => void): Promise<LoudnessMeasure | null> {
  const { inputs, graph, files } = buildFilterGraph(job, false, { audioOnly: true });
  const script = path.join(job.tmpDir, 'graph_loudness.txt');
  writeFileSync(script, graph);
  for (const fl of files) writeFileSync(path.join(job.tmpDir, fl.name), fl.data);
  const args = ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1', ...inputs, ...filterScriptArgs(script), '-map', '[aout]', '-f', 'null', '-'];
  const r = await run(FFMPEG, args, { onStdout: progressParser(job, 'Measuring loudness', emit), track: (p) => running.set(job.jobId, p), cwd: job.tmpDir });
  running.delete(job.jobId);
  if (r.code !== 0) {
    console.error('[export] loudness measurement failed:', tail(r.stderr));
    return null;
  }
  const mm = /\{[^{}]*"input_i"[^{}]*\}/.exec(r.stderr);
  if (!mm) return null;
  try {
    const j = JSON.parse(mm[0]) as LoudnessMeasure;
    const i = Number(j.input_i);
    if (!isFinite(i) || i < -70) return null; // (near) silence: nothing to normalize
    return j;
  } catch {
    return null;
  }
}

function tail(s: string) {
  return s.trim().split('\n').slice(-6).join('\n');
}
