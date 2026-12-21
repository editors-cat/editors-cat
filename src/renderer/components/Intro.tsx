/**
 * The start screen's opening sketches: fifteen short scenes in which the Editor's Cat
 * does what editors do, more or less. One per launch (they take turns); click the stage for another take.
 *
 * A sketch is a list of beats on a clock. Each beat changes some actors (sprites, text, boxes);
 * the movement between beats is a CSS transition, so nothing runs per frame except the walk cycle.
 * Coordinates are in art pixels (S screen px each) on an 84 × 26 stage; the cat sits on the floor at y 12.
 */
import { useEffect, useRef, useState } from 'react';
import { catSprite, pixelSprite, type CatPose } from '../lib/cat';

const S = 3;
const W = 84;
const H = 26;
const FLOOR = 12; // cat's y when on the floor (14 px tall)
const REST = 58; // where the cat ends up, next to the name

// ---------- props ----------
const ART: Record<string, string[]> = {
  head: [
    '....k....k..',
    '...kpk..kpk.',
    '..kooooooook',
    '..kooeooeook',
    '..kooeooeook',
    '..kowwppwwok',
    '...kkkkkkkk.',
  ],
  headless: [
    '........................',
    '........................',
    '........................',
    '........................',
    '........................',
    '..........kkkkkkkkkkkk..',
    '.........koooodoowwwok..',
    '........koodoooooowwok..',
    '.......kooooooooooowok..',
    '......kooodooooooooook..',
    '.k....kooodooooookook...',
    'kokkkkkoooooooookkook...',
    '.kooooooooooowwwkkwwk...',
    '..kkkkkkkkkkkkkk..kk....',
  ],
  scissorsOpen: [
    '..kHHHHkk........................kk.',
    '.kHHHHHrrk.....................kkWWk',
    'krHHkkrrrk..................kkkWWsk.',
    'krrk..krrk................kkWWWsSk..',
    'krrk..kRRrkk............kkWWWsSkk...',
    'krrRkkkRRrrrk....kk...kkWWWssSk.....',
    '.kRRRRRRRrrrrkk.kSSkkkWWsssSkk......',
    '.kRRRRRRkkkrrrrkssSSWWsssSSk........',
    '..kkkkkk...krrrlggssSSsSSkk.........',
    '............kkrglgssssSSk...........',
    '..kkkkkk...krrrgggWWsssSSkk.........',
    '.kHHHHHrkkkrrrrkssSWWWsssSSk........',
    '.kHHHHrrrrrrrkk.kSSkkkWWsssSkk......',
    'krrHkkkrrrrrk....kk...kkWWWssSk.....',
    'krrk..krrrkk............kkWWWsSkk...',
    'krrk..kRRk................kkWWWsSk..',
    'krrRkkRRRk..................kkkWWsk.',
    '.kRRRRRRRk.....................kkWWk',
    '..kRRRRkk........................kk.',
  ],
  scissorsShut: [
    '....kk..............................',
    '..kkHHkk............................',
    '.kHHHHHrk...........................',
    'kHHHHHrrrk..........................',
    'krrHkkkrrk..........................',
    'krrk..krrkkk........................',
    'krrkk.kRRrrrkk..kkkk................',
    'krrRRkRRRrrrrrkkSSSSkkkkkkkkkkkkkkk.',
    '.kRRRRRRkkkrrrrlggsssSSSSSSWWWWWWWWk',
    '..kHHHHk...kkrrglgsssssssssssssSSkk.',
    '.kHHHHHrkkkrrrrgggWWWWWWWWWWWWWWWWWk',
    'krHHHkrrrrrrrrkkSSSSkkkkkkkkkkkkkkk.',
    'krrkk.krrrrrkk..kkkk................',
    'krrk..krrkkk........................',
    'krrrkkkRRk..........................',
    'krRRRRRRRk..........................',
    '.kRRRRRRk...........................',
    '..kkRRkk............................',
    '....kk..............................',
  ],
  puff: [
    '....kkk..kkk....',
    '..kkwwwkkwwwkk..',
    '.kwwwwwwwwwwwwk.',
    'kwwwllwwwwwwlwwk',
    'kwwwwwwwwllwwwwk',
    '.kwwlwwwwwwwwwk.',
    '..kkwwwkkwwwkk..',
    '....kkk..kkk....',
  ],
  balloon: [
    '..kkkk..',
    '.krrwrk.',
    'krrrrwrk',
    'krrrrrrk',
    'krrrrrrk',
    '.krrrrk.',
    '..krrk..',
    '...kk...',
    '...k....',
    '....k...',
    '...k....',
    '....k...',
  ],
  yarn: ['.kkkkk.', 'krrhrrk', 'khrrrhk', 'krrhrrk', 'khrrrhk', 'krrhrrk', '.kkkkk.'],
  planet: [
    '.........kk.',
    '...kkkkkkyk.',
    '..kbbbbbkk..',
    '.kbbnbbkbk..',
    'kbbbbbkbbbk.',
    'kbbbbkbnbbk.',
    'kbbbkbbbbbk.',
    '.kbkbbbnbk..',
    '.kkbbbbbk...',
    'kyk.kkkk....',
    'kk..........',
  ],
  cup: ['..k.k..', '.k.k...', 'kkkkkk.', 'kwwwwkk', 'kwccwk.k', 'kwwwwkk', '.kkkk..'],
  mug: ['..k.k..', '.k.k...', 'kkkkkk.', 'kbbbbkk', 'kbwwbk.k', 'kbbbbkk', '.kkkk..'],
  darling: [
    'kkkkkkkkkkkk',
    'kwkwkwkwkwkk',
    'kkkkkkkkkkkk',
    'kyyyyyyyyyyk',
    'kyyhhyyhhyyk',
    'kyhhhhhhhhyk',
    'kyyhhhhhhyyk',
    'kyyyhhhhyyyk',
    'kyyyyhhyyyyk',
    'kkkkkkkkkkkk',
    'kwkwkwkwkwkk',
    'kkkkkkkkkkkk',
  ],
  keyboard: [
    '.kkkkkkkkkkkkkkkkkkkkkk.',
    'kglglglglglglglglglglglk',
    'kgggggggggggggggggggggk.',
    'kglglglglgllllllglglglgk',
    '.kkkkkkkkkkkkkkkkkkkkkk.',
  ],
  reel: [
    '..kkkkk..',
    '.kgggggk.',
    'kgkgggkgk',
    'kggglgggk',
    'kgkgggkgk',
    '.kgggggk.',
    '..kkkkk..',
  ],
};
const art = (name: string) => pixelSprite(`intro-${name}`, ART[name]);

// ---------- the stage ----------
interface Actor {
  kind: 'sprite' | 'text' | 'box';
  /** sprite: a cat pose ('walk' cycles), or prop:name */
  sprite?: string;
  text?: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
  rot?: number;
  sx?: number;
  sy?: number;
  o?: number;
  flip?: boolean;
  z?: number;
  color?: string;
  bg?: string;
  size?: number;
  bold?: boolean;
  origin?: string;
  font?: string;
  filter?: string;
  dur?: number;
  ease?: string;
}
type Patch = Partial<Actor>;
interface Beat {
  t: number;
  add?: Record<string, Actor>;
  set?: Record<string, Patch>;
  say?: { text: string; x: number; y?: number; left?: boolean } | null;
  cap?: string;
  flash?: boolean;
}
interface Sketch {
  name: string;
  beats: Beat[];
  end: number;
}

const OUT = 'cubic-bezier(.2,.7,.3,1)';
const IN = 'cubic-bezier(.6,0,.9,.4)';
const SPEED = 24; // walking, art px per second

/** A small script builder: a clock, the cat's whereabouts, and the beats so far. */
function script(name: string, startX = -26) {
  const beats: Beat[] = [];
  let t = 0;
  let cx = startX;
  let cy = FLOOR;
  const b = {
    get t() { return t; },
    get x() { return cx; },
    wait(ms: number) { t += ms; return b; },
    at(ms: number) { t = ms; return b; },
    beat(x: Omit<Beat, 't'>) { beats.push({ ...x, t }); return b; },
    add(id: string, a: Actor) { return b.beat({ add: { [id]: a } }); },
    set(id: string, p: Patch) { return b.beat({ set: { [id]: p } }); },
    sets(p: Record<string, Patch>) { return b.beat({ set: p }); },
    cat(p: Patch) {
      if (p.x !== undefined) cx = p.x;
      if (p.y !== undefined) cy = p.y;
      return b.set('cat', p);
    },
    say(text: string, ms = 1600, at?: { x?: number; y?: number; left?: boolean }) {
      const x = at?.x ?? cx + 17;
      b.beat({ say: { text, x, y: at?.y ?? cy - 1, left: at?.left ?? x > 44 } });
      t += ms;
      return b.beat({ say: null });
    },
    cap(text: string) { return b.beat({ cap: text }); },
    flash() { return b.beat({ flash: true }); },
    /** walk to x (frames cycle, feet roughly match the ground) */
    walk(x: number, flip = x < cx) {
      const ms = Math.round((Math.abs(x - cx) / SPEED) * 1000);
      b.cat({ sprite: 'walk', flip, x, dur: ms, ease: 'linear', y: FLOOR });
      t += ms;
      return b.cat({ sprite: 'stand', dur: 0 });
    },
    sit() {
      b.cat({ sprite: 'sit1', dur: 0 }).wait(110);
      b.cat({ sprite: 'sit2' }).wait(110);
      b.cat({ sprite: 'sit3' }).wait(160);
      return b.cat({ sprite: 'sitside' });
    },
    /** a hop along an arc: up with ease-out, down with ease-in */
    jump(x: number, top: number, ms = 560) {
      const mid = (cx + x) / 2;
      b.cat({ sprite: 'stand', x: mid, y: top, dur: ms / 2, ease: OUT, flip: x < cx });
      t += ms / 2;
      b.cat({ x, y: FLOOR, dur: ms / 2, ease: IN });
      t += ms / 2;
      return b;
    },
    done(): Sketch {
      return { name, beats, end: t };
    },
  };
  b.add('cat', { kind: 'sprite', sprite: 'stand', x: startX, y: FLOOR, z: 10 });
  return b;
}

const CHAR = 7.8 / S; // Menlo 13px bold, one character in art px

// ---------- the fifteen sketches ----------
const SKETCHES: (() => Sketch)[] = [
  // 1. The name, explained
  () => {
    const s = script("Editor's Cut");
    const big = { kind: 'text' as const, y: 1, size: 13, bold: true, o: 0, dur: 500, z: 2 };
    s.add('a', { ...big, text: "EDITOR'S C", x: 4 }).add('u', { ...big, text: 'U', x: 4 + 10 * CHAR }).add('t', { ...big, text: 'T', x: 4 + 11 * CHAR });
    s.wait(50).sets({ a: { o: 1 }, u: { o: 1 }, t: { o: 1 } }).wait(700);
    s.walk(4 + 10 * CHAR - 12).wait(250).say('Hm.', 700);
    s.jump(4 + 10 * CHAR - 8, 3, 420);
    s.wait(-190).set('u', { x: 4 + 10 * CHAR + 10, y: 30, rot: 260, dur: 700, ease: IN }).wait(190);
    s.wait(450).add('A', { kind: 'text', text: 'A', x: 4 + 10 * CHAR, y: -8, size: 13, bold: true, color: 'var(--accent)', z: 2 });
    s.wait(30).set('A', { y: 1, dur: 380, ease: 'cubic-bezier(.3,1.6,.6,1)' }).wait(500);
    s.say('Better.', 900).walk(REST).sit().wait(300);
    return s.cap('Every editor deserves an Editor’s Cut. Sorry — Cat.').done();
  },
  // 2. Running with scissors
  () => {
    const s = script('Snip');
    s.add('sc', { kind: 'sprite', sprite: 'prop:scissorsShut', x: 2, y: 7, z: 5 });
    s.walk(42).sit().wait(300).say('Ooh. Big scissors.', 1100);
    // snip-snip on the floor, the reassurance, then up they come, open wide, at neck height
    s.set('sc', { sprite: 'prop:scissorsOpen', dur: 0 }).wait(150).set('sc', { sprite: 'prop:scissorsShut' }).wait(150);
    s.set('sc', { sprite: 'prop:scissorsOpen' }).wait(150).set('sc', { sprite: 'prop:scissorsShut' }).wait(250);
    s.say('Just a trim.', 900);
    s.set('sc', { sprite: 'prop:scissorsOpen', x: 21, y: 3, rot: -8, dur: 420, ease: OUT }).wait(560);
    s.set('sc', { sprite: 'prop:scissorsShut', x: 23, rot: -2, dur: 70 }).flash();
    s.cat({ sprite: 'prop:headless' }).add('hd', { kind: 'sprite', sprite: 'prop:head', x: 54, y: 12, z: 11 });
    s.wait(60).set('hd', { x: 64, y: 0, rot: 200, dur: 380, ease: OUT }).wait(380);
    s.set('hd', { x: 78, y: 32, rot: 470, dur: 420, ease: IN }).set('sc', { o: 0, x: 12, dur: 500 }).wait(900);
    s.add('pf', { kind: 'sprite', sprite: 'prop:puff', x: 46, y: 16, sx: 0.2, sy: 0.2, z: 12 }).wait(20);
    s.set('pf', { sx: 1.5, sy: 1.5, dur: 260, ease: OUT }).wait(260).cat({ o: 0, dur: 0 }).set('pf', { o: 0, sx: 2, sy: 2, dur: 400 }).wait(500);
    s.cat({ sprite: 'sitside', x: REST, o: 1, flip: false }).wait(400);
    s.say('I’m fine. Eight lives left.', 1900);
    return s.cap('Cut responsibly. Lives are non-refundable.').done();
  },
  // 3. The last per cent
  () => {
    const s = script('99%', REST);
    s.cat({ sprite: 'sitside' });
    s.add('track', { kind: 'box', x: 3, y: 7, w: 46, h: 3, bg: 'var(--line-2)', z: 1 });
    s.add('fill', { kind: 'box', x: 3, y: 7, w: 46, h: 3, bg: 'var(--accent)', sx: 0, origin: 'left', z: 2 });
    s.add('pct', { kind: 'text', text: 'Rendering… 0%', x: 3, y: 1, size: 10, z: 2, color: 'var(--dim)' });
    for (const [p, ms] of [[18, 300], [47, 400], [81, 500], [96, 600], [99, 500]] as const) s.set('fill', { sx: p / 100, dur: ms, ease: 'linear' }).set('pct', { text: `Rendering… ${p}%` }).wait(ms);
    s.wait(700).say('…', 900).wait(500).say('Any minute now.', 1200).wait(400);
    s.cat({ sprite: 'sleep', y: FLOOR + 3 }).add('z', { kind: 'text', text: 'z z Z', x: REST + 18, y: 6, size: 10, o: 0, z: 12 });
    s.set('z', { o: 1, y: 4, dur: 900 }).wait(1300);
    s.set('fill', { sx: 1, dur: 150 }).set('pct', { text: 'Done. 100%', color: 'var(--accent)' }).set('z', { o: 0, dur: 200 }).wait(500);
    s.cat({ sprite: 'sitside', y: FLOOR }).wait(300).say('Typical.', 1200);
    return s.cap('A watched render never finishes.').done();
  },
  // 4. Client note
  () => {
    const s = script('Make it pop', REST);
    s.cat({ sprite: 'sitside' }).wait(300);
    s.say('Can you make it… pop?', 1500, { x: 1, y: 8, left: false });
    s.add('bl', { kind: 'sprite', sprite: 'prop:balloon', x: 40, y: 30, sx: 1.3, sy: 1.3, z: 4 }).wait(30).set('bl', { y: 6, dur: 1200, ease: OUT }).wait(1400);
    s.say('Pop. Right.', 800).jump(30, 2, 520);
    s.wait(-260).flash().set('bl', { o: 0, sx: 1.8, sy: 1.8, dur: 120 }).add('pop', { kind: 'text', text: 'POP!', x: 39, y: 4, size: 14, bold: true, color: 'var(--accent)', z: 6, rot: -8 }).wait(260);
    s.set('pop', { o: 0, y: 0, dur: 700 }).wait(400).walk(REST, false).sit();
    s.say('Popped. Invoice to follow.', 1700);
    return s.cap('Client notes, handled with claws.').done();
  },
  // 5. Sound first
  () => {
    const s = script('J-cut');
    s.add('lbl', { kind: 'text', text: 'J-CUT', x: 66, y: 1, size: 9, color: 'var(--faint)', bold: true, z: 1 });
    s.wait(300).beat({ say: { text: 'Meow.', x: 2, y: 10 } }).wait(1100);
    s.cat({ sprite: 'walk', x: 4, dur: 1250, ease: 'linear' }).wait(1250).beat({ say: null });
    s.walk(REST).sit().wait(200).say('Sound first. Picture after.', 1700);
    return s.cap('The audio arrives before the cat. Classic J-cut.').done();
  },
  // 6. Jump cuts
  () => {
    const s = script('Jump cut', 6);
    s.cat({ sprite: 'sitside' }).wait(900);
    for (const [x, p, y] of [[24, 'sit', FLOOR - 6], [40, 'sleep', FLOOR + 3], [12, 'stand', FLOOR], [34, 'sitflick', FLOOR], [REST, 'sitside', FLOOR]] as const) {
      s.flash().cat({ x, sprite: p, y, dur: 0 }).wait(520);
    }
    s.wait(200).say('Très nouvelle vague.', 1600);
    return s.cap('Jump cuts: bold, French, slightly lazy.').done();
  },
  // 7. Match cut
  () => {
    const s = script('Match cut', 22);
    s.cat({ sprite: 'sitside' }).add('yn', { kind: 'sprite', sprite: 'prop:yarn', x: 50, y: 19, z: 4 }).wait(800);
    s.say('Behold.', 800).cat({ sprite: 'sitflick' }).wait(120);
    s.set('yn', { x: 50, y: 4, rot: 540, dur: 900, ease: OUT }).cat({ sprite: 'sitside' }).wait(950);
    s.flash().add('sky', { kind: 'box', x: 0, y: 0, w: W, h: H, bg: '#070912', z: 20 });
    for (const [i, [x, y]] of [[8, 4], [19, 15], [30, 7], [64, 3], [72, 18], [12, 21], [58, 22], [79, 9]].entries()) s.add(`st${i}`, { kind: 'box', x, y, w: 0.7, h: 0.7, bg: '#fff', z: 21, o: 0.8 });
    s.add('pl', { kind: 'sprite', sprite: 'prop:planet', x: 49, y: 4, z: 22, rot: 0, sx: 1.4, sy: 1.4 }).wait(20).set('pl', { x: 46, y: 6, rot: 25, dur: 2200, ease: 'linear' }).wait(2200);
    const off: Record<string, Patch> = { sky: { o: 0, dur: 0 }, pl: { o: 0, dur: 0 } };
    for (let i = 0; i < 8; i++) off[`st${i}`] = { o: 0, dur: 0 };
    s.flash().sets(off).set('yn', { x: 46, y: 19, rot: 0, dur: 0 }).cat({ x: REST, sprite: 'sitside', dur: 0 }).wait(400);
    s.say('Kubrick would purr.', 1600);
    return s.cap('Match cut: from yarn to orbit in one frame.').done();
  },
  // 8. Kill your darlings
  () => {
    const s = script('Darlings', 88);
    s.add('shelf', { kind: 'box', x: 8, y: 14, w: 24, h: 1.5, bg: 'var(--line-2)', z: 2 });
    s.add('leg', { kind: 'box', x: 10, y: 15, w: 1.5, h: 11, bg: 'var(--line-2)', z: 2 }).add('leg2', { kind: 'box', x: 29, y: 15, w: 1.5, h: 11, bg: 'var(--line-2)', z: 2 });
    s.add('dar', { kind: 'sprite', sprite: 'prop:darling', x: 18, y: 2, z: 3 });
    s.wait(300).walk(46, true).wait(200).say('Lovely shot.', 1100, { x: 62, left: true }).say('Best in the film.', 1300, { x: 62, left: true }).wait(300);
    s.walk(26, true).wait(400);
    s.set('dar', { x: 8, rot: -25, dur: 380, ease: OUT }).wait(380).set('dar', { x: -4, y: 30, rot: -120, dur: 520, ease: IN }).wait(700);
    s.wait(250).say('It had to go.', 1200, { x: 30, left: false }).walk(REST, false).sit();
    return s.cap('Kill your darlings. Cats have always known how.').done();
  },
  // 9. Notes from the keyboard
  () => {
    const s = script('Keyboard');
    const clips = [['#4a8fe0', 9], ['#e8893a', 6], ['#8e6ad8', 12], ['#3fb37f', 7], ['#d6453d', 5]] as const;
    let x = 3;
    clips.forEach(([c, w], i) => { s.add(`c${i}`, { kind: 'box', x, y: 2, w, h: 3, bg: c, z: 2 }); x += w + 0.7; });
    s.add('kb', { kind: 'sprite', sprite: 'prop:keyboard', x: 22, y: 21, z: 3 });
    s.wait(500);
    const shuffles = [[2, 0, 4, 1, 3], [4, 2, 1, 3, 0], [1, 4, 3, 0, 2]];
    s.cat({ sprite: 'walk', x: REST, dur: Math.round(((REST + 26) / SPEED) * 1000), ease: 'linear' });
    const t0 = s.t;
    shuffles.forEach((order, k) => {
      s.at(t0 + 1700 + k * 450);
      let xx = 3;
      const p: Record<string, Patch> = {};
      order.forEach((i) => { p[`c${i}`] = { x: xx, dur: 220, ease: OUT }; xx += clips[i][1] + 0.7; });
      s.sets(p);
    });
    s.at(t0 + Math.round(((REST + 26) / SPEED) * 1000)).cat({ sprite: 'stand', dur: 0 }).sit().wait(200);
    s.say('Fixed the pacing.', 1500);
    return s.cap('Notes from the cat: tighter, mostly.').done();
  },
  // 10. The black frame
  () => {
    const s = script('Black frame', REST);
    s.cat({ sprite: 'sitside' }).wait(10);
    s.add('c1', { kind: 'box', x: 2, y: 1.5, w: 21, h: 4.5, bg: '#6c8cff', z: 3 });
    s.add('gap', { kind: 'box', x: 23, y: 1.5, w: 1.5, h: 4.5, bg: '#000', z: 3 });
    s.add('c2', { kind: 'box', x: 24.5, y: 1.5, w: 22, h: 4.5, bg: '#e8a33d', z: 3 });
    s.add('ph', { kind: 'box', x: 2, y: 0, w: 0.7, h: 7.5, bg: '#ff5a4f', z: 4 });
    s.add('blk', { kind: 'box', x: 0, y: 0, w: W, h: H, bg: '#000', o: 0, z: 30 }).wait(400);
    s.set('ph', { x: 23, dur: 1100, ease: 'linear' }).wait(1100);
    s.set('blk', { o: 1, dur: 0 }).wait(70).set('blk', { o: 0, dur: 0 });
    s.set('ph', { x: 46.5, dur: 1000, ease: 'linear' }).wait(1100);
    s.cat({ sprite: 'sit' }).say('Did you see that?', 1300);
    s.add('mk', { kind: 'text', text: '↑ 1 frame', x: 21.6, y: 7, size: 8, color: 'var(--accent-2)', bold: true, o: 0, z: 5 }).wait(20).set('mk', { o: 1, dur: 200 }).wait(1100);
    s.cat({ sprite: 'sitside' }).say('Me neither.', 900);
    s.sets({ gap: { sx: 0, dur: 250 }, c2: { x: 23, dur: 300, ease: OUT }, mk: { o: 0, dur: 250 } }).wait(450);
    s.say('Nobody saw that.', 1400);
    return s.cap('One black frame: invisible to you, obvious to the client.').done();
  },
  // 11. The playhead
  () => {
    const s = script('Playhead', 30);
    s.cat({ sprite: 'sitside' });
    s.add('ph', { kind: 'box', x: 8, y: 0, w: 0.7, h: H, bg: '#ff4d4d', z: 3 }).add('phh', { kind: 'box', x: 7, y: 0, w: 2.7, h: 1.6, bg: '#ff4d4d', z: 3 });
    const move = (x: number, ms: number) => s.sets({ ph: { x, dur: ms, ease: OUT }, phh: { x: x - 1, dur: ms, ease: OUT } });
    s.wait(500);
    move(20, 500).wait(700).cat({ sprite: 'stand' }).wait(300);
    s.jump(4, 4, 520).wait(-300);
    move(46, 260).wait(800);
    s.jump(28, 3, 520).wait(-300);
    move(70, 260).wait(800);
    s.jump(REST - 2, 3, 600).wait(-320);
    move(REST + 9, 400).wait(320);
    s.cat({ x: REST }).sit().wait(200).say('Got it. Obviously.', 1500);
    return s.cap('Chasing the playhead since 1895.').done();
  },
  // 12. Speed ramp
  () => {
    const s = script('Speed ramp');
    s.add('spd', { kind: 'text', text: '100%', x: 2, y: 1, size: 11, bold: true, z: 3, color: 'var(--dim)' });
    s.walk(12);
    s.cat({ sprite: 'stand', x: 30, y: 1, dur: 400, ease: OUT }).wait(400);
    s.set('spd', { text: '12%', color: 'var(--accent)' });
    s.cat({ x: 40, y: 0, rot: 8, dur: 2600, ease: 'linear' }).wait(2600);
    s.set('spd', { text: '400%' });
    s.cat({ x: REST, y: FLOOR, rot: 0, dur: 160, ease: IN }).wait(200).set('spd', { text: '100%', color: 'var(--dim)' }).sit();
    s.say('Stuck the landing.', 1500);
    return s.cap('Speed ramps: because physics is optional.').done();
  },
  // 13. Undo
  () => {
    const s = script('Undo');
    const reels = [[30, 19], [30, 12], [30, 5]] as const;
    reels.forEach(([x, y], i) => s.add(`r${i}`, { kind: 'sprite', sprite: 'prop:reel', x, y, z: 3 }));
    s.walk(14).wait(300).say('…', 600);
    s.jump(26, 8, 420);
    s.sets({ r0: { x: 40, y: 19, rot: 200, dur: 500, ease: IN }, r1: { x: 50, y: 19, rot: 300, dur: 600, ease: IN }, r2: { x: 62, y: 19, rot: 420, dur: 700, ease: IN } }).wait(900);
    s.say('Oops.', 900);
    s.add('z', { kind: 'text', text: '⌘Z', x: 34, y: 2, size: 16, bold: true, z: 9, o: 0 }).wait(30).set('z', { o: 1, dur: 200 }).wait(400);
    s.sets({ r0: { x: 30, y: 19, rot: 0, dur: 600, ease: OUT }, r1: { x: 30, y: 12, rot: 0, dur: 600, ease: OUT }, r2: { x: 30, y: 5, rot: 0, dur: 600, ease: OUT } });
    s.cat({ sprite: 'walk', x: 4, dur: 600, ease: OUT, flip: false }).wait(700).set('z', { o: 0, dur: 300 }).cat({ sprite: 'stand' });
    s.wait(300).walk(REST, false).sit().say('What mess?', 1400);
    return s.cap('Cmd+Z: like it never happened. Mostly.').done();
  },
  // 14. Letterbox
  () => {
    const s = script('Letterbox', REST);
    s.cat({ sprite: 'sitside', origin: 'bottom' }).wait(700);
    s.add('top', { kind: 'box', x: 0, y: -10, w: W, h: 10, bg: '#000', z: 15 }).add('bot', { kind: 'box', x: 0, y: H, w: W, h: 10, bg: '#000', z: 15 });
    s.add('ar', { kind: 'text', text: '2.39 : 1', x: 3, y: -8, size: 9, color: '#888', z: 16 });
    s.wait(30).sets({ top: { y: 0, dur: 900, ease: OUT }, ar: { y: 1, dur: 900, ease: OUT }, bot: { y: 18, dur: 900, ease: OUT } });
    s.wait(400).cat({ sy: 0.62, y: FLOOR - 2.7, dur: 500, ease: OUT }).wait(900);
    s.say('Bit snug.', 1000, { y: 10 });
    s.cat({ sy: 1.12, dur: 220, ease: OUT }).sets({ top: { y: -5, dur: 260, ease: OUT }, ar: { y: -4, dur: 260 }, bot: { y: 22, dur: 260, ease: OUT } }).wait(400);
    s.cat({ sy: 1, y: FLOOR, dur: 200 }).sets({ top: { y: -10, dur: 700 }, ar: { y: -9, dur: 700 }, bot: { y: H, dur: 700 } }).wait(800);
    s.say('Scope is overrated.', 1500);
    return s.cap('Widescreen: more cinema, less cat.').done();
  },
  // 15. final_FINAL
  () => {
    const s = script('final_FINAL', REST);
    s.cat({ sprite: 'sitside' }).wait(400);
    const files = ['final.mov', 'final_v2.mov', 'final_FINAL.mov', 'final_FINAL_2.mov', 'final_FINAL_ok.mov', 'FINAL_REAL_use_this.mov'];
    files.forEach((f, i) => {
      s.add(`f${i}`, { kind: 'text', text: f, x: 2 + (i % 2) * 2, y: -6, size: 9, z: 3 + i, color: i === files.length - 1 ? 'var(--accent)' : 'var(--dim)', rot: (i % 3) - 1 });
      s.wait(30).set(`f${i}`, { y: 22 - i * 4, dur: 380, ease: 'cubic-bezier(.4,0,.6,1.3)' }).wait(i < 3 ? 650 : 420);
    });
    s.say('Picture lock?', 1100);
    s.add('last', { kind: 'text', text: 'FINAL (1).mov', x: 56, y: -6, size: 9, bold: true, z: 20, color: 'var(--text)', rot: 4 });
    s.wait(30).set('last', { y: 8, dur: 360, ease: IN }).wait(360).cat({ sy: 0.8, y: FLOOR + 1.4, dur: 90, origin: 'bottom' }).wait(200).cat({ sy: 1, y: FLOOR, dur: 200 }).wait(500);
    s.set('last', { x: 84, y: 20, rot: 40, o: 0, dur: 420, ease: IN }).wait(450);
    s.say('Of course.', 1300);
    return s.cap('Picture lock is a state of mind.').done();
  },
  // 16. Knock knock
  () => {
    const s = script('Knock knock', 40);
    s.cat({ sprite: 'sitside', flip: true }).wait(10);
    s.add('door', { kind: 'box', x: 3, y: 1, w: 13, h: 25, bg: 'var(--line-2)', origin: 'left', z: 3 });
    s.add('knob', { kind: 'box', x: 13, y: 14, w: 1.5, h: 1.5, bg: 'var(--faint)', z: 4 });
    s.add('kn', { kind: 'text', text: 'KNOCK KNOCK', x: 18, y: 2, size: 8, bold: true, color: 'var(--accent-2)', o: 0, z: 5 }).wait(800);
    for (const [ms, dx] of [[0, 0.7], [70, -0.5], [140, 0.5], [210, 0]] as const) s.at(800 + ms).sets({ door: { x: 3 + dx, dur: 60 }, knob: { x: 13 + dx, dur: 60 }, kn: { o: 1, dur: 60 } });
    s.wait(600).set('kn', { o: 0, dur: 250 });
    s.say('Who’s there?', 1100, { x: 58, y: 9, left: true });
    s.say('The director.', 1300, { x: 17, y: 9, left: false });
    s.jump(40, 4, 420).cat({ sprite: 'sitside', flip: true }).say('In the edit suite?!', 1300, { x: 58, y: 9, left: true });
    s.add('note', { kind: 'box', x: 10, y: 25, w: 6, h: 1.2, bg: '#f4f1e8', z: 2 }).wait(30).set('note', { x: 26, dur: 520, ease: OUT }).wait(600);
    s.say('Love it. Shorter. Bye!', 1600, { x: 17, y: 9, left: false });
    s.walk(REST, false).sit().say('See you at the premiere.', 1500);
    return s.cap('Directors visit the edit twice: day one and the premiere.').done();
  },
  // 17. The robots are coming (any minute now)
  () => {
    const s = script('AI', REST);
    s.cat({ sprite: 'sitside', flip: true }).wait(10);
    s.add('pr', { kind: 'box', x: 2, y: 2, w: 42, h: 6.5, bg: 'var(--line)', z: 2 });
    s.add('pt', { kind: 'text', text: '›', x: 3.5, y: 3.6, size: 9, color: 'var(--text)', z: 3 }).wait(500);
    for (const t of ['› make', '› make it', '› make it cin', '› make it cinematic', '› make it cinematic_']) s.set('pt', { text: t }).wait(170);
    s.add('ai', { kind: 'text', text: '✦ AI is thinking…', x: 3, y: 11, size: 8, color: 'var(--accent-2)', o: 0, z: 3 }).wait(20).set('ai', { o: 1, dur: 200 }).wait(900);
    s.set('ai', { text: '✦ Generating 4K masterpiece…' }).wait(900);
    s.flash().add('twin', { kind: 'sprite', sprite: 'sitside', x: 30, y: FLOOR - 4, sx: 1.25, sy: 1.5, rot: -6, z: 9, filter: 'hue-rotate(160deg) saturate(1.6)' }).set('ai', { text: '✦ Done!' }).sets({ pr: { o: 0, dur: 300 }, pt: { o: 0, dur: 300 } }).wait(500);
    s.say('Who are you?', 1200, { x: 72, y: 9 });
    s.say('You. But cinematic.', 1400, { x: 8, y: 8, left: false });
    s.set('twin', { sx: 2.1, sy: 0.7, dur: 90 }).wait(120).set('twin', { sx: 0.9, sy: 1.7, dur: 90 }).wait(120).set('twin', { sx: 1.25, sy: 1.5, dur: 90 }).wait(200);
    s.say('I recut your film. 4 hours.', 1700, { x: 8, y: 8, left: false });
    s.say('⌘Z.', 700, { x: 72, y: 9 });
    s.flash().set('twin', { o: 0, dur: 0 }).set('ai', { text: '✦ Sorry, I can’t help with that.' }).wait(1100);
    s.sets({ ai: { o: 0, dur: 500 } }).cat({ flip: false }).wait(300);
    s.say('Editors: still employed.', 1500);
    return s.cap('AI will replace editors any minute now. Since 2023.').done();
  },
  // 18. The red screen
  () => {
    const s = script('Media Offline');
    s.add('mon', { kind: 'box', x: 4, y: 1, w: 40, h: 24, bg: '#0b0c0e', z: 2 });
    s.add('img', { kind: 'box', x: 5, y: 2, w: 38, h: 22, bg: 'linear-gradient(160deg, #2c4a68 0%, #6d7f95 45%, #c98a4b 75%, #3a2a22 100%)', z: 3 });
    s.add('off', { kind: 'text', text: 'MEDIA OFFLINE', x: 10.5, y: 10.6, size: 11, bold: true, color: '#fff', o: 0, z: 5, font: 'Arial, Helvetica, sans-serif' });
    s.walk(50).sit().wait(300).say('Right. Final review.', 1300, { y: 7 });
    s.flash().set('img', { bg: '#c4161c' }).set('off', { o: 1 }).wait(350);
    s.jump(50, 5, 420).sit().wait(100).say('It was here a second ago.', 1500, { y: 7 });
    s.add('rl', { kind: 'text', text: 'Relinking… 1 of 4,812', x: 11.5, y: 16, size: 7.5, color: '#ffd9d9', o: 0, z: 5 }).wait(20).set('rl', { o: 1, dur: 200 }).wait(700);
    s.set('rl', { text: 'Relinking… 2 of 4,812' }).wait(800).set('rl', { text: 'Relinking… 3 of 4,812' }).wait(600);
    s.say('I’ll be in the car.', 1300, { y: 7 });
    s.cat({ sprite: 'sleep', y: FLOOR + 3 }).set('rl', { text: 'Relinking… 4 of 4,812' }).wait(1400);
    s.cat({ sprite: 'sitside', y: FLOOR }).wait(200);
    return s.cap('MEDIA OFFLINE: two words, one red screen, your whole evening.').done();
  },
  // 19. Subtitles, lovingly preserved
  () => {
    const s = script('Subtitles', REST);
    s.cat({ sprite: 'sitside', flip: true }).wait(10);
    const ui = 'Tahoma, Verdana, Arial, sans-serif';
    s.add('win', { kind: 'box', x: 2, y: 1, w: 46, h: 24, bg: '#c0c0c0', z: 2 });
    s.add('bar', { kind: 'box', x: 2, y: 1, w: 46, h: 3.4, bg: 'linear-gradient(90deg, #000080, #1084d0)', z: 3 });
    s.add('ttl', { kind: 'text', text: 'Subtitle Tool 1.0 (1999)', x: 3, y: 1.7, size: 7, color: '#fff', bold: true, z: 4, font: ui });
    s.add('pic', { kind: 'box', x: 3.5, y: 5.5, w: 43, h: 18, bg: '#1d1d22', z: 3 }).wait(700);
    s.say('Hello.', 900, { x: 72, y: 9 });
    s.wait(1000);
    s.add('sub', { kind: 'text', text: 'Helo.', x: 20, y: 18, size: 8, color: '#ff0', bg: '#000', z: 5, font: 'Arial, sans-serif' }).wait(500);
    s.say('That was late.', 1100, { x: 72, y: 9 });
    s.set('sub', { y: 6.5, x: 4 }).wait(500);
    s.say('And now it’s up there.', 1200, { x: 72, y: 9 });
    s.set('sub', { text: 'HÃ©llo.', x: 20, y: 18 }).wait(500);
    s.say('…and French.', 1100, { x: 72, y: 9 });
    s.add('dlg', { kind: 'box', x: 10, y: 9, w: 30, h: 9, bg: '#c0c0c0', z: 6 });
    s.add('dt', { kind: 'text', text: '⚠ Unexpected error. OK?', x: 11.5, y: 11, size: 7.5, color: '#000', z: 7, font: ui });
    s.add('ok', { kind: 'text', text: 'OK', x: 22.5, y: 14.3, size: 7.5, color: '#000', bg: '#dcdcdc', z: 7, font: ui }).wait(700);
    s.say('Not really, no.', 1300, { x: 72, y: 9 });
    s.sets({ win: { o: 0, dur: 500 }, bar: { o: 0, dur: 500 }, ttl: { o: 0, dur: 500 }, pic: { o: 0, dur: 500 }, sub: { o: 0, dur: 500 }, dlg: { o: 0, dur: 500 }, dt: { o: 0, dur: 500 }, ok: { o: 0, dur: 500 } }).cat({ flip: false }).wait(400);
    return s.cap('Subtitle tools: lovingly preserved since the last millennium.').done();
  },
];


function nextTake() {
  const n = Number(localStorage.getItem('introTake') || 0);
  localStorage.setItem('introTake', String(n + 1));
  return n % SKETCHES.length;
}

/** For testing: window.__introTake(n) plays sketch n. */
let jump: ((n: number) => void) | null = null;
(window as unknown as { __introTake: (n: number) => void }).__introTake = (n) => jump?.(n);

export function IntroStage({ onCaption }: { onCaption: (s: string) => void }) {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [take, setTake] = useState(nextTake);
  const [run, setRun] = useState(0);
  const [actors, setActors] = useState<Record<string, Actor>>({});
  const [bubble, setBubble] = useState<Beat['say']>(null);
  const [flash, setFlash] = useState(0);
  const [frame, setFrame] = useState(0);
  const [idle, setIdle] = useState<'off' | 'sit' | 'blink' | 'flick'>('off');
  const cap = useRef(onCaption);
  cap.current = onCaption;
  jump = (n) => { setTake(((n % SKETCHES.length) + SKETCHES.length) % SKETCHES.length); setRun((r) => r + 1); };

  useEffect(() => {
    const sk = SKETCHES[take]();
    const timers: ReturnType<typeof setTimeout>[] = [];
    setIdle('off');
    setBubble(null);
    cap.current(''); // the screen's own line until the punchline
    const apply = (b: Beat) => {
      if (b.add || b.set)
        setActors((prev) => {
          const next = { ...prev, ...(b.add ?? {}) };
          for (const [id, p] of Object.entries(b.set ?? {})) if (next[id]) next[id] = { ...next[id], dur: 0, ease: undefined, ...p };
          return next;
        });
      if (b.say !== undefined) setBubble(b.say);
      if (b.cap) cap.current(b.cap);
      if (b.flash) setFlash((f) => f + 1);
    };
    if (still) {
      // no motion: the ending only
      setActors({ cat: { kind: 'sprite', sprite: 'sitside', x: REST, y: FLOOR, z: 10 } });
      const c = sk.beats.find((b) => b.cap);
      if (c?.cap) cap.current(c.cap);
      setIdle('sit');
      return;
    }
    setActors({});
    const sorted = [...sk.beats].sort((a, b) => a.t - b.t); // stable: same-time beats keep their order
    for (const b of sorted) timers.push(setTimeout(() => apply(b), b.t + 250));
    timers.push(setTimeout(() => {
      setBubble(null);
      // props bow out; the cat stays, sitting by the name
      setActors((prev) => {
        const next: Record<string, Actor> = {};
        for (const [id, a] of Object.entries(prev)) next[id] = id === 'cat' ? { ...a, sprite: 'sitside', x: REST, y: FLOOR, rot: 0, sx: 1, sy: 1, o: 1, flip: false, dur: 0 } : { ...a, o: 0, dur: 700 };
        return next;
      });
      setIdle('sit');
    }, sk.end + 2200));
    return () => timers.forEach(clearTimeout);
  }, [take, run]);

  // the walk cycle, only while someone walks
  const walking = Object.values(actors).some((a) => a.sprite === 'walk');
  useEffect(() => {
    if (!walking) return;
    const iv = setInterval(() => setFrame((f) => f + 1), 125);
    return () => clearInterval(iv);
  }, [walking]);

  // seated: blink, flick the tail
  useEffect(() => {
    if (idle === 'off') return;
    let alive = true;
    const ts: ReturnType<typeof setTimeout>[] = [];
    const at = (ms: number, fn: () => void) => ts.push(setTimeout(() => alive && fn(), ms));
    const loop = () => {
      if (Math.random() < 0.35) { setIdle('flick'); at(170, () => setIdle('sit')); at(340, () => setIdle('flick')); at(510, () => setIdle('sit')); }
      else { setIdle('blink'); at(150, () => setIdle('sit')); }
      at(2600 + Math.random() * 3400, loop);
    };
    at(1200, loop);
    return () => { alive = false; ts.forEach(clearTimeout); };
  }, [idle === 'off']);

  const another = () => {
    setTake((t) => (t + 1 + Math.floor(Math.random() * (SKETCHES.length - 1))) % SKETCHES.length);
    setRun((r) => r + 1);
  };

  const src = (a: Actor) => {
    let sp = a.sprite!;
    if (sp.startsWith('prop:')) return art(sp.slice(5));
    if (sp === 'walk') sp = `walk${(frame % 4) + 1}`;
    if (a === actors.cat && idle !== 'off') {
      if (idle === 'blink') return catSprite('sitside', true);
      sp = idle === 'flick' ? 'sitflick' : 'sitside';
    }
    return catSprite(sp as CatPose);
  };

  return (
    <div className="intro" style={{ width: W * S, height: H * S }} onClick={another} title="Another take">
      {Object.entries(actors).map(([id, a]) => {
        const sx = a.sx ?? 1;
        const style: React.CSSProperties = {
          transform: `translate(${a.x * S}px, ${a.y * S}px) rotate(${a.rot ?? 0}deg) scale(${sx}, ${a.sy ?? 1})`,
          transition: a.dur ? `transform ${a.dur}ms ${a.ease ?? 'ease'}, opacity ${a.dur}ms ease` : 'none',
          opacity: a.o ?? 1,
          zIndex: a.z ?? 1,
          transformOrigin: a.origin ?? 'center',
          filter: a.filter,
        };
        if (a.kind === 'sprite') {
          const sp = src(a);
          // turning round is instant: the flip lives on the image, the movement on its wrapper
          return (
            <span key={id} className="intro-a" style={{ ...style, width: sp.w * S, height: sp.h * S }}>
              <img src={sp.url} width={sp.w * S} height={sp.h * S} alt="" draggable={false} style={a.flip ? { transform: 'scaleX(-1)' } : undefined} />
            </span>
          );
        }
        if (a.kind === 'box') return <i key={id} className="intro-a" style={{ ...style, width: (a.w ?? 1) * S, height: (a.h ?? 1) * S, background: a.bg }} />;
        return <span key={id} className="intro-a intro-text" style={{ ...style, fontSize: a.size ?? 11, fontWeight: a.bold ? 700 : 500, color: a.color ?? 'var(--text)', fontFamily: a.font, background: a.bg, padding: a.bg ? '1px 4px' : undefined }}>{a.text}</span>;
      })}
      {bubble && (
        <span className={`intro-bubble ${bubble.left ? 'left' : ''}`} style={{ left: bubble.x * S, top: (bubble.y ?? 10) * S }}>{bubble.text}</span>
      )}
      {flash > 0 && <i key={flash} className="intro-flash" />}
    </div>
  );
}
