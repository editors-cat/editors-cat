/**
 * Editor's Cat Fake Cut: a random but plausible edit of the project's material, performed live in the app
 * like a real editor would do it: the source opens in the monitor and scrubs, In and Out get marked,
 * the shot is spliced onto a NEW timeline, the playhead follows, tails get trimmed, music and a title go in last.
 * The real cut is never touched. Cuts land on whole frames, pictures keep their linked sound,
 * and the whole show is one undo step. Esc or a click stops it and keeps what is there.
 */
import type { MediaInfo, Project, TextItem } from '../../shared/types';
import { pick, QUIPS } from './cat';
import { engine } from './engine';
import { closeSource, openSource, srcEl } from './source';
import { beginTx, endTx, getState, setState, toast, uid, update, zoomAnchor } from './store';
import { awardEvent, fakeWork } from './tracker';
import { clipStarts, DEFAULT_TEXT, fmtTime, newAudio, newAudioLane, placeClip, toFrame, totalDuration } from './timeline';
import { newTimelineWith } from './timelines';
import { analyzeBeats, hitNear, type BeatMap } from './beats';

export type FakeStyle = 'trailer' | 'doc' | 'music' | 'hiphop' | 'fight';
export const FAKE_STYLES: { id: FakeStyle; name: string; note: string }[] = [
  { id: 'trailer', name: 'Trailer', note: 'Short shots that get faster, a title at the end.' },
  { id: 'doc', name: 'Documentary', note: 'Long takes, dissolves, the odd still.' },
  { id: 'music', name: 'Music video', note: 'Cuts on the beat over your music, if there is any.' },
  { id: 'hiphop', name: 'Hip hop montage', note: 'Listens to the track: cuts land a frame before each hit, with stutters and double-time runs.' },
  { id: 'fight', name: 'Fight Club', note: 'Calm takes with single frames spliced in. You didn’t see anything.' },
];

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

type Shot = { mediaId: string; in: number; out: number; still?: boolean; xfade?: number; trim?: number; stutter?: boolean; hit?: boolean; flash?: number; cont?: boolean };
type Plan = { shots: Shot[]; music?: { mediaId: string; dur: number; in?: number }; title?: { start: number; dur: number }; linkedVol: number; info?: string };

/** Picks shots from the material: a random video (not the same twice in a row), a part not used yet. */
function chooser(p: Project) {
  const fps = p.settings.fps;
  const fr = (t: number) => toFrame(t, fps);
  const videos = p.media.filter((m) => m.kind === 'video' && m.duration >= 0.5);
  const stills = p.media.filter((m) => m.kind === 'image');
  const used = new Map<string, [number, number][]>();
  let last: MediaInfo | undefined;
  return (len: number): Shot | null => {
    if (!videos.length) return stills.length ? { mediaId: pick(stills).id, in: 0, out: len, still: true } : null;
    let m = pick(videos);
    if (videos.length > 1) for (let k = 0; k < 4 && m === last; k++) m = pick(videos);
    last = m;
    const l = Math.min(len, fr(m.duration));
    const spans = used.get(m.id) ?? [];
    let inn = 0;
    for (let k = 0; k < 8; k++) {
      inn = fr(rnd(0, Math.max(0, m.duration - l)));
      if (!spans.some(([a, b]) => inn < b && inn + l > a)) break;
    }
    spans.push([inn, inn + l]);
    used.set(m.id, spans);
    return { mediaId: m.id, in: inn, out: fr(inn + l) };
  };
}

/**
 * Hip hop montage: the cut points come from the track. Each shot is 1, 2 or 4 beats (longer at the start),
 * the cut lands on the strongest hit near that beat and one frame BEFORE it, so the new picture is already
 * there when the kick or snare hits. Now and then a stutter (the same moment repeated on half beats)
 * or a double-time run of short shots.
 */
function planHipHop(p: Project, target: number, music: MediaInfo | undefined, map: BeatMap | null): Plan | null {
  const fps = p.settings.fps;
  const f1 = 1 / fps;
  const fr = (t: number) => toFrame(t, fps);
  const next = chooser(p);
  const period = map?.period ?? 60 / 90;
  const phase = map?.phase ?? 0;
  const musicIn = map ? Math.max(0, fr(map.start) - f1) : 0;
  if (music) target = Math.min(target, Math.max(4, (map?.duration ?? music.duration) - musicIn));
  const grid = (s: number) => phase + Math.round((s - phase) / period) * period;
  /** Timeline time of the cut for a nominal song time: on the hit, minus one frame. */
  const cutAt = (song: number, win: number) => {
    const h = map ? hitNear(map, song, win) : null;
    return { t: fr((h ? h.t : grid(song)) - musicIn) - f1, hit: !!h };
  };
  const shots: Shot[] = [];
  let t = 0;
  let beat = 0;
  for (let n = 0; t < target - 0.3 && n < 600; n++) {
    const run = beat >= 8 && Math.random() < 0.12;
    const L = run ? 0.5 : beat < 8 ? pick([2, 4]) : pick([1, 1, 2, 2, 2, 4]);
    const reps = run ? 4 : 1;
    for (let r = 0; r < reps && t < target - 0.3; r++) {
      beat += L;
      const c = cutAt(musicIn + t + L * period, period * (L < 1 ? 0.2 : 0.3));
      let end = Math.min(c.t, fr(target));
      if (end - t < 6 * f1) end = t + fr(L * period); // too close: stay on the grid
      const len = fr(end - t);
      if (len < 4 * f1) break;
      const stutter = !run && L >= 1 && beat > 8 && Math.random() < 0.14;
      if (stutter) {
        // the same moment, two or three times on the half beat
        const k = L >= 2 ? 3 : 2;
        const s0 = next(len / k);
        if (!s0) return null;
        let used = 0;
        for (let i = 0; i < k; i++) {
          const l = i === k - 1 ? len - used : fr(len / k);
          shots.push({ ...s0, out: fr(s0.in + l), stutter: true, hit: i === k - 1 && c.hit });
          used += l;
        }
      } else {
        const s = next(len);
        if (!s) return null;
        shots.push({ ...s, out: s.still ? len : s.out, hit: c.hit });
      }
      t += len;
    }
  }
  if (!shots.length) return null;
  return {
    shots,
    music: music ? { mediaId: music.id, dur: t, in: musicIn } : undefined,
    linkedVol: music ? 0 : 1,
    info: map ? `${Math.round(map.bpm)} BPM · ${map.hits.length} hits` : music ? 'No clear beat · 90 BPM grid' : 'No music · 90 BPM in my head',
  };
}

/** Decide the whole edit first (pure), then perform it. */
function plan(p: Project, style: FakeStyle, target: number): Plan | null {
  const fps = p.settings.fps;
  const fr = (t: number) => toFrame(t, fps);
  const videos = p.media.filter((m) => m.kind === 'video' && m.duration >= 0.5);
  const stills = p.media.filter((m) => m.kind === 'image');
  const music = p.media.filter((m) => m.kind === 'audio').sort((a, b) => b.duration - a.duration)[0];
  if (style === 'music' && music) target = Math.min(target, Math.max(4, music.duration)); // cut to the length of the song
  const beat = 60 / 120; // 120 BPM: every editor's favourite tempo
  const used = new Map<string, [number, number][]>();
  const shots: Shot[] = [];
  let t = 0;
  let last: MediaInfo | undefined;
  for (let n = 0; t < target - 0.2 && n < 400; n++) {
    const left = target - t;
    let len =
      style === 'trailer' ? rnd(1.8, 2.6) - 1.4 * (t / target) // speeds up towards the end
      : style === 'doc' ? rnd(3, 6)
      : style === 'fight' ? rnd(1.6, 3.4)
      : beat * pick([0.5, 1, 1, 1, 2]);
    len = fr(Math.max(len, 8 / fps));
    if (left < len + 0.3) len = fr(left);
    if (!videos.length || (style === 'doc' && stills.length && Math.random() < 0.15)) {
      if (!stills.length) break;
      const d = style === 'doc' ? fr(rnd(2, 3)) : len;
      shots.push({ mediaId: pick(stills).id, in: 0, out: d, still: true });
      t += d;
      continue;
    }
    let m = pick(videos);
    if (videos.length > 1) for (let k = 0; k < 4 && m === last; k++) m = pick(videos);
    last = m;
    const l = Math.min(len, fr(m.duration));
    const spans = used.get(m.id) ?? [];
    let inn = 0;
    for (let k = 0; k < 8; k++) { // a few tries for a part that hasn't been used yet
      inn = fr(rnd(0, Math.max(0, m.duration - l)));
      if (!spans.some(([a, b]) => inn < b && inn + l > a)) break;
    }
    spans.push([inn, inn + l]);
    used.set(m.id, spans);
    const s: Shot = { mediaId: m.id, in: inn, out: fr(inn + l) };
    const room = Math.floor((m.duration - s.out) * fps);
    if (room >= 3 && Math.random() < 0.3) s.trim = Math.min(room, Math.round(rnd(3, 12))) / fps; // goes in long, gets trimmed
    if (style === 'doc' && shots.length && Math.random() < 0.35) s.xfade = Math.min(fr(rnd(10, 18) / fps), l / 3);
    // Fight Club: one or two frames of something else, spliced into the middle of a take
    if (style === 'fight' && l >= 1.2 && Math.random() < 0.55) {
      const k = Math.random() < 0.6 ? 1 : 2;
      const mid = fr(inn + l * rnd(0.35, 0.65));
      const others = videos.filter((v) => v !== m);
      const o = others.length ? pick(others) : m;
      let oi = fr(rnd(0, Math.max(0, o.duration - k / fps)));
      if (o === m && Math.abs(oi - mid) < 2) oi = fr((mid + o.duration / 2) % Math.max(0.1, o.duration - k / fps));
      shots.push({ mediaId: m.id, in: inn, out: mid });
      shots.push({ mediaId: o.id, in: oi, out: oi + k / fps, flash: k });
      shots.push({ mediaId: m.id, in: mid, out: s.out, cont: true });
      t += l + k / fps;
      continue;
    }
    shots.push(s);
    t += l - (s.xfade ?? 0);
  }
  if (!shots.length) return null;
  return {
    shots,
    music: music && style !== 'doc' ? { mediaId: music.id, dur: Math.min(music.duration, t) } : undefined,
    title: style === 'trailer' && t > 4 ? { start: fr(t - 2.5), dur: fr(2.5) } : undefined,
    linkedVol: music && style !== 'doc' ? (style === 'music' ? 0 : 0.35) : 1,
  };
}

const LOOK = ['Looking for the moment…', 'Scrubbing dailies…', 'Hunting for a reaction…', 'Checking the take…', 'Finding the beat…', 'Searching for B-roll…'];
const PUT = ['Splice-in ▸ V1', 'Overwrite ▸ V1', 'Splice-in ▸ V1 A1', 'Add to end'];

let running = false;
let stopFlag = false;
/** Stop the show; whatever was cut so far stays. */
export const stopFakeCut = () => void (stopFlag = true);

export async function fakeCut(style: FakeStyle = 'trailer', target = 30) {
  awardEvent('fake');
  if (running) return;
  const p0 = getState().project;
  if (!p0.media.some((m) => m.kind === 'video' || m.kind === 'image')) {
    toast('Nothing to fake yet. Import some footage first.');
    return;
  }
  const music = p0.media.filter((m) => m.kind === 'audio').sort((a, b) => b.duration - a.duration)[0];
  let map: BeatMap | null = null;
  if (style === 'hiphop' && music) {
    setState({ fakeCut: { line: 'Listening to the track…', p: 0 } });
    map = await analyzeBeats(music);
  }
  const pl = style === 'hiphop' ? planHipHop(p0, target, music, map) : plan(p0, style, target);
  if (!pl) {
    setState({ fakeCut: null });
    toast('The material was too short to fake anything.');
    return;
  }
  running = true;
  stopFlag = false;
  const fps = p0.settings.fps;
  const tc = (t: number) => fmtTime(t, fps);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const hud = (line: string, p: number) => setState({ fakeCut: { line, p } });
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') stopFlag = true;
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener('keydown', onKey, true);
  const n = pl.shots.length;
  const d = Math.max(380, Math.min(1100, 15000 / n)); // ms per shot: the show takes ~15 s however busy the edit
  const total = pl.shots.reduce((a, s) => a + s.out - s.in - (s.xfade ?? 0), 0);
  let name = '';
  beginTx(); // the whole show is one undo step
  try {
    hud('New timeline…', 0);
    name = newTimelineWith(`Fake Cut (${FAKE_STYLES.find((s) => s.id === style)!.name})`, () => {});
    const sc = document.querySelector('.tl-scroll') as HTMLElement | null;
    if (sc) {
      const z = Math.max(2, Math.min(800, (sc.clientWidth - 140) / Math.max(1, total)));
      zoomAnchor.skip = z !== getState().zoom;
      setState({ zoom: z });
      sc.scrollLeft = 0;
    }
    await sleep(350);
    const layMusic = () => {
      const mm = pl.music && getState().project.media.find((x) => x.id === pl.music!.mediaId);
      if (!mm) return;
      const a0 = pl.music!.in ?? 0;
      update((pp) => void pp.audio.push({ ...newAudio(mm, 0, { in: a0, out: a0 + pl.music!.dur }), fadeOut: Math.min(1.5, pl.music!.dur / 4), lane: newAudioLane(pp) }));
    };
    if (style === 'hiphop') {
      if (pl.info) {
        hud(pl.info, 0);
        await sleep(900);
      }
      if (pl.music) {
        hud('Laying the beat…', 0);
        layMusic();
        await sleep(600);
      }
    }
    for (let i = 0; i < n && !stopFlag; i++) {
      const s = pl.shots[i];
      const m = getState().project.media.find((x) => x.id === s.mediaId);
      if (!m) continue;
      const prog = i / n;
      // 1. look at the source, scrub, mark In and Out
      if (!s.still && !s.flash && !s.cont && !(s.stutter && i > 0 && pl.shots[i - 1].stutter && pl.shots[i - 1].mediaId === s.mediaId) && (d >= 520 || i % 2 === 0)) {
        hud(pick(LOOK), prog);
        openSource(m.id, Math.max(0, s.in - rnd(0.4, 1.2)));
        setState({ srcMarks: { ...getState().srcMarks, [m.id]: {} } });
        await sleep(80);
        const el = srcEl.el;
        if (el) {
          el.muted = true;
          el.play().catch(() => {});
        }
        await sleep(d * 0.32);
        if (stopFlag) break;
        if (el) {
          el.pause();
          el.currentTime = s.in;
        }
        setState({ srcMarks: { ...getState().srcMarks, [m.id]: { in: s.in } } });
        hud(`Mark In  ${tc(s.in)}`, prog);
        await sleep(d * 0.14);
        if (el) el.currentTime = s.out + (s.trim ?? 0);
        setState({ srcMarks: { ...getState().srcMarks, [m.id]: { in: s.in, out: s.out + (s.trim ?? 0) } } });
        hud(`Mark Out  ${tc(s.out + (s.trim ?? 0))}`, prog);
        await sleep(d * 0.14);
        closeSource();
      }
      if (stopFlag) break;
      // 2. put it on the timeline
      let id = '';
      update((pp) => {
        const c = placeClip(pp, m, pp.clips.length, s.still ? undefined : { in: s.in, out: s.out + (s.trim ?? 0) });
        if (s.still) c.out = s.out;
        if (s.xfade) c.xfade = s.xfade;
        for (const a of pp.audio) if (a.link === c.id) a.volume = s.flash ? 0 : pl.linkedVol;
        id = c.id;
      });
      fakeWork(1, s.still ? 1 : 3);
      setState({ selection: { kind: 'clip', id }, multi: [{ kind: 'clip', id }] });
      const at = () => {
        const p = getState().project;
        const k = p.clips.findIndex((c) => c.id === id);
        const c = p.clips[k];
        return { start: clipStarts(p)[k], end: clipStarts(p)[k] + (c ? c.out - c.in : 0) };
      };
      engine.seek(at().start);
      hud(
        s.flash ? (s.flash === 1 ? 'Splice-in 1 frame ▸ V1. Did you see that?' : 'Splice-in 2 frames ▸ V1. Nobody saw that.') : s.cont ? 'Splice-in ▸ rest of the take' : s.stutter ? 'Stutter ▸ repeat' : style === 'hiphop' ? (s.hit ? 'Cut 1 fr before the hit' : 'Cut on the beat') : s.still ? 'Still ▸ V1' : i === 0 ? PUT[0] : pick(PUT),
        prog,
      );
      await sleep(d * 0.2);
      // 3. sometimes trim the tail back, a few frames at a time
      if (s.trim && !stopFlag) {
        const frames = Math.round(s.trim * fps);
        hud(`Trimming tail  −${frames} fr`, prog);
        fakeWork(0, 1);
        const steps = Math.min(4, frames);
        for (let k = 1; k <= steps && !stopFlag; k++) {
          const out = s.out + s.trim * (1 - k / steps);
          update((pp) => {
            const c = pp.clips.find((x) => x.id === id);
            if (c) c.out = out;
          });
          engine.seek(Math.max(at().start, at().end - 1 / fps));
          await sleep(Math.min(90, d * 0.08));
        }
      }
      if (s.xfade) {
        hud(`Dissolve  ${Math.round(s.xfade * fps)} fr`, prog);
        await sleep(d * 0.12);
      }
      engine.seek(Math.max(0, at().end - 1 / fps));
    }
    if (stopFlag && style === 'hiphop') {
      // stopped early: the beat ends with the pictures
      update((pp) => {
        const end = totalDuration({ ...pp, audio: [] });
        pp.audio = pp.audio.filter((a) => a.link || a.start < end - 0.05);
        for (const a of pp.audio) if (!a.link) a.duration = Math.min(a.duration, end - a.start);
      });
    }
    // 4. the finishing touches
    if (!stopFlag) {
      update((pp) => {
        const first = pp.clips[0];
        const lastC = pp.clips[pp.clips.length - 1];
        if (first && style !== 'music' && style !== 'hiphop') first.fadeIn = Math.min(0.5, (first.out - first.in) / 2);
        if (lastC) lastC.fadeOut = Math.min(1, (lastC.out - lastC.in) / 2);
      });
      if (pl.music && style !== 'hiphop') {
        hud('Laying music…', 0.94);
        layMusic();
        fakeWork(0, 1);
        await sleep(500);
      }
      if (pl.title && !stopFlag) {
        hud('Title  “Coming soon-ish”', 0.98);
        const it: TextItem = {
          id: uid(), type: 'text', text: 'Coming soon-ish', start: Math.min(pl.title.start, Math.max(0, totalDuration(getState().project) - pl.title.dur)),
          duration: pl.title.dur, fadeIn: 0.4, fadeOut: 0.4, x: 0.5, y: 0.5, style: { ...DEFAULT_TEXT, bold: true },
        };
        update((pp) => void pp.overlays.push(it));
        fakeWork(0, 1);
        setState({ selection: { kind: 'overlay', id: it.id }, multi: [{ kind: 'overlay', id: it.id }] });
        engine.seek(it.start + 1);
        await sleep(700);
      }
      hud('Reviewing the cut…', 1);
      await sleep(400);
    }
  } finally {
    endTx();
    closeSource();
    window.removeEventListener('keydown', onKey, true);
    setState({ fakeCut: null, selection: null, multi: [] });
    running = false;
  }
  if (!getState().project.clips.length) return;
  engine.seek(0);
  if (stopFlag) toast('Stopped. What is on the timeline is yours.');
  else {
    toast(`${name} · ${pick(QUIPS.fakeCut)}`);
    engine.play(); // and now, look at it like a pro
  }
}
