/**
 * Tracker ("Deprocrastinator"): how long you really work on a project, what you did, goals, money.
 *
 * Built to cost nothing while editing: no per-frame work and no project state updates. One 1-second
 * timer reads a few numbers (playhead, focus, the time of the last input); input listeners only store a
 * timestamp. Numbers live here, not in the project store (so they never touch undo or the "unsaved" dot);
 * they go into the project file on save and into localStorage every 30 s as a crash backup.
 */
import { getState, playhead, toast } from './store';
import { srcEl } from './source';
import { catBus, pick } from './cat';
import { checkAwards, type Award, type AwardCtx } from './awards';
import { totalDuration } from './timeline';

export interface ProjectStats {
  v: 1;
  /** seconds of real work (input in the last 90 s, or watching playback) */
  active: number;
  /** seconds of material watched (timeline and source viewer, any speed) */
  played: number;
  edits: number;
  cuts: number;
  exports: number;
  saves: number;
  sessions: number;
  first?: number;
  last?: number;
  /** active seconds per day (YYYY-MM-DD) */
  days: Record<string, number>;
  rate?: number;
  cur?: string;
  budget?: number;
  /** YYYY-MM-DD */
  deadline?: string;
  /** wanted length of the cut, seconds */
  target?: number;
  /** for the work report */
  client?: string;
  /** what the cat's Fake Cut did: kept apart, added to a report only on request */
  fake?: FakeStats;
}

export interface FakeStats {
  /** seconds a Fake Cut was running */
  sec: number;
  played: number;
  cuts: number;
  edits: number;
  runs: number;
  days: Record<string, number>;
}
const emptyFake = (): FakeStats => ({ sec: 0, played: 0, cuts: 0, edits: 0, runs: 0, days: {} });
const fk = () => (stats.fake ??= emptyFake());

/** The project's numbers with the Fake Cuts counted in, as if you had done them yourself. */
export function withFake(s: ProjectStats): ProjectStats {
  const f = s.fake;
  if (!f) return s;
  const days = { ...s.days };
  for (const [k, v] of Object.entries(f.days)) days[k] = (days[k] ?? 0) + v;
  return { ...s, active: s.active + f.sec, played: s.played + f.played, cuts: s.cuts + f.cuts, edits: s.edits + f.edits, days };
}

interface DayG {
  /** active seconds (all projects) */
  a: number;
  /** short drifts away during work (< 20 min; longer ones are breaks) */
  away: number;
  sprints: number;
}
interface GlobalStats {
  days: Record<string, DayG>;
  /** daily focus goal, minutes */
  goal: number;
  /** stand-up reminder after this many minutes in the chair; 0 = off */
  stand: number;
  /** focus sprint length, minutes */
  sprint: number;
}

const IDLE_MS = 90_000; // no input for this long = not working (unless watching)
const WATCH_MS = 15 * 60_000; // watching playback counts as work up to this long without input
const BREAK_S = 20 * 60; // away longer than this = a break, not a distraction
const NUDGE_S = 4 * 60; // welcome back after this long away
const CAT_SIT_S = 30; // the Tracker cat sits down after this long without input (unless something plays)…
const CAT_SLEEP_S = 5 * 60; // …and curls up after this long
const WAKE_MS = 7000; // waking up takes a moment, as it does

export const dayKey = (t = Date.now()) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const empty = (): ProjectStats => ({ v: 1, active: 0, played: 0, edits: 0, cuts: 0, exports: 0, saves: 0, sessions: 0, days: {} });

function loadGlobal(): GlobalStats {
  try {
    const g = JSON.parse(localStorage.getItem('trk.g') || '') as GlobalStats;
    return { days: g.days ?? {}, goal: g.goal || 120, sprint: g.sprint || 25, stand: g.stand ?? 0 };
  } catch {
    return { days: {}, goal: 120, sprint: 25, stand: 0 };
  }
}

let stats: ProjectStats = empty();
let key = 'untitled';
const g: GlobalStats = loadGlobal();
let lastInput = Date.now();
let lastTick = Date.now();
let idleRun = 0; // seconds without work so far
let lastPh = 0;
let lastSrc = -1;
let sprintEnd: number | null = null;
let sprintNudged = false;
let lastSave = Date.now();
let lastAward = 0;
let wokeAt = 0; // the cat was asleep and you came back
let slept = 0; // how long it slept
let working = false;
let wasFaking = false;
let seated = 0; // seconds of work since the last real pause
let standNagAt = 0; // no reminder before this time
let standAsked = false; // a reminder went out and you have not stood up yet
const STAND_RESET_S = 120; // away this long = you got up
const pending: string[] = []; // event-based awards waiting for the next check
const listeners = new Set<() => void>();

const today = (): DayG => (g.days[dayKey()] ??= { a: 0, away: 0, sprints: 0 });
const say = (q: string, important = false) => {
  if (catBus.say) catBus.say(q, important);
  else if (important) toast(q);
};

// ---------- humour ----------
const BACK = [
  (m: number) => `Back after ${m} min. The timeline waited. Loyal thing.`,
  (m: number) => `${m} minutes away. The clips didn't move. I checked.`,
  (m: number) => `Welcome back. I kept your seat warm for ${m} minutes.`,
  (m: number) => `${m} min break? Bold. The deadline noticed.`,
];
const SPRINT_DONE = ['Sprint done. That was real editing.', 'Sprint complete. Stretch, sip, carry on.', 'Done! That focus was almost suspicious.', 'Sprint finished. The cut owes you one.'];
// Editor's Health: said kindly, but said
const STAND = [
  (t: string) => `${t} in the chair. Your back would like a word: stand up, roll your shoulders, look at something far away.`,
  (t: string) => `${t} without moving. Two minutes on your feet, please. I'll keep the timeline warm.`,
  (t: string) => `${t} seated. Get up, fetch a glass of water, rest your eyes. The cut will still be here.`,
  (t: string) => `${t} of editing. Stand, stretch, breathe. You're the only editor this project has.`,
];
const STAND_AGAIN = ['Still sitting. I do worry about you, you know.', 'Gentle reminder: you have legs. They miss you.', 'Just two minutes away from the desk. For me?'];
const STAND_THANKS = ['Welcome back. Thank you for looking after yourself.', 'Better? The cut is grateful, and so am I.', 'Stretched and watered. Splendid. Carry on.'];
const SPRINT_NUDGE = ['The sprint is still running. Just saying.', 'Sprint clock is ticking. The timeline is right there.'];

/** One line about the project so far, chosen from the numbers. */
export function trackerLine(s: ProjectStats = stats): string {
  const h = s.active / 3600;
  const lines: string[] = [];
  if (s.active < 120) return 'Fresh project. Smells like new media.';
  if (s.played > s.active * 0.75) lines.push('You watched more than you cut. Very director of you.');
  if (s.cuts >= 500) lines.push(`${s.cuts} cuts. Eisenstein would nod. Probably.`);
  else if (s.cuts >= 100) lines.push(`${s.cuts} cuts in. The material is starting to obey.`);
  else if (s.cuts > 0 && s.cuts < 10 && h > 1) lines.push('An hour in and only a few cuts. Long takes era?');
  if (s.edits > 0 && s.cuts / Math.max(1, s.edits) < 0.05 && s.edits > 200) lines.push('Lots of tweaking. The frame-perfect type, I see.');
  if (s.exports >= 5) lines.push(`${s.exports} exports. "Final_final_v3" energy.`);
  if (s.saves === 0 && h > 0.5) lines.push('Not saved yet. Living dangerously.');
  if (h >= 10) lines.push(`${Math.floor(h)} hours on this one. It's a feature film now.`);
  if (s.rate && h > 0) lines.push('The meter is running. In a good way.');
  if (!lines.length) lines.push('Steady progress. The best kind.', 'Cut, watch, repeat. The ancient ritual.', 'Quietly productive. The cat approves.');
  return lines[Math.floor(Date.now() / 60_000) % lines.length]; // changes once a minute, not every render
}

// ---------- counting ----------
function work(sec: number) {
  if (idleRun >= CAT_SLEEP_S) {
    wokeAt = Date.now();
    slept = idleRun;
  }
  if (idleRun > 0) {
    // away long enough to have stood up: the stand-up clock starts again
    if (idleRun >= STAND_RESET_S) {
      seated = 0;
      standNagAt = 0;
      if (standAsked) {
        standAsked = false;
        setTimeout(() => say(pick(STAND_THANKS)), 1500);
      }
    }
    // coming back: a short drift counts as away, a long one was a break (new session)
    if (idleRun >= BREAK_S) stats.sessions++;
    else {
      today().away += idleRun;
      if (idleRun >= NUDGE_S && !playhead.get().playing) say(pick(BACK)(Math.round(idleRun / 60)));
    }
    idleRun = 0;
  }
  if (!stats.sessions) stats.sessions = 1;
  stats.active += sec;
  stats.days[dayKey()] = (stats.days[dayKey()] ?? 0) + sec;
  stats.first ??= Date.now();
  stats.last = Date.now();
  today().a += sec;
}

function tick() {
  const now = Date.now();
  const dt = Math.min(600, (now - lastTick) / 1000); // timers are throttled in the background
  lastTick = now;
  const ph = playhead.get();
  const src = srcEl.el;
  const srcPlaying = !!src && !src.paused;

  // the cat is cutting: its time and playback go to the Fake Cut numbers, not yours
  const faking = !!getState().fakeCut;
  if (faking && !wasFaking) fk().runs++;
  wasFaking = faking;
  const watched = (d: number) => (faking ? (fk().played += d) : (stats.played += d));

  // material watched
  if (ph.playing) {
    const d = Math.abs(ph.time - lastPh);
    if (d < 30) watched(d);
  }
  lastPh = ph.time;
  if (srcPlaying && lastSrc >= 0) {
    const d = Math.abs(src!.currentTime - lastSrc);
    if (d < 30) watched(d);
  }
  lastSrc = src ? src.currentTime : -1;

  const since = now - lastInput;
  const watching = (ph.playing || srcPlaying) && since < WATCH_MS;
  working = !faking && ((document.hasFocus() && since < IDLE_MS) || watching);
  if (faking) {
    const f = fk();
    const sec = Math.min(dt, 5);
    f.sec += sec;
    f.days[dayKey()] = (f.days[dayKey()] ?? 0) + sec;
    lastInput = now; // watching the cat work is not being away
  } else if (working) work(Math.min(dt, 5));
  else idleRun += dt;

  // stand-up reminder: an hour (or whatever you chose) of work without a real pause
  if (working || faking) seated += Math.min(dt, 5);
  if (g.stand > 0 && seated >= g.stand * 60 && now >= standNagAt && !faking) {
    const m = Math.round(seated / 60);
    const t = m < 60 ? `${m} minutes` : m % 60 < 5 ? `${Math.floor(m / 60) === 1 ? 'An hour' : `${Math.floor(m / 60)} hours`}` : `${Math.floor(m / 60)} h ${m % 60} min`;
    say(standAsked ? pick(STAND_AGAIN) : pick(STAND)(t[0].toUpperCase() + t.slice(1)), true);
    standAsked = true;
    standNagAt = now + 10 * 60_000; // ignored? once more in 10 minutes
  }

  // focus sprint
  if (sprintEnd) {
    if (now >= sprintEnd) {
      sprintEnd = null;
      today().sprints++;
      say(pick(SPRINT_DONE), true);
    } else if (!sprintNudged && idleRun >= 150) {
      sprintNudged = true;
      say(pick(SPRINT_NUDGE));
    }
  }

  if (now - lastAward > 10_000 || pending.length) awards();
  if (now - lastSave > 30_000) persist();
  if (listeners.size) listeners.forEach((l) => l());
}

function persist() {
  lastSave = Date.now();
  try {
    localStorage.setItem(`trk.p.${key}`, JSON.stringify(stats));
    // keep 400 days of history
    const ks = Object.keys(g.days).sort();
    for (const k of ks.slice(0, Math.max(0, ks.length - 400))) delete g.days[k];
    localStorage.setItem('trk.g', JSON.stringify(g));
  } catch {
    /* storage full: numbers stay in memory and in the project file */
  }
}

// ---------- awards ----------
export function awardCtx(): AwardCtx {
  const p = getState().project;
  const d = todayG();
  return { s: stats, dayA: d.a, daySprints: d.sprints, goal: g.goal, streak: streak(), len: totalDuration(p), gaps: p.clips.some((c) => (c.gap ?? 0) > 0), now: new Date(), working };
}
const AWARD_SAY = (a: Award) => `Award: ${a.name}. ${a.quip}`;
function awards() {
  lastAward = Date.now();
  if (getState().fakeCut && !pending.includes('fake')) return; // the cat's cutting doesn't count
  const name = key === 'untitled' ? undefined : key.split(/[\\/]/).pop()?.replace(/\.mep$/i, '');
  const fresh = checkAwards(awardCtx(), name, pending.splice(0));
  if (!fresh.length) return;
  if (fresh.length > 2) toast(`${fresh.length} awards at once. Modesty forbids a fuss — see the Motivator.`);
  else fresh.forEach((a, i) => setTimeout(() => say(AWARD_SAY(a), true), i * 6000));
  listeners.forEach((l) => l());
}
/** Something happened that an award is waiting for. */
export const awardEvent = (id: string) => void pending.push(id);

// ---------- events from the app ----------
/** The Fake Cut is one undo step, so it reports its own moves: each shot = mark In, mark Out, splice. */
export function fakeWork(cuts: number, edits: number) {
  fk().cuts += cuts;
  fk().edits += edits;
}
export const trackCut = () => (getState().fakeCut ? fk().cuts++ : stats.cuts++);
export const trackEdit = () => (getState().fakeCut ? fk().edits++ : stats.edits++);
export function trackExport() {
  stats.exports++;
  if (stats.deadline === dayKey()) awardEvent('deadline');
}
export const trackSave = () => stats.saves++;
export const untrackSave = () => stats.saves--;

let started = false;
/** Start counting (once, at app start). */
export function startTracker() {
  if (started) return;
  started = true;
  const mark = () => (lastInput = Date.now());
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'pointermove'] as const) window.addEventListener(ev, mark, { capture: true, passive: true });
  window.addEventListener('beforeunload', persist);
  window.setInterval(tick, 1000);
}

// ---------- project switching ----------
const pick2 = (a: ProjectStats | undefined, b: ProjectStats | undefined) => ((a?.active ?? -1) >= (b?.active ?? -1) ? a : b);
function readBackup(k: string): ProjectStats | undefined {
  try {
    return JSON.parse(localStorage.getItem(`trk.p.${k}`) || '') as ProjectStats;
  } catch {
    return undefined;
  }
}

/** Opened a project: its numbers come from the file, or the local backup if that is further along. */
export function loadStats(fromFile: ProjectStats | undefined, path?: string) {
  persist();
  key = path ?? 'untitled';
  const best = pick2(fromFile, readBackup(key));
  if (best?.last && Date.now() - best.last > 30 * 86_400_000) awardEvent('comeback');
  stats = best ? { ...empty(), ...best, days: { ...(best.days ?? {}) } } : empty();
  stats.sessions++;
  idleRun = 0;
  listeners.forEach((l) => l());
}

/** New, empty project. */
export function resetStats() {
  persist();
  key = 'untitled';
  localStorage.removeItem('trk.p.untitled');
  stats = empty();
  listeners.forEach((l) => l());
}

/** Saved (maybe under a new name): the numbers go into the file and follow the new path. */
export function statsForSave(path?: string): ProjectStats {
  if (path && path !== key) {
    if (key === 'untitled') localStorage.removeItem('trk.p.untitled');
    key = path;
  }
  persist();
  return stats;
}

// ---------- the Tracker cat ----------
export type CatMood = 'walk' | 'sit' | 'sleep' | 'drowsy' | 'stretch';
/** What the Tracker cat is doing: walks while you work, sits when you pause, sleeps when you're gone, wakes slowly. */
export function catMood(): { mood: CatMood; since: number; slept: number } {
  const now = Date.now();
  const w = now - wokeAt;
  if (w < WAKE_MS) return { mood: w < WAKE_MS * 0.5 ? 'drowsy' : 'stretch', since: wokeAt, slept };
  if (idleRun >= CAT_SLEEP_S) return { mood: 'sleep', since: now - idleRun * 1000, slept: idleRun };
  const watching = playhead.get().playing || (!!srcEl.el && !srcEl.el.paused);
  if (!watching && now - lastInput >= CAT_SIT_S * 1000) return { mood: 'sit', since: lastInput, slept: 0 };
  return { mood: 'walk', since: 0, slept: 0 };
}

// ---------- panel API ----------
export const getStats = () => stats;
export const getGlobal = () => g;
export function subscribeTracker(l: () => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}
export function setStats(patch: Partial<ProjectStats>) {
  stats = { ...stats, ...patch };
  persist();
  listeners.forEach((l) => l());
}
export function setGlobal(patch: Partial<Pick<GlobalStats, 'goal' | 'sprint' | 'stand'>>) {
  Object.assign(g, patch);
  persist();
  listeners.forEach((l) => l());
}
export function todayG(): DayG {
  return g.days[dayKey()] ?? { a: 0, away: 0, sprints: 0 };
}
/** Days in a row with at least 10 minutes of work (today counts once it has them). */
export function streak(): number {
  let n = 0;
  const d = new Date();
  if ((g.days[dayKey(d.getTime())]?.a ?? 0) < 600) d.setDate(d.getDate() - 1);
  while ((g.days[dayKey(d.getTime())]?.a ?? 0) >= 600) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}
/** minutes in the chair since the last real pause (for the panel) */
export const seatedMin = () => Math.floor(seated / 60);
/** testing: pretend you were away this long */
export const _away = (sec: number) => void (idleRun = sec);
export const sprintLeft = () => (sprintEnd ? Math.max(0, (sprintEnd - Date.now()) / 1000) : null);
export function startSprint() {
  sprintEnd = Date.now() + g.sprint * 60_000;
  sprintNudged = false;
  listeners.forEach((l) => l());
}
export function stopSprint() {
  sprintEnd = null;
  listeners.forEach((l) => l());
}
