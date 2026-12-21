/**
 * Awards: small, dry recognition for the work (and the habits) of editing.
 * Career-wide (kept in localStorage), checked every few seconds by the tracker — a handful of
 * comparisons, nothing more. Some are secret until earned.
 */
import type { ProjectStats } from './tracker';

export interface AwardCtx {
  s: ProjectStats;
  /** today's work, all projects (s) and sprints */
  dayA: number;
  daySprints: number;
  goal: number; // minutes
  streak: number;
  /** length of the open timeline (s) */
  len: number;
  /** a black gap on Video 1 */
  gaps: boolean;
  now: Date;
  /** working right now (input or watching) */
  working: boolean;
}

export interface Award {
  id: string;
  name: string;
  /** what earns it */
  how: string;
  /** said when it is earned (and shown after) */
  quip: string;
  /** one text glyph for the badge */
  g: string;
  group: 'Cutting' | 'Time' | 'Habits' | 'Timeline' | 'Delivery' | 'Secret';
  secret?: boolean;
  check?: (c: AwardCtx) => boolean;
  /** progress towards it: [now, needed] */
  prog?: (c: AwardCtx) => [number, number];
}

const T = '︎'; // text, not emoji, presentation
const hrs = (c: AwardCtx) => c.s.active / 3600;

export const AWARDS: Award[] = [
  // ----- cutting -----
  { id: 'cut1', group: 'Cutting', g: `✂${T}`, name: 'First Blood, Politely', how: 'Make your first cut', quip: 'Terribly sorry, clip. It had to be done.', check: (c) => c.s.cuts >= 1 },
  { id: 'cut100', group: 'Cutting', g: 'C', name: 'A Hundred Little Goodbyes', how: '100 cuts on one project', quip: 'Each one handled with quiet dignity.', check: (c) => c.s.cuts >= 100, prog: (c) => [c.s.cuts, 100] },
  { id: 'cut500', group: 'Cutting', g: 'D', name: 'Mild Carnage', how: '500 cuts on one project', quip: "Nothing a cup of tea won't sort out.", check: (c) => c.s.cuts >= 500, prog: (c) => [c.s.cuts, 500] },
  { id: 'cut1000', group: 'Cutting', g: 'M', name: 'Death by a Thousand Cuts', how: '1,000 cuts on one project', quip: 'Reports of the footage’s death were not exaggerated.', check: (c) => c.s.cuts >= 1000, prog: (c) => [c.s.cuts, 1000] },
  { id: 'fiddle', group: 'Cutting', g: '≈', name: 'Fiddler on the Timeline', how: '1,000 tweaks on one project', quip: "Perfectly adequate. Not perfect yet, mind.", check: (c) => c.s.edits >= 1000, prog: (c) => [c.s.edits, 1000] },

  // ----- time -----
  { id: 'h1', group: 'Time', g: `☕${T}`, name: 'Kettle On', how: 'One hour on a project', quip: "Right then. Let's get stuck in.", check: (c) => hrs(c) >= 1, prog: (c) => [hrs(c), 1] },
  { id: 'h10', group: 'Time', g: `⌛${T}`, name: 'Proper Graft', how: '10 hours on one project', quip: 'Honest work. Your chair has opinions.', check: (c) => hrs(c) >= 10, prog: (c) => [hrs(c), 10] },
  { id: 'h40', group: 'Time', g: '∞', name: 'In It for the Long Haul', how: '40 hours on one project', quip: "At this point it's less a project, more a relationship.", check: (c) => hrs(c) >= 40, prog: (c) => [hrs(c), 40] },
  { id: 'watch1', group: 'Time', g: '▶', name: 'Armchair Critic', how: 'Watch an hour of material', quip: 'Research. Obviously.', check: (c) => c.s.played >= 3600, prog: (c) => [c.s.played / 3600, 1] },
  { id: 'watch2x', group: 'Time', g: '◉', name: 'Mostly Watching, Darling', how: 'Watch twice as long as you work (after 30 min)', quip: 'Director’s privilege, we expect.', check: (c) => c.s.active > 1800 && c.s.played > c.s.active * 2 },

  // ----- habits -----
  { id: 'goal', group: 'Habits', g: '✓', name: 'Jolly Good Show', how: 'Reach your daily focus goal', quip: 'Steady on. Don’t let it go to your head.', check: (c) => c.dayA >= c.goal * 60, prog: (c) => [c.dayA / 60, c.goal] },
  { id: 'sprint1', group: 'Habits', g: '➶', name: 'Brisk Constitutional', how: 'Finish a focus sprint', quip: 'Bracing. Character-building, even.', check: (c) => c.daySprints >= 1 },
  { id: 'sprint4', group: 'Habits', g: '⁘', name: 'Four Before Tea', how: 'Four sprints in one day', quip: 'Do have a biscuit. You’ve earned two.', check: (c) => c.daySprints >= 4, prog: (c) => [c.daySprints, 4] },
  { id: 'streak5', group: 'Habits', g: '5', name: 'Creature of Habit', how: '5 working days in a row', quip: 'Same time, same chair, same muttering.', check: (c) => c.streak >= 5, prog: (c) => [c.streak, 5] },
  { id: 'streak20', group: 'Habits', g: '20', name: 'Stiff Upper Lip', how: '20 working days in a row', quip: 'Not one complaint. Out loud, anyway.', check: (c) => c.streak >= 20, prog: (c) => [c.streak, 20] },

  // ----- timeline -----
  { id: 'len30', group: 'Timeline', g: '·', name: 'Short and Sweet', how: 'A timeline of 30 seconds', quip: 'Like a good apology.', check: (c) => c.len >= 30, prog: (c) => [c.len, 30] },
  { id: 'len5m', group: 'Timeline', g: '5′', name: 'Five Minutes of Fame', how: 'A timeline of 5 minutes', quip: 'Warhol rounded up. You didn’t.', check: (c) => c.len >= 300, prog: (c) => [c.len / 60, 5] },
  { id: 'len30m', group: 'Timeline', g: '30′', name: 'Feature Creep', how: 'A timeline of 30 minutes', quip: 'It was going to be a short. Wasn’t it.', check: (c) => c.len >= 1800, prog: (c) => [c.len / 60, 30] },
  { id: 'len90m', group: 'Timeline', g: '90′', name: 'Intermission Required', how: 'A timeline of 90 minutes', quip: 'Ice creams will be served in the foyer.', check: (c) => c.len >= 5400, prog: (c) => [c.len / 60, 90] },
  { id: 'banged', group: 'Timeline', g: '◎', name: 'Bang On', how: 'Hit your target length within a second', quip: 'Precise to the frame. Well, nearly. Shh.', check: (c) => !!c.s.target && c.len > 0 && Math.abs(c.len - c.s.target) <= 1 },
  { id: 'gap', group: 'Timeline', g: '▭', name: 'Mind the Gap', how: 'Leave some black on Video 1', quip: 'Please stand clear of the closing edits.', check: (c) => c.gaps },

  // ----- delivery -----
  { id: 'exp1', group: 'Delivery', g: '↗', name: 'Out the Door', how: 'Your first export', quip: 'Off it goes. Do write.', check: (c) => c.s.exports >= 1 },
  { id: 'exp10', group: 'Delivery', g: 'v10', name: 'Final_FINAL_v10', how: '10 exports of one project', quip: 'We shan’t ask.', check: (c) => c.s.exports >= 10, prog: (c) => [c.s.exports, 10] },
  { id: 'save50', group: 'Delivery', g: '⌘S', name: 'Belt and Braces', how: 'Save one project 50 times', quip: 'Cautious. Sensible. Slightly twitchy.', check: (c) => c.s.saves >= 50, prog: (c) => [c.s.saves, 50] },
  { id: 'budget', group: 'Delivery', g: '£', name: 'Under Budget, Somehow', how: 'Export with the hours still inside the budget', quip: 'The accountant wept. With joy, for once.', check: (c) => !!c.s.rate && !!c.s.budget && c.s.exports >= 1 && hrs(c) >= 1 && hrs(c) * c.s.rate <= c.s.budget },
  { id: 'passion', group: 'Delivery', g: '♥', name: 'Labour of Love', how: 'Go half again over budget', quip: 'Money isn’t everything. Allegedly.', check: (c) => !!c.s.rate && !!c.s.budget && hrs(c) * c.s.rate > c.s.budget * 1.5 },

  // ----- secret (shown once earned) -----
  { id: 'owl', group: 'Secret', secret: true, g: '☾', name: 'Burning the Midnight Oil', how: 'Work between 2 and 4 am', quip: 'Even the cat has gone to bed.', check: (c) => c.working && c.now.getHours() >= 2 && c.now.getHours() < 4 },
  { id: 'lark', group: 'Secret', secret: true, g: '☀', name: 'Early Bird', how: 'Work before half six in the morning', quip: 'The worm remains unimpressed.', check: (c) => c.working && c.now.getHours() >= 4 && c.now.getHours() * 60 + c.now.getMinutes() < 390 },
  { id: 'weekend', group: 'Secret', secret: true, g: '⚑', name: 'Weekend Warrior', how: 'Two hours of work on a weekend day', quip: 'Your family sends their regards.', check: (c) => (c.now.getDay() === 0 || c.now.getDay() === 6) && c.dayA >= 7200 },
  { id: 'deadline', group: 'Secret', secret: true, g: '!', name: 'Cutting It Fine', how: 'Export on the day of the deadline', quip: 'Literally. We see what you did there.' },
  { id: 'comeback', group: 'Secret', secret: true, g: '↺', name: 'Welcome Back, Old Chap', how: 'Return to a project after a month away', quip: 'The footage hasn’t aged a day. Unlike some of us.' },
  { id: 'fake', group: 'Secret', secret: true, g: '?', name: 'Smoke and Mirrors', how: 'Let the cat fake a cut', quip: 'We shall say nothing. To anyone.' },
];

// ---------- earned ----------
type Earned = Record<string, { at: number; p?: string }>;
let earned: Earned = (() => {
  try {
    return JSON.parse(localStorage.getItem('trk.aw') || '{}') as Earned;
  } catch {
    return {};
  }
})();
export const getEarned = () => earned;

/** Returns the awards newly earned (and stores them). */
export function checkAwards(c: AwardCtx, project?: string, events: string[] = []): Award[] {
  const fresh: Award[] = [];
  for (const a of AWARDS) {
    if (earned[a.id]) continue;
    if (events.includes(a.id) || (a.check && a.check(c))) {
      earned = { ...earned, [a.id]: { at: Date.now(), p: project } };
      fresh.push(a);
    }
  }
  if (fresh.length) {
    try {
      localStorage.setItem('trk.aw', JSON.stringify(earned));
    } catch {
      /* ignore */
    }
  }
  return fresh;
}

/** The locked award you are closest to (by progress), for a gentle nudge. */
export function nextAward(c: AwardCtx): { a: Award; cur: number; need: number } | null {
  let best: { a: Award; cur: number; need: number } | null = null;
  for (const a of AWARDS) {
    if (earned[a.id] || a.secret || !a.prog) continue;
    const [cur, need] = a.prog(c);
    if (cur <= 0 || cur >= need) continue;
    if (!best || cur / need > best.cur / best.need) best = { a, cur, need };
  }
  return best;
}
