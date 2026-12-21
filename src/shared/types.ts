import type { XfStyle } from './transitions';
// Shared data model between main and renderer.

export type MediaKind = 'video' | 'audio' | 'image';

export interface MediaInfo {
  id: string;
  /** folder in the media panel (none = top level) */
  folder?: string;
  /** marked as a favourite in the media panel (star, or a paw in the cat skins) */
  fav?: boolean;
  path: string;
  name: string;
  kind: MediaKind;
  duration: number; // seconds (images: 0)
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  vcodec?: string;
  acodec?: string;
  /** audio channels of the first audio stream (1 = mono, 2 = stereo, …) */
  channels?: number;
  pixFmt?: string;
  sampleRate?: number;
  /** file actually used for preview playback (proxy when the source codec can't play in Chromium) */
  previewPath?: string;
  /** later = needed but not made yet: made when the clip is cut into a timeline or opened in the viewer */
  proxyState?: 'none' | 'building' | 'ready' | 'failed' | 'later';
  /** small, keyframe-dense copy used only while scrubbing (instant seeks) */
  scrubPath?: string;
  thumbs?: string; // horizontal sprite path
  thumbCount?: number;
  waveform?: string; // png path
  /** custom thumbnail chosen in the source viewer: source time and the saved frame */
  poster?: number;
  posterPath?: string;
  /** moments marked in the source viewer (M) */
  markers?: Marker[];
}

export interface Marker {
  id: string;
  /** source time, seconds (on a whole frame) */
  t: number;
  note?: string;
  color?: MarkerColor;
}
export type MarkerColor = 'red' | 'yellow' | 'green' | 'blue' | 'violet';

export interface ColorFx {
  brightness: number; // -1..1 (0 = neutral)
  contrast: number; // 0..2 (1 = neutral)
  saturation: number; // 0..3 (1 = neutral)
  vignette: number; // 0..1
  blur?: number; // whole-frame gaussian blur, px at 1080p (0 = off)
  pixelate?: number; // whole-frame pixel block size, px at 1080p (0 = off)
  /** 3D LUT applied first (before the sliders): 'builtin:<id>' or the path of an imported .cube */
  lut?: string;
  /** LUT strength 0..1 (missing = 1) */
  lutMix?: number;
}

export const NEUTRAL_FX: ColorFx = { brightness: 0, contrast: 1, saturation: 1, vignette: 0, blur: 0, pixelate: 0 };

/** Clip on the main (magnetic) video track. Timeline position is implied by order. */
export interface VideoClip {
  id: string;
  mediaId: string;
  in: number; // source in-point (s)
  out: number; // source out-point (s); for images = duration
  volume: number; // 0..2
  muted: boolean;
  fadeIn: number;
  fadeOut: number;
  fit: 'fit' | 'fill';
  fx: ColorFx;
  /** only in the project as it plays: cross dissolve with the previous clip as an overlap, seconds */
  xfade?: number;
  /** cross dissolve on the cut before this clip (uses the spare frames past the cut; the edit never changes) */
  dis?: CutDis;
  /** look of that dissolve (none = plain cross dissolve) */
  disStyle?: XfStyle;
  /** fade from black / silence reaching past the In edge into empty space (seconds, uses spare frames) */
  fadePre?: number;
  /** fade to black / silence reaching past the Out edge into empty space */
  fadePost?: number;
  /** the clip's sound lives on the Audio track as a linked item (its own volume/mute are unused) */
  detached?: boolean;
  /** empty space (black) before this clip on Video 1, seconds; a clip after a gap has no dissolve */
  gap?: number;
  /** AAF export: media kept before and after the used part for the mix, s (missing = the export's default) */
  handle?: number;
}

/** Clip on an upper video track (Video 2, 3, …): free position in time, composited over the tracks below. */
export interface LayerClip {
  id: string;
  mediaId: string;
  track: number; // 2 = Video 2, …
  start: number;
  in: number;
  duration: number;
  volume: number;
  muted: boolean;
  fadeIn: number;
  fadeOut: number;
  x: number; // center, 0..1
  y: number;
  scale: number; // width as fraction of frame width
  opacity: number;
  detached?: boolean;
  /** color and whole-clip effects, as on Video 1 (missing = neutral) */
  fx?: ColorFx;
  /** cross dissolve on the cut with the clip just before it on this track */
  dis?: CutDis;
  /** fade from black / silence reaching past the In edge into empty space (seconds, uses spare frames) */
  fadePre?: number;
  /** fade to black / silence reaching past the Out edge into empty space */
  fadePost?: number;
  /** AAF export: media kept before and after the used part for the mix, s (missing = the export's default) */
  handle?: number;
}

/** A cross dissolve on a cut: seconds it reaches before (l) and after (r) the cut. Equal = centered on the cut. */
export type CutDis = { l: number; r: number };

export interface TextStyle {
  fontFamily: string;
  fontSize: number; // px at 1080p reference height
  color: string;
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  bgColor: string;
  bgOpacity: number; // 0..1
  outlineColor: string;
  outlineWidth: number; // px at 1080p
  shadow: boolean;
  maxWidth: number; // fraction of frame width
}

interface OverlayBase {
  id: string;
  start: number;
  duration: number;
  fadeIn: number;
  fadeOut: number;
}

export interface TextItem extends OverlayBase {
  type: 'text';
  text: string;
  x: number; // anchor center, 0..1
  y: number;
  style: TextStyle;
}

export interface ImageItem extends OverlayBase {
  type: 'image';
  mediaId: string;
  x: number;
  y: number;
  scale: number; // width as fraction of frame width
  opacity: number;
}

export type ShapeKind = 'rect' | 'ellipse' | 'path';

export interface BlurShape {
  kind: ShapeKind;
  /** normalized points. rect/ellipse: [x0,y0,x1,y1]; path: [x,y,x,y,...] */
  pts: number[];
}

/** Motion from the point tracker: per-frame offset of all shapes of a blur item. */
export interface BlurTrack {
  t0: number; // project time of the first sample
  fps: number;
  /** normalized offsets per frame: [dx0, dy0, dx1, dy1, ...]; 0,0 at the anchor frame */
  d: number[];
  anchor: number; // project time where the shapes were placed
}

export interface BlurItem extends OverlayBase {
  type: 'blur';
  shapes: BlurShape[];
  track?: BlurTrack;
  mode: 'blur' | 'pixelate';
  strength: number; // blur sigma px at 1080p, or pixel block size at 1080p
  feather: number; // px at 1080p
  invert: boolean;
}

/** Film grain over the picture (below graphics and titles). */
export interface GrainItem extends OverlayBase {
  type: 'grain';
  amount: number; // 0..1 (std = amount · GRAIN_STD levels in the mid-tones)
  size: number; // 0.5..3, relative to a 1080p frame
}

export type OverlayItem = TextItem | ImageItem | BlurItem | GrainItem;

export interface AudioItem {
  id: string;
  mediaId: string;
  start: number;
  in: number;
  duration: number;
  volume: number;
  muted?: boolean;
  fadeIn: number;
  fadeOut: number;
  /** id of the video clip (main track or upper track) this is the sound of */
  link?: string;
  /** position relative to the linked clip: start offset, end offset, source slip (all 0 = exactly under it) */
  lk?: { off: number; endOff: number; slip: number };
  /** audio track it is on (0 = A1); overlaps still move down */
  lane?: number;
  /** crossfade on the cut with the sound just before it on this track */
  dis?: CutDis;
  /** fade from black / silence reaching past the In edge into empty space (seconds, uses spare frames) */
  fadePre?: number;
  /** fade to black / silence reaching past the Out edge into empty space */
  fadePost?: number;
  /** how the source channels play: as they are (default; mono plays on both sides), one side to both, a mono mix, or a mono source panned to one side */
  chan?: ChanMode;
  /** AAF export: media kept before and after the used part for the mix, s (missing = the export's default) */
  handle?: number;
}

export type ChanMode = 'st' | 'L' | 'R' | 'mix' | 'onlyL' | 'onlyR';
/** FFmpeg pan for a channel mode, applied after the input is made stereo (c0 = left, c1 = right). */
export function chanPan(m?: ChanMode): string | null {
  switch (m) {
    case 'L': return 'pan=stereo|c0=c0|c1=c0';
    case 'R': return 'pan=stereo|c0=c1|c1=c1';
    case 'mix': return 'pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1';
    case 'onlyL': return 'pan=stereo|c0=0.5*c0+0.5*c1|c1=0*c0';
    case 'onlyR': return 'pan=stereo|c0=0*c0|c1=0.5*c0+0.5*c1';
    default: return null;
  }
}

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  bg: string;
  /** letterbox / pillarbox mask to a picture aspect (e.g. 2.39); burned into the export unless burn === false */
  mask?: ProjectMask;
  /** show action/title safe guides in the monitor (never exported) */
  guides?: boolean;
}

export interface ProjectMask {
  aspect: number;
  /** 1 = solid black */
  opacity: number;
  burn?: boolean;
}

/** Visible picture inside a W×H frame masked to `aspect` (bars on top/bottom or the sides), even pixel sizes. */
export function maskArea(W: number, H: number, aspect: number) {
  const even = (v: number) => Math.round(v / 2) * 2;
  if (!(aspect > 0)) return { x: 0, y: 0, w: W, h: H };
  if (aspect > W / H) {
    const h = Math.min(H, even(W / aspect));
    return { x: 0, y: (H - h) / 2, w: W, h };
  }
  const w = Math.min(W, even(H * aspect));
  return { x: (W - w) / 2, y: 0, w, h: H };
}

export interface Project {
  version: 1;
  settings: ProjectSettings;
  media: MediaInfo[];
  clips: VideoClip[];
  vclips: LayerClip[];
  overlays: OverlayItem[];
  audio: AudioItem[];
  /** In/Out marks (project time) for exporting a part of the timeline */
  marks?: { in?: number; out?: number };
  /** timeline markers (t = timeline time), for moments not tied to a clip; clip markers live on the media */
  markers?: Marker[];
  /** tracks switched off (not seen / not heard, not exported): 'text' | 'image' | 'fx' | 'v1' | 'v2'… | 'audio' */
  tracksOff?: string[];
  /** custom track names by track key (same keys as tracksOff) */
  trackNames?: Record<string, string>;
  /** look of the whole timeline: a 3D LUT over all video tracks (below titles and graphics) */
  look?: TimelineLook;
  /**
   * All timelines of the project, in order. The open one keeps its items in the fields above
   * (so everything else works on it directly); the others carry theirs in `data`.
   * Missing in older projects = one timeline.
   */
  timelines?: TimelineEntry[];
  /** folders in the media panel */
  folders?: MediaFolder[];
  /** id of the open timeline */
  activeTimeline?: string;
  /** work tracker numbers; only in the saved file, never in the editing state */
  tracker?: import('../renderer/lib/tracker').ProjectStats;
}

/** The parts of a project that belong to one timeline. */
export interface TimelineData {
  clips: VideoClip[];
  vclips: LayerClip[];
  overlays: OverlayItem[];
  audio: AudioItem[];
  marks?: { in?: number; out?: number };
  markers?: Marker[];
  /** tracks switched off (not seen / not heard, not exported): 'text' | 'image' | 'fx' | 'v1' | 'v2'… | 'audio' */
  tracksOff?: string[];
  /** custom track names by track key (same keys as tracksOff) */
  trackNames?: Record<string, string>;
  /** look of the whole timeline: a 3D LUT over all video tracks (below titles and graphics) */
  look?: TimelineLook;
}

export interface MediaFolder { id: string; name: string }

export interface TimelineEntry {
  id: string;
  name: string;
  /** only for timelines that are not open */
  data?: TimelineData;
  /** playhead when it was last left */
  t?: number;
}

// ---------- export ----------

export type Codec = 'h264' | 'hevc' | 'prores';
export type Quality = 'high' | 'balanced' | 'small';

export interface TimelineLook {
  lut: string;
  mix?: number;
}

export interface ExportClip {
  path: string;
  kind: 'video' | 'image';
  in: number;
  dur: number;
  hasAudio: boolean;
  volume: number;
  muted: boolean;
  fadeIn: number;
  fadeOut: number;
  fit: 'fit' | 'fill';
  fx: ColorFx;
  xfade: number; // cross dissolve with the previous clip (effective, s)
  /** look of that dissolve */
  xstyle?: XfStyle;
  /** .cube in tmpDir (strength already baked in) */
  lutFile?: string;
  /** black filler on Video 1 (no file, silent) */
  gap?: boolean;
}

export interface ExportVClip {
  path: string;
  kind: 'video' | 'image';
  start: number;
  in: number;
  dur: number;
  x: number; // output px, top-left
  y: number;
  w: number;
  h: number;
  opacity: number;
  fadeIn: number;
  fadeOut: number;
  fx?: ColorFx;
  /** .cube in tmpDir (strength already baked in) */
  lutFile?: string;
}

/** A layer of rasterized overlays that don't overlap in time: a list of full-frame PNG frames with durations. */
export interface ExportLayer {
  frames: { file: string; dur: number }[]; // files relative to job temp dir; '' = transparent
}

export interface ExportBlur {
  mask: string; // png in temp dir (cropped region, grayscale)
  x: number;
  y: number;
  w: number;
  h: number;
  start: number;
  end: number;
  mode: 'blur' | 'pixelate';
  strength: number; // output px (pixelate: even block size)
  invert: boolean;
  /** tracked motion: per output frame from `start`, offsets in output px [dx0,dy0,dx1,dy1,...] */
  motion?: number[];
}

export interface ExportGrain {
  start: number;
  end: number;
  amount: number;
  size: number;
}

export interface TrackRequest {
  id: string;
  clips: ExportClip[];
  total: number;
  width: number;
  height: number;
  fps: number;
  bg: string;
  start: number; // range to track (project time)
  end: number;
  anchor: number; // frame where the box is placed
  box: [number, number, number, number]; // normalized x0,y0,x1,y1 at the anchor
}

export interface TrackResult {
  ok: boolean;
  error?: string;
  t0: number;
  fps: number;
  d: number[];
  lost?: number; // first project time where the tracker lost the object
}

export interface ExportAudio {
  path: string;
  start: number;
  in: number;
  dur: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  chan?: ChanMode;
  /** mono source: copied to both sides at full level (as in the preview), not the −3 dB upmix */
  mono?: boolean;
  /** fades that are halves of a crossfade: equal power (quarter sine) */
  eqIn?: boolean;
  eqOut?: boolean;
}

export interface ExportJob {
  jobId: string;
  /** main Video track switched off: its picture is replaced by the background (timing and sound stay) */
  hideBase?: boolean;
  tmpDir: string;
  outPath: string;
  width: number;
  height: number;
  fps: number;
  bg: string;
  codec: Codec;
  quality: Quality;
  hardware: boolean;
  lossless: boolean;
  total: number;
  clips: ExportClip[];
  vclips: ExportVClip[];
  layers: ExportLayer[];
  blurs: ExportBlur[];
  grains?: ExportGrain[];
  audio: ExportAudio[];
  /** fade the whole mix in/out at the start/end of the export (s) */
  edgeFade?: number;
  /** two-pass loudness normalization target */
  loudness?: { i: number; tp: number };
  /** letterbox / pillarbox burned over the picture */
  mask?: { aspect: number; opacity: number };
  /** timeline look: .cube in tmpDir applied over all video tracks, below titles/graphics */
  lutFile?: string;
  /** what comes out: a movie (default), one still, a numbered image sequence (outPath = folder), or an animated GIF */
  kind?: ExportKind;
  /** still / sequence file type */
  image?: ImageFormat;
  /** GIF frame rate and looping */
  gif?: { fps: number; loop: boolean };
  /** sound for a mix (Pro Tools): AAF with embedded WAV media */
  aaf?: AafJob;
}

/** One sound on an AAF track (seconds, project time; fades are inside the span, overlaps on a track are crossfades). */
export interface AafEvent {
  path: string;
  name: string;
  srcDur: number;
  srcChannels: number;
  start: number;
  in: number;
  dur: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  chan?: ChanMode;
  /** extra media kept before and after the used part, s */
  handle: number;
}
export interface AafTrack {
  name: string;
  events: AafEvent[];
}
export interface AafJob {
  name: string;
  fps: number;
  /** sequence start timecode, s (01:00:00:00 = 3600) */
  tcStart: number;
  tracks: AafTrack[];
}

export type ExportKind = 'video' | 'frame' | 'sequence' | 'gif' | 'aaf';
export type ImageFormat = 'png' | 'jpg' | 'tiff';

export interface LoudnessMeasure {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

export interface EncoderCaps {
  h264: string[]; // ordered best-first, e.g. ['h264_videotoolbox','libx264']
  hevc: string[];
  prores: string[];
}

export interface ExportProgress {
  jobId: string;
  progress: number; // 0..1
  fps?: number;
  speed?: string;
  eta?: number;
  stage: string;
}
