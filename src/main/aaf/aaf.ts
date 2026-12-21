/**
 * Sound export for a mix (Pro Tools): AAF (Edit Protocol) laid out the way Media Composer writes one with embedded
 * media. One top-level composition with a timecode track and mono audio tracks (stereo = an L/R pair), clips as
 * master mobs over embedded mono 48 kHz / 24-bit WAV files that carry handles, clip volume as Audio Gain, fades and
 * crossfades as Audio Dissolve transitions (a fade is a dissolve to or from filler).
 */
import { randomBytes } from 'node:crypto';
import { renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import type { ChildProcess } from 'node:child_process';
import type { AafEvent, AafJob, ExportProgress } from '../../shared/types';
import { FFMPEG, run } from '../ffmpeg';
import { writeCfb, type CfbNode, type CfbStorage } from './cfb';
import { AObj, auid, i64, indirectRational, newMobId, objStorage, rational, str, timestamp, u16, u32, u8, ZERO_MOB } from './obj';
import { TEMPLATE } from './template';

const SR = 48000;
const CL = {
  CompositionMob: '0d010101-0101-3500-060e-2b3402060101',
  MasterMob: '0d010101-0101-3600-060e-2b3402060101',
  SourceMob: '0d010101-0101-3700-060e-2b3402060101',
  TimelineMobSlot: '0d010101-0101-3b00-060e-2b3402060101',
  Sequence: '0d010101-0101-0f00-060e-2b3402060101',
  SourceClip: '0d010101-0101-1100-060e-2b3402060101',
  Filler: '0d010101-0101-0900-060e-2b3402060101',
  Transition: '0d010101-0101-1700-060e-2b3402060101',
  OperationGroup: '0d010101-0101-0a00-060e-2b3402060101',
  ConstantValue: '0d010101-0101-3d00-060e-2b3402060101',
  Timecode: '0d010101-0101-1400-060e-2b3402060101',
  WAVEDescriptor: '0d010101-0101-2c00-060e-2b3402060101',
  ImportDescriptor: '0d010101-0101-4a00-060e-2b3402060101',
  NetworkLocator: '0d010101-0101-3200-060e-2b3402060101',
  EssenceData: '0d010101-0101-2300-060e-2b3402060101',
  ContentStorage: '0d010101-0101-1800-060e-2b3402060101',
};
const SOUND = auid('01030202-0200-0000-060e-2b3404010101');
const TIMECODE = auid('01030201-0100-0000-060e-2b3404010101');
const CONTAINER_AAF = auid('4313b571-d8ba-11d2-809b-006008143e6f');
const OP_GAIN = auid('9d2ea894-0968-11d3-8a38-0050040ef7d2');
const OP_DISSOLVE = auid('0c3bea41-fc05-11d2-8a29-0050040ef7d2');
const P_AMPLITUDE = auid('e4962321-2267-11d3-8a4c-0050040ef7d2');
const USAGE_TOPLEVEL = Buffer.from('0201010d01010007060e2b3404010101', 'hex');
const FILE_CLSID = auid('0d010201-0200-0000-060e-2b3403020101');
const DEF_KEY = 0x1b01; // DefinitionObject::Identification

interface Template {
  entries: { p: string; c?: string; d?: string }[];
  tags: number[][];
}
let tpl: Template | null = null;
const template = () => (tpl ??= JSON.parse(inflateSync(Buffer.from(TEMPLATE, 'base64')).toString()) as Template);
/** Index of a weak-reference target (a Dictionary set) in the file's "referenced properties" table. */
function tag(...pids: number[]) {
  const i = template().tags.findIndex((t) => t.length === pids.length && t.every((v, k) => v === pids[k]));
  if (i < 0) throw new Error('AAF template is missing a reference table entry');
  return i;
}

/** Edit rate for a frame rate: NTSC rates as x000/1001. */
export function editRate(fps: number): [number, number] {
  for (const n of [24, 30, 48, 60, 120]) if (Math.abs(fps - (n * 1000) / 1001) < 0.005) return [n * 1000, 1001];
  if (Math.abs(fps - Math.round(fps)) < 1e-3) return [Math.round(fps), 1];
  return [Math.round(fps * 1000), 1000];
}

/** How one sound is split into mono files: FFmpeg pan expressions, and which side of a stereo pair it plays on. */
export function aafChannels(e: Pick<AafEvent, 'srcChannels' | 'chan'>): { pans: string[]; side: 'both' | 'L' | 'R' } {
  const m = e.chan ?? 'st';
  if (e.srcChannels >= 2 && m === 'st') return { pans: ['c0', 'c1'], side: 'both' };
  const pan = e.srcChannels < 2 || m === 'L' ? 'c0' : m === 'R' ? 'c1' : '0.5*c0+0.5*c1';
  return { pans: [pan], side: m === 'onlyL' ? 'L' : m === 'onlyR' ? 'R' : 'both' };
}

function riffHeader(dataBytes: number) {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0); // PCM
  fmt.writeUInt16LE(1, 2); // mono
  fmt.writeUInt32LE(SR, 4);
  fmt.writeUInt32LE(SR * 3, 8);
  fmt.writeUInt16LE(3, 12);
  fmt.writeUInt16LE(24, 14);
  const body = Buffer.concat([Buffer.from('WAVE'), Buffer.from('fmt '), u32(16), fmt, Buffer.from('data'), u32(dataBytes)]);
  return Buffer.concat([Buffer.from('RIFF'), u32(body.length + dataBytes + (dataBytes & 1)), body]);
}

/** Patch a fixed-size property value in a "properties" stream. */
function patchProp(props: Buffer, pid: number, v: Buffer) {
  const n = props.readUInt16LE(2);
  let off = 4 + n * 6;
  for (let i = 0; i < n; i++) {
    const p = props.readUInt16LE(4 + i * 6);
    const len = props.readUInt16LE(4 + i * 6 + 4);
    if (p === pid && len === v.length) v.copy(props, off);
    off += len;
  }
}

interface Clip {
  ev: AafEvent;
  startF: number;
  endF: number;
  pre: number; // handle frames before the used part
  total: number; // frames in the media
  pans: string[];
  side: 'both' | 'L' | 'R';
  t0: number; // media start in the source, s
  samples: number;
  files: string[];
  master?: Buffer;
}

export async function runAaf(
  job: AafJob,
  outPath: string,
  tmpDir: string,
  jobId: string,
  emit: (p: ExportProgress) => void,
  ctl: { cancelled: () => boolean; track: (p: ChildProcess) => void },
): Promise<{ ok: boolean; error?: string; seconds: number }> {
  const t0 = Date.now();
  const [rn, rd] = editRate(job.fps);
  const fr = rn / rd;
  const F = (s: number) => Math.round(s * fr + 1e-9);
  const tags = { dd: tag(2, 0x3b04, 0x2605), param: tag(2, 0x3b04, 0x2604), cont: tag(2, 0x3b04, 0x2608), op: tag(2, 0x3b04, 0x2603) };

  // 1) frames, handles and media per sound
  const tracks = job.tracks.map((t) => ({
    name: t.name,
    clips: t.events
      .map((ev): Clip | null => {
        const startF = F(ev.start);
        const endF = F(ev.start + ev.dur);
        const len = endF - startF;
        if (len <= 0) return null;
        const h = F(Math.max(0, ev.handle));
        const pre = Math.max(0, Math.min(h, Math.floor(ev.in * fr + 1e-6)));
        const post = Math.max(0, Math.min(h, Math.floor((ev.srcDur - ev.in - len / fr) * fr + 1e-6)));
        const total = pre + len + post;
        const ch = aafChannels(ev);
        return { ev, startF, endF, pre, total, ...ch, t0: Math.max(0, ev.in - pre / fr), samples: Math.round((total * SR * rd) / rn), files: [] };
      })
      .filter((c): c is Clip => !!c)
      .sort((a, b) => a.startF - b.startF),
  }));
  const all = tracks.flatMap((t) => t.clips);
  if (!all.length) return { ok: false, error: 'No sound to export', seconds: 0 };

  // 2) render each sound's mono files (24-bit PCM)
  for (let i = 0; i < all.length; i++) {
    if (ctl.cancelled()) return { ok: false, error: 'Cancelled', seconds: 0 };
    const c = all[i];
    emit({ jobId, progress: (i / all.length) * 0.9, stage: `Rendering sound ${i + 1}/${all.length}` });
    const n = c.samples;
    const down = c.ev.srcChannels > 2 ? 'aformat=channel_layouts=stereo,' : '';
    const k = c.pans.length;
    const tail = (p: string, j: number) => `pan=mono|c0=${p},apad=whole_len=${n},atrim=end_sample=${n}[o${j}]`;
    const graph =
      k === 1
        ? `[0:a:0]aresample=${SR},${down}${tail(c.pans[0], 0)}`
        : `[0:a:0]aresample=${SR},${down}asplit=${k}${c.pans.map((_, j) => `[s${j}]`).join('')};` + c.pans.map((p, j) => `[s${j}]${tail(p, j)}`).join(';');
    const args = ['-v', 'error', '-nostdin', '-y'];
    if (c.t0 > 0) args.push('-ss', c.t0.toFixed(6));
    args.push('-i', c.ev.path, '-vn', '-filter_complex', graph);
    c.files = c.pans.map((_, j) => path.join(tmpDir, `aaf_${i}_${j}.pcm`));
    c.files.forEach((f, j) => args.push('-map', `[o${j}]`, '-c:a', 'pcm_s24le', '-f', 's24le', f));
    const r = await run(FFMPEG, args, { track: ctl.track });
    if (ctl.cancelled()) return { ok: false, error: 'Cancelled', seconds: 0 };
    if (r.code !== 0) return { ok: false, error: `Sound of “${c.ev.name}”: ${r.stderr.trim().split('\n').slice(-3).join(' ')}`, seconds: 0 };
  }
  emit({ jobId, progress: 0.92, stage: 'Writing AAF' });

  // 3) mobs
  const now = timestamp();
  const mobs: AObj[] = [];
  const essence: AObj[] = [];
  const mobBase = (cls: string, id: Buffer, name: string | null, slots: AObj[]) => {
    const m = new AObj(cls).data(0x4401, id);
    if (name != null) m.data(0x4402, str(name));
    return m.vector(0x4403, 'Slots', slots).data(0x4404, now).data(0x4405, now);
  };
  const slot = (id: number, seg: AObj, track: number, name?: string) => {
    const s = new AObj(CL.TimelineMobSlot).data(0x4801, u32(id));
    if (name) s.data(0x4802, str(name));
    return s.strong(0x4803, 'Segment', seg).data(0x4804, u32(track)).data(0x4b01, rational(rn, rd)).data(0x4b02, i64(0));
  };
  const dd = (o: AObj, def = SOUND) => o.weak(0x0201, tags.dd, DEF_KEY, def);
  const sclip = (len: number, mob: Buffer, slotId: number, start: number) =>
    dd(new AObj(CL.SourceClip)).data(0x0202, i64(len)).data(0x1101, mob).data(0x1102, u32(slotId)).data(0x1201, i64(start));
  const filler = (len: number) => dd(new AObj(CL.Filler)).data(0x0202, i64(len));
  const constant = (def: Buffer, n: number, d: number) => new AObj(CL.ConstantValue).data(0x4c01, def).data(0x4d01, indirectRational(n, d));
  const opGroup = (op: Buffer, len: number, inputs: AObj[], params: AObj[]) => {
    const o = dd(new AObj(CL.OperationGroup)).data(0x0202, i64(len)).weak(0x0b01, tags.op, DEF_KEY, op);
    if (inputs.length) o.vector(0x0b02, 'InputSegments', inputs);
    if (params.length) o.set(0x0b03, 'Parameters', params, DEF_KEY, 16, (p) => p.get(0x4c01)!);
    return o;
  };
  const transition = (len: number) =>
    dd(new AObj(CL.Transition)).data(0x0202, i64(len)).strong(0x1801, 'OperationGroup', opGroup(OP_DISSOLVE, len, [], [])).data(0x1802, i64(Math.floor(len / 2)));

  // original files, for reference (import source mobs with a link to the file)
  const imports = new Map<string, { id: Buffer; slots: number }>();
  for (const c of all) {
    if (imports.has(c.ev.path)) continue;
    const id = newMobId();
    const n = Math.max(1, c.ev.srcChannels);
    const len = Math.ceil(c.ev.srcDur * fr) + 1;
    const desc = new AObj(CL.ImportDescriptor).vector(0x2f01, 'Locator', [new AObj(CL.NetworkLocator).data(0x4001, str(pathToFileURL(c.ev.path).href))]);
    const slots = Array.from({ length: n }, (_, k) => slot(k + 1, sclip(len, ZERO_MOB, 0, 0), k + 1));
    mobs.push(mobBase(CL.SourceMob, id, path.basename(c.ev.path), slots).strong(0x4701, 'EssenceDescription', desc));
    imports.set(c.ev.path, { id, slots: n });
  }
  // a master clip per sound over one embedded mono file per channel
  for (const c of all) {
    const imp = imports.get(c.ev.path)!;
    const mslots: AObj[] = [];
    c.files.forEach((file, j) => {
      const fid = newMobId();
      const bytes = statSync(file).size;
      const head = riffHeader(bytes);
      const srcSlot = Math.min(imp.slots, c.pans[j] === 'c1' ? 2 : 1);
      const desc = new AObj(CL.WAVEDescriptor)
        .data(0x3001, rational(SR, 1))
        .data(0x3002, i64(c.samples))
        .weak(0x3004, tags.cont, DEF_KEY, CONTAINER_AAF)
        .data(0x3801, head);
      const suffix = c.files.length > 1 ? (j ? '.R' : '.L') : '';
      mobs.push(mobBase(CL.SourceMob, fid, `${c.ev.name}${suffix}`, [slot(1, sclip(c.total, imp.id, srcSlot, Math.round(c.t0 * fr)), 1)]).strong(0x4701, 'EssenceDescription', desc));
      essence.push(new AObj(CL.EssenceData).data(0x2701, fid).stream(0x2702, 'Data', [head, { file, size: bytes }, ...(bytes & 1 ? [Buffer.alloc(1)] : [])]));
      mslots.push(slot(j + 1, sclip(c.total, fid, 1, 0), j + 1));
    });
    c.master = newMobId();
    mobs.push(mobBase(CL.MasterMob, c.master, c.ev.name, mslots));
  }

  // 4) the sequence
  const comp: AObj[] = [];
  let end = 0;
  let phys = 0;
  const sides = (t: (typeof tracks)[number]) => (t.clips.some((c) => c.pans.length > 1 || c.side !== 'both') ? (['L', 'R'] as const) : (['M'] as const));
  const usedNames = new Set<string>();
  for (const t of tracks) {
    if (!t.clips.length) continue;
    const ss = sides(t);
    for (const side of ss) {
      const cl = t.clips.filter((c) => side === 'M' || c.side === 'both' || c.side === side);
      if (!cl.length) continue;
      // transitions inside each clip: crossfade overlaps first, then fades, scaled to fit
      const xin = cl.map((c, i) => (i > 0 && c.startF < cl[i - 1].endF ? cl[i - 1].endF - c.startF : -1));
      const xout = cl.map((_, i) => (i < cl.length - 1 && xin[i + 1] >= 0 ? xin[i + 1] : -1));
      const fades = cl.map((c, i) => {
        const len = c.endF - c.startF;
        let fi = xin[i] >= 0 ? 0 : F(c.ev.fadeIn);
        let fo = xout[i] >= 0 ? 0 : F(c.ev.fadeOut);
        const room = len - Math.max(0, xin[i]) - Math.max(0, xout[i]);
        if (fi + fo > room && fi + fo > 0) {
          const k = Math.max(0, room) / (fi + fo);
          fi = Math.floor(fi * k);
          fo = Math.floor(fo * k);
        }
        return { fi, fo };
      });
      const comps: AObj[] = [];
      let len = 0;
      const push = (o: AObj, l: number, isTrans = false) => {
        comps.push(o);
        len += isTrans ? -l : l;
      };
      cl.forEach((c, i) => {
        const l = c.endF - c.startF;
        const k = c.pans.length > 1 && side === 'R' ? 2 : 1;
        let seg = sclip(l, c.master!, k, c.pre);
        if (Math.abs(c.ev.volume - 1) > 1e-4) seg = opGroup(OP_GAIN, l, [seg], [constant(P_AMPLITUDE, Math.round(Math.min(3.99, Math.max(0, c.ev.volume)) * 2 ** 29), 2 ** 29)]);
        if (xin[i] >= 0) {
          push(transition(xin[i]), xin[i], true);
        } else {
          const prev = i > 0 ? cl[i - 1] : null;
          const fo = prev ? fades[i - 1].fo : 0;
          const gap = c.startF - (prev ? prev.endF : 0);
          if (fo) push(transition(fo), fo, true);
          const fill = fo + gap + fades[i].fi;
          if (fill > 0) push(filler(fill), fill);
          if (fades[i].fi) push(transition(fades[i].fi), fades[i].fi, true);
        }
        push(seg, l);
      });
      const lastFo = fades[cl.length - 1].fo;
      if (lastFo) {
        push(transition(lastFo), lastFo, true);
        push(filler(lastFo), lastFo);
      }
      end = Math.max(end, len);
      // no Audio Pan around the track: Media Composer can't read it and then drops the crossfades inside (tested);
      // a stereo pair is just two mono tracks, L above R, as Avid hands them to Pro Tools
      const seg = dd(new AObj(CL.Sequence)).data(0x0202, i64(len)).vector(0x1001, 'Components', comps);
      phys++;
      let name = `A${phys}`;
      if (usedNames.has(name)) name = `${name}_${phys}`;
      usedNames.add(name);
      comp.push(slot(phys + 1, seg, phys, name));
    }
  }
  const tc = new AObj(CL.Timecode).weak(0x0201, tags.dd, DEF_KEY, TIMECODE).data(0x0202, i64(end)).data(0x1501, i64(Math.round(job.tcStart * Math.round(fr)))).data(0x1502, u16(Math.round(fr))).data(0x1503, u8(0));
  comp.unshift(slot(1, tc, 1, 'TC1'));
  mobs.push(mobBase(CL.CompositionMob, newMobId(), job.name, comp).data(0x4408, USAGE_TOPLEVEL));

  const content = new AObj(CL.ContentStorage)
    .set(0x1901, 'Mobs', mobs, 0x4401, 32, (m) => m.get(0x4401)!)
    .set(0x1902, 'EssenceData', essence, 0x2701, 32, (e) => e.get(0x2701)!);

  // 5) template (dictionaries) + content → file
  const root = buildTree(objStorage(content, 'Content-3b03'), now);
  const part = `${outPath}.part`;
  try {
    writeCfb(part, root, FILE_CLSID);
    renameSync(part, outPath);
  } catch (e) {
    rmSync(part, { force: true });
    return { ok: false, error: String((e as Error).message || e), seconds: 0 };
  }
  emit({ jobId, progress: 1, stage: 'Done' });
  return { ok: true, seconds: (Date.now() - t0) / 1000 };
}

function buildTree(content: CfbStorage, now: Buffer): CfbStorage {
  const t = template();
  const nodes = new Map<string, CfbStorage>();
  let root: CfbStorage | null = null;
  for (const e of t.entries) {
    const parentPath = e.p === '/' ? '' : e.p.slice(0, e.p.lastIndexOf('/')) || '/';
    const name = e.p === '/' ? 'Root Entry' : e.p.slice(e.p.lastIndexOf('/') + 1);
    let node: CfbNode;
    if (e.d !== undefined) {
      const data = Buffer.from(e.d, 'base64');
      if (e.p === '/Header-2/properties') patchProp(data, 0x3b02, now);
      if (e.p.startsWith('/Header-2/Identifi') && e.p.endsWith('/properties')) {
        patchProp(data, 0x3c06, now);
        patchProp(data, 0x3c09, randomBytes(16));
      }
      node = { kind: 'stream', name, parts: [data] };
    } else {
      node = e.p === '/Header-2/Content-3b03' ? content : { kind: 'storage', name, clsid: e.c ? auid(e.c) : undefined, children: [] };
      nodes.set(e.p, node);
      if (e.p === '/') root = node;
    }
    if (e.p !== '/') nodes.get(parentPath)!.children.push(node);
  }
  return root!;
}
