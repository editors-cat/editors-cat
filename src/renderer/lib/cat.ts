/**
 * The Editor's Cat: a small ginger pixel cat (drawn here, no downloaded art).
 * Each pose is turned into a tiny PNG once and cached; everything that moves is
 * a CSS transform/opacity animation, so a visit costs no JS per frame.
 */

const PAL: Record<string, string> = {
  k: '#2a1a12', // outline
  o: '#e8893a', // fur
  d: '#b8602a', // stripes
  w: '#f6efe6', // white
  p: '#f2a3a8', // ears, nose
  e: '#1e1610', // eyes
  // props for the start screen's sketches
  s: '#d3d8df', // steel
  g: '#7c8591', // grey
  r: '#d6453d', // red
  y: '#f2c94c', // yellow
  b: '#4a8fe0', // blue
  n: '#24304a', // navy
  c: '#7a4a2a', // coffee
  l: '#9aa3ae', // light grey
  h: '#ff5d7a', // heart
  W: '#ffffff', // blade edge
  S: '#8d96a3', // steel, shaded
  R: '#9e2a24', // red, shaded
  H: '#f0705f', // red, lit
};

const HEAD = [
  '..k..........k..',
  '.kok........kok.',
  '.kpok......kopk.',
  '.kppokkkkkkoppk.',
  'kooooodoodoooook',
  'kooooooooooooook',
  'kooeeooooooeeook',
  'kooeeooooooeeook',
  'kdoooowppwoooodk',
  'kooooowwwwoooook',
];

const WALK_TOP = [
  '................k....k..',
  '...............kpk..kpk.',
  '..............kooooooook',
  '.k............kooeooeook',
  'kok...........kooeooeook',
  '.kok.kkkkkkkkkoowwppwwok',
  '..kkoodooodoooooowwwwk..',
  '...kooooooooooooooook...',
  '...koooooooooooooooook..',
  '...koooooooooooooooook..',
];

const SPRITES = {
  /** head and paws over an edge */
  peek: [...HEAD, 'kwwwk' + 'oooooo' + 'kwwwk', 'kwkwk' + 'oooooo' + 'kwkwk'],
  sit: [
    ...HEAD.map((r) => r + '....'),
    '..kooowwwwoook......',
    '.kooooowwoooook.....',
    '.kdoooooooooodk.....',
    'kdoooooooooooodk....',
    'koooooooooooooook...',
    'kooooooooooooook..k.',
    'kdoooooooooooodk.kok',
    'kooooooooooooook.kok',
    'koowwwkoookwwwoooook',
    '.kkkkkkkkkkkkkkkkkk.',
  ],
  // walk cycle: contact, passing, contact, passing (feet move back 3 px per half step: the ground must match)
  walk1: [...WALK_TOP, '....kok.kok...kok.kok...', '....kok.kok...kok.kok...', '.....kwkwk...kwk...kwk..', '......kkk....kk.....kk..'],
  walk2: [...WALK_TOP, '....kok.kok...kok.kok...', '....kok.kok...kok.kok...', '....kwk..kwk...kwkkwk...', '.....kk............kk...'],
  walk3: [...WALK_TOP, '....kok.kok...kok.kok...', '....kok.kok...kok.kok...', '...kwk...kwk...kwkwk....', '...kk.....kk....kkk.....'],
  walk4: [...WALK_TOP, '....kok.kok...kok.kok...', '....kok.kok...kok.kok...', '.....kwkkwk...kwk..kwk..', '.........kk....kk.......'],
  // walk → stop → sit (side-on, head to camera): the start screen's arrival. Front paws stay planted, the rear sinks.
  stand: [
    '................k....k..',
    '...............kpk..kpk.',
    '..............kooooooook',
    '.k............kooeooeook',
    'kok...........kooeooeook',
    '.kok.kkkkkkkkkoowwppwwok',
    '..kkoodooodoooooowwwwk..',
    '...kooooooooooooooook...',
    '...koooooooooooooooook..',
    '...koooooooooooooooook..',
    '....kok.kok...kok.kok...',
    '....kok.kok...kok.kok...',
    '....kwk.kwk...kwk.kwk...',
    '....kkk.kkk...kkk.kkk...',
  ],
  sit1: [
    '................k....k..',
    '...............kpk..kpk.',
    '..............kooooooook',
    '..............kooeooeook',
    '..............kooeooeook',
    '.k......kkkkkkoowwppwwok',
    'kokk.kkkooooooooowwwok..',
    '.kookoodoodooooooowwk...',
    '..kkkooooooooooooooook..',
    '....kooooooooooooooook..',
    '....kokkkoooookokkkok...',
    '....kok.kokkkkkok.kok...',
    '....kwk.kwk...kwk.kwk...',
    '.....k...k.....k...k....',
  ],
  sit2: [
    '................k....k..',
    '...............kpk..kpk.',
    '..............kooooooook',
    '..............kooeooeook',
    '............kkkooeooeook',
    '..........kkoooowwppwwok',
    '.......kkkooooooowwwok..',
    '......kooooooooooowwok..',
    '.....koododooooooooook..',
    '......kooooooooooooook..',
    '...kk.kooooooooookook...',
    '.kkookkkooooooookkook...',
    'kookoookoookkkwwkkwwk...',
    '.kk.kkk.kkk...kk..kk....',
  ],
  sit3: [
    '................k....k..',
    '...............kpk..kpk.',
    '..............kooooooook',
    '..............kooeooeook',
    '............kkkooeooeook',
    '..........kkoooowwppwwok',
    '.........kooooooowwwok..',
    '........kooooooooowwok..',
    '.......koddooooooooook..',
    '......kooooooooooooook..',
    '.k....kooooooooookook...',
    'kokkkkkoooooooookkook...',
    '.kooooooooooowwwkkwwk...',
    '..kkkkkkkkkkkkkk..kk....',
  ],
  sitside: [
    '................k....k..',
    '...............kpk..kpk.',
    '..............kooooooook',
    '..............kooeooeook',
    '............kkkooeooeook',
    '..........kkoooowwppwwok',
    '.........koooodoowwwok..',
    '........koodoooooowwok..',
    '.......kooooooooooowok..',
    '......kooodooooooooook..',
    '.k....kooodooooookook...',
    'kokkkkkoooooooookkook...',
    '.kooooooooooowwwkkwwk...',
    '..kkkkkkkkkkkkkk..kk....',
  ],
  sitflick: [
    '................k....k..',
    '...............kpk..kpk.',
    '..............kooooooook',
    '..............kooeooeook',
    '............kkkooeooeook',
    '..........kkoooowwppwwok',
    '.........koooodoowwwok..',
    '........koodoooooowwok..',
    '.......kooooooooooowok..',
    '.k....kooodooooooooook..',
    'kok...kooodooooookook...',
    'kokkkkkoooooooookkook...',
    '.kooooooooooowwwkkwwk...',
    '..kkkkkkkkkkkkkk..kk....',
  ],
  /** curled up, eyes shut (Tracker, when you have been away a while) */
  sleep: [
    '..............k.....k...',
    '.............kpk...kpk..',
    '.............koookkooook',
    '.....kkkkkkkkooooooooook',
    '...kkoodoooodkokkoookkok',
    '..koooooooooookoooowpwok',
    '.kdoooooooooooooooowwwok',
    '.koooooooooooooooooooook',
    'kooodddddddddddddooooook',
    'kodddkkkkkkkkkkkdddowwwk',
    '.kkkk...........kkkkkkk.',
  ],
} as const;

export type CatPose = keyof typeof SPRITES;

/** A pose as a crisp inline SVG (no canvas needed: the build bakes these into the splash screen). */
export function catSvg(pose: CatPose, cls = '') {
  const rows = SPRITES[pose];
  const w = Math.max(...rows.map((r) => r.length));
  let rects = '';
  rows.forEach((r, y) => {
    for (let x = 0; x < r.length; ) {
      const ch = r[x];
      let n = 1;
      while (r[x + n] === ch) n++;
      if (PAL[ch]) rects += `<rect x="${x}" y="${y}" width="${n}" height="1" fill="${PAL[ch]}"/>`;
      x += n;
    }
  });
  return `<svg class="${cls}" viewBox="0 0 ${w} ${rows.length}" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
}

/** Closed eyes: the upper eye row becomes fur, the lower one a dark line. */
function blinked(rows: readonly string[]) {
  const eyeRows = rows.map((r, i) => (r.includes('e') ? i : -1)).filter((i) => i >= 0);
  return rows.map((r, i) => (i === eyeRows[0] ? r.replace(/e/g, 'o') : i === eyeRows[1] ? r.replace(/e/g, 'k') : r));
}

const cache = new Map<string, { url: string; w: number; h: number }>();

/** Data URL of a pose at 1 px per pixel (scale it up with CSS, image-rendering: pixelated). */
export function catSprite(pose: CatPose, blink = false) {
  return pixelSprite(pose + (blink ? '-b' : ''), blink ? blinked(SPRITES[pose]) : SPRITES[pose]);
}

/** Any pixel art in the cat's palette, cached by key. */
export function pixelSprite(key: string, art: readonly string[]) {
  let s = cache.get(key);
  if (!s) {
    const rows = art;
    const w = Math.max(...rows.map((r) => r.length));
    const h = rows.length;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = c.getContext('2d')!;
    rows.forEach((r, y) => [...r].forEach((ch, i) => {
      const col = PAL[ch];
      if (!col) return;
      x.fillStyle = col;
      x.fillRect(i, y, 1, 1);
    }));
    s = { url: c.toDataURL('image/png'), w, h };
    cache.set(key, s);
  }
  return s;
}

export const pick = <T,>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)];

export const QUIPS = {
  idle: [
    'Nice cut.', 'Watching. Not judging.', 'That pacing works.', 'One more take?', 'Is this final_v2_FINAL?', "I'd keep that frame.",
    'Cats prefer jump cuts.', 'Looking good from here.', "Don't mind me.",
    // the editor deserves support
    'The director will take credit. I saw it was you.',
    'That cut was invisible. Highest compliment.',
    "You're the reason the story makes sense.",
    'You found the moment. Nobody else did.',
    'Kill your darlings. Gently.',
    'Trust the cut. Then trust it again tomorrow.',
    'If in doubt, cut it out.',
    'Fix it in post? You ARE post.',
    'Your timeline looks calm. Suspiciously calm.',
    'Two frames shorter. Trust me.',
    'Hold that shot one breath longer.',
    'Even the B-roll looks proud.',
    'Great editors cut. Legends trim.',
    'This deserves a coffee. For you, not me.',
    'You just saved that scene.',
    "Nobody will notice that jump cut. I'll keep it secret.",
    'Rhythm: excellent. Posture: check it.',
    'Blink. Hydrate. Then cut.',
    'The audience will feel it. They will not know why.',
    "That's not a mistake, that's a style.",
    'Continuity is a suggestion anyway.',
    "Somewhere, a producer is about to say 'just one small change'.",
    "'Can you make it pop?' You can. You always do.",
    'Less is more. More is a director’s cut.',
    'You have the patience of a cat watching a mouse hole.',
    'Every frame you saved is a frame someone will never miss.',
    'Picture lock is a myth. You are not.',
    'I sat on the keyboard once. It was a better cut.',
    'Somebody give this editor a credit before the logos.',
    'Cutting on action. Like a pro.',
    "The rough cut is rough. That's the point.",
    'Version 47 is the one. I can feel it.',
    "Tea break? I'll guard the timeline.",
    'Your J-cuts are smooth as fur.',
    "Don't look back. Someone just fell asleep behind you.",
    "Don't turn around. The director is asleep on the couch.",
    'Keep cutting. The client behind you is snoring politely.',
    "Shh. The producer fell asleep. Now's your chance to cut it properly.",
  ],
  save: ['Saved lately? ⌘S', 'A quick ⌘S never hurt anyone.', 'Unsaved edits make me nervous.', '⌘S is the editor’s seatbelt.', 'Save now, thank yourself later.'],
  shoo: ['Back to work.', 'Okay, okay.', 'I was never here.', 'Fine. Cut without me.', 'Rude. Accurate, but rude.', 'Going. Saving a spot on your desk.', 'Noted. Ignored. Leaving.'],
  exportFirst: 'I hope it will not crash.',
  export: [
    'Rendering every frame. Yes, all of them.', "Please don't trip over the power cable.", 'Encoding. Very serious cat business.', 'Your client is going to love this.', 'Counting pixels…', 'Keeping my paws off the keyboard.',
    "Perfect time to stretch. I'm already doing it.",
    "This is when the client calls. Don't answer.",
    'Compressing your genius into bits.',
    'Every frame is getting a little pep talk.',
    'If the fan gets loud, that means it’s working hard. Like you.',
    'Rendering. The only time an editor may rest.',
  ],
  exportLate: 'Almost there. Probably.',
  loudness: 'Listening very carefully…',
  done: ["It didn't crash. Told you.", 'Purr-fect.', 'Fresh out of the render oven.', "Done. I didn't even blink.", 'Ship it before anyone has notes.', 'Another masterpiece. Name it final_final.', 'You earned a long stretch.'],
  error: "Well… that wasn't in the script.",
  fakeCut: [
    'Looking very busy now.', 'Producer walks by. You look productive.', 'Bold choices were made. Not by you.', 'It has a rhythm. Probably.', 'Your real cut is safe. This one is art.',
    'Call it "experimental". Festivals love that.',
    'The algorithm has spoken. Loudly.',
    'Show it to the director. Watch the face.',
  ],
  fakeCutWork: ['Watching all the dailies…', 'Finding the emotional arc…', 'Matching action. Roughly.', 'Adding a meaningful pause…', 'Cutting on the blink…', 'Making it look intentional…', 'Consulting the cat…', 'Ignoring continuity…', 'Raising the stakes…', 'Looking for the money shot…'],
  unsaved: ['Cats have nine lives. Unsaved edits have one.', 'Unsaved changes make me nervous.', "I'd save. Just saying."],
};

/** Random visits at the window edges; can be turned off in the Project panel. */
/** Lets other parts of the app (the tracker) ask the cat to say something; null while visits are off. */
export const catBus: { say: ((q: string, important?: boolean) => void) | null } = { say: null };

export const catVisitsOn = () => localStorage.getItem('catVisits') !== 'off';
export const setCatVisits = (on: boolean) => localStorage.setItem('catVisits', on ? 'on' : 'off');

// ---------- focus: the cat notices how long you have been cutting ----------
const BREAK = 8 * 60_000; // longer than this without touching anything = a break
let workStart = 0;
let lastAct = 0;
/** Call on any input; cheap (two numbers). */
export function noteActivity(now = Date.now()) {
  if (!lastAct || now - lastAct > BREAK) workStart = now;
  lastAct = now;
}
/** Minutes of focused work so far (0 after a break). */
export function focusMinutes(now = Date.now()) {
  return lastAct && now - lastAct < BREAK ? Math.floor((now - workStart) / 60_000) : 0;
}
/** Visits at these marks to say something about it. */
export const FOCUS_MARKS = [30, 60, 90, 120, 180, 240, 300];

const dur = (m: number) => (m < 60 ? `${m} minutes` : m % 60 < 5 ? `${Math.floor(m / 60)} hour${m >= 120 ? 's' : ''}` : `${Math.floor(m / 60)} h ${m % 60} min`);
/** Praise that grows with the session: focus, then endurance, then gentle care. */
export function focusQuip(m: number): string {
  const t = dur(m);
  const list =
    m < 60 ? [
      `${t} of pure focus. Respect.`,
      `${t} in the zone. Don't let anyone break it.`,
      `${t} straight. The timeline fears you.`,
      `${t}. You're in the flow. I'll be quiet.`,
      `${t} of cutting. The story is taking shape.`,
    ]
    : m < 120 ? [
      `${t} of focus. That's how good cuts happen.`,
      `${t} in. Real editors don't watch the clock. I do it for you.`,
      `${t}. Stretch your shoulders, then carry on, legend.`,
      `${t} deep. The director would be proud. Eventually.`,
      `${t} of craft. Nobody sees it. I do.`,
    ]
    : m < 240 ? [
      `${t}. Water. Then the next scene.`,
      `${t} of focus. Your eyes deserve twenty seconds out of the window.`,
      `${t}. This is the stamina of a feature editor.`,
      `${t} without a break. I'm impressed and slightly worried.`,
      `${t}. Don't look back: everyone behind you fell asleep. You didn't.`,
    ]
    : [
      `${t}. Heroic. Now please eat something.`,
      `${t}. The cut will still be here after a walk. So will I.`,
      `${t}. Even cats sleep sixteen hours a day. Just saying.`,
    ];
  return pick(list);
}
/** Late-night company. */
export function nightQuip(): string | undefined {
  const h = new Date().getHours();
  if (h >= 23 || h < 5)
    return pick(['Late-night cuts are the honest ones.', 'Editing after midnight. A true professional.', 'The best ideas come at 2 AM. So do the worst. Save both.', 'Night shift. I brought moral support.']);
  if (h < 8) return pick(['Early start. The footage is still asleep.', 'Cutting before breakfast? Bold.']);
  return undefined;
}

/** After a long playback stops: kind, a little ironic. */
export function afterPlayQuip(sec: number): string {
  const t = sec < 90 ? `${Math.round(sec)} seconds` : `${Math.round(sec / 60)} minutes`;
  return pick([
    `${t} without touching anything. That's called a screening.`,
    'Watched it all the way through. Still good? Still good.',
    'Full playback, no notes. Suspicious. But nice.',
    "You watched it like an audience. That's a rare skill.",
    'Nobody walked out. Success.',
    'The ending landed. I checked.',
    "Where's the popcorn? I was promised popcorn.",
    'Okay. Now fix the one thing you noticed. You know the one.',
    'The audience sees it once. You just saw it for the 40th time. Respect.',
    'That was so good I forgot I was a cat.',
    `${t} of watching is also editing. Tell the producer.`,
  ]);
}
