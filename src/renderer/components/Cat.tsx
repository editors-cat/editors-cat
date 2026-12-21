import { useEffect, useRef, useState } from 'react';
import { afterPlayQuip, catBus, catSprite, catVisitsOn, focusMinutes, focusQuip, FOCUS_MARKS, nightQuip, noteActivity, pick, QUIPS, type CatPose } from '../lib/cat';
import { getState, playhead, toast } from '../lib/store';

/**
 * Pixel cat at an integer scale. `blink` stacks a closed-eye frame that flashes now and then;
 * walking stacks the two walk frames. Both are CSS opacity animations (no JS per frame).
 */
export function PixelCat({ pose, scale = 3, blink, flip, className, onClick, title }: {
  pose: CatPose | 'walk'; scale?: number; blink?: boolean; flip?: boolean; className?: string; onClick?: () => void; title?: string;
}) {
  const walk = pose === 'walk';
  const a = catSprite(walk ? 'walk1' : pose);
  const b = !walk && blink ? catSprite(pose, true) : null;
  const w = a.w * scale;
  const h = a.h * scale;
  return (
    <span className={`pixel-cat ${walk ? 'walking' : ''} ${className ?? ''}`} style={{ width: w, height: h, transform: flip ? 'scaleX(-1)' : undefined }} onClick={onClick} title={title}>
      {walk ? (
        (['walk1', 'walk2', 'walk3', 'walk4'] as const).map((f, i) => <img key={f} src={catSprite(f).url} width={w} height={h} alt="" draggable={false} className={`cat-w cat-w${i}`} />)
      ) : (
        <img src={a.url} width={w} height={h} alt="" draggable={false} />
      )}
      {b && <img src={b.url} width={w} height={h} alt="" draggable={false} className="cat-blink" />}
    </span>
  );
}

/** The last thing the cat said (the logo cat repeats it on click). */
let lastSaid = '';

export function CatBubble({ text, className, style }: { text: string; className?: string; style?: React.CSSProperties }) {
  useEffect(() => void (lastSaid = text), [text]);
  return <span className={`cat-bubble ${className ?? ''}`} style={style}>{text}</span>;
}

type Edge = 'bottom' | 'left' | 'right' | 'top' | 'walk';
type Visit = { id: number; edge: Edge; x: number; y: number; quip?: string; flip: boolean; shoo?: string };

const PEEK_S = 3;
let trigger: ((edge?: Edge) => void) | null = null;
/** For testing: window.__catVisit('left') */
(window as unknown as { __catVisit: (e?: Edge) => void }).__catVisit = (e) => trigger?.(e);

/**
 * Now and then the cat peeks in from a window edge (or walks along the bottom) for a few seconds.
 * Never while playing, dragging, in a dialog or when the window is in the background.
 * Idle cost: one setTimeout.
 */
export function CatVisits() {
  const [v, setV] = useState<Visit | null>(null);
  const timer = useRef(0);
  const down = useRef(false);
  const next = useRef(() => {});

  useEffect(() => {
    // focus: a visit at each milestone of uninterrupted work, with praise
    let mark = 0;
    let forced: string | undefined;
    const act = () => {
      noteActivity();
      const m = focusMinutes();
      if (m < FOCUS_MARKS[0]) mark = 0;
      else if (FOCUS_MARKS.some((x) => x > mark && m >= x)) {
        mark = m;
        forced = focusQuip(m);
        schedule(4000);
      }
    };
    const pd = () => {
      down.current = true;
      act();
    };
    const pu = () => (down.current = false);
    window.addEventListener('pointerdown', pd, true);
    window.addEventListener('pointerup', pu, true);
    window.addEventListener('keydown', act, true);
    // playback is sacred: a visit on screen leaves when it starts; after a long watch the cat comments
    let wasPlaying = false;
    let playFrom = 0;
    const unPlay = playhead.subscribe(() => {
      const pl = playhead.get().playing;
      if (pl === wasPlaying) return; // fires every frame while playing: just one comparison
      wasPlaying = pl;
      if (pl) {
        playFrom = Date.now();
        setV(null);
        schedule((300 + Math.random() * 300) * 1000); // the regular rhythm resumes later
      } else {
        const sec = (Date.now() - playFrom) / 1000;
        if (sec >= 45) {
          forced = afterPlayQuip(sec);
          schedule(1500);
        }
      }
    });
    const schedule = (ms: number) => {
      clearTimeout(timer.current);
      timer.current = window.setTimeout(tryVisit, ms);
    };
    const start = (edge?: Edge) => {
      const W = window.innerWidth;
      const H = window.innerHeight;
      const r = Math.random();
      const e: Edge = edge ?? (r < 0.4 ? 'bottom' : r < 0.62 ? 'left' : r < 0.84 ? 'right' : 'top'); // peeks only: no strolls across the timeline
      const st = getState();
      const fm = focusMinutes();
      const night = Math.random() < 0.3 ? nightQuip() : undefined;
      const quip =
        forced ?? // a focus milestone
        (st.dirty && Math.random() < 0.25 ? pick(QUIPS.save)
        : fm >= 20 && Math.random() < 0.35 ? focusQuip(fm)
        : night ?? (Math.random() < 0.85 ? pick(QUIPS.idle) : undefined)); // usually has something to say
      forced = undefined;
      const top = (document.querySelector('.topbar') as HTMLElement | null)?.getBoundingClientRect().bottom ?? 44;
      const along = (a: number, b: number) => a + Math.random() * (b - a);
      setV({
        id: Date.now(), edge: e, quip, flip: Math.random() < 0.5,
        x: e === 'top' || e === 'bottom' ? Math.round(along(0.15, 0.8) * W) : 0,
        y: e === 'left' || e === 'right' ? Math.round(along(0.25, 0.55) * H) : e === 'top' ? Math.round(top) : 0,
      });
    };
    const tryVisit = () => {
      const st = getState();
      const busy = document.hidden || !document.hasFocus() || st.dialog || st.exportOpen || st.source || playhead.get().playing || down.current;
      if (!catVisitsOn()) return schedule(60_000);
      if (busy) return schedule(30_000);
      start();
    };
    trigger = (e) => start(e);
    catBus.say = (q, important) => {
      if (!catVisitsOn()) return void (important && toast(q)); // cat off: only what matters, as a note
      forced = q;
      schedule(1200);
    };
    next.current = () => schedule((300 + Math.random() * 300) * 1000);
    schedule((90 + Math.random() * 90) * 1000);
    return () => {
      clearTimeout(timer.current);
      trigger = null;
      catBus.say = null;
      window.removeEventListener('pointerdown', pd, true);
      window.removeEventListener('pointerup', pu, true);
      window.removeEventListener('keydown', act, true);
      unPlay();
    };
  }, []);

  if (!v) return null;
  const end = () => {
    setV(null);
    next.current();
  };
  const onEnd = (e: React.AnimationEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.animationName === 'cat-hide') window.setTimeout(end, 2720); // 3 s from the click // the cat is gone, its last word stays a moment
    else if (/^cat-(peek|walk)$/.test(e.animationName)) end();
  };
  const shoo = () => setV((x) => (x && !x.shoo ? { ...x, shoo: pick(QUIPS.shoo), quip: undefined } : x));
  const text = v.shoo ?? v.quip;

  if (v.edge === 'walk') {
    return (
      <div className={`cat-walker ${v.flip ? 'rtl' : ''}`} key={v.id} onAnimationEnd={onEnd}>
        {v.quip && <CatBubble text={v.quip} className="walk-bubble" />}
        <PixelCat pose="walk" scale={PEEK_S} flip={v.flip} onClick={shoo} />
      </div>
    );
  }
  const s = catSprite('peek');
  const w = s.w * PEEK_S;
  const h = s.h * PEEK_S;
  const W = window.innerWidth;
  // the clip box: the sprite rises from its bottom edge, rotated so that edge sits on the window edge
  const box: React.CSSProperties =
    v.edge === 'bottom' ? { left: v.x, bottom: 0, width: w, height: h }
    : v.edge === 'top' ? { left: v.x, top: v.y, width: w, height: h, transform: 'rotate(180deg)' }
    : v.edge === 'left' ? { left: 0, top: v.y, width: w, height: h, transformOrigin: '0 0', transform: `rotate(90deg) translate(0, -${h}px)` }
    : { left: W - h, top: v.y, width: w, height: h, transformOrigin: '0 0', transform: `rotate(-90deg) translate(-${w}px, 0)` };
  const bub: React.CSSProperties =
    v.edge === 'bottom' ? { left: v.x + w / 2, bottom: h + 8, transform: 'translateX(-50%)' }
    : v.edge === 'top' ? { left: v.x + w / 2, top: v.y + h + 8, transform: 'translateX(-50%)' }
    : v.edge === 'left' ? { left: h + 8, top: v.y + w / 2, transform: 'translateY(-50%)' }
    : { right: h + 8, top: v.y + w / 2, transform: 'translateY(-50%)' };
  return (
    <>
      <div className="cat-visit" style={box} key={v.id}>
        <div className={`cat-rise ${v.shoo ? 'shoo' : ''}`} onAnimationEnd={onEnd}>
          <PixelCat pose="peek" scale={PEEK_S} blink flip={v.flip} onClick={shoo} title="The Editor's Cat (turn visits off in the Project panel)" />
        </div>
      </div>
      {text && <CatBubble key={text} text={text} className={`visit-bubble ${v.shoo ? 'quick' : ''}`} style={bub} />}
    </>
  );
}

/** Export: the cat walks along the progress bar and comments now and then. */
export function ExportCat({ p, stage }: { p: number; stage: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [n, setN] = useState(0);
  const [quip, setQuip] = useState(QUIPS.exportFirst);
  useEffect(() => setW(ref.current?.clientWidth ?? 0), []);
  useEffect(() => {
    const t = window.setInterval(() => setN((x) => x + 1), 7000);
    return () => clearInterval(t);
  }, []);
  const pRef = useRef(p);
  pRef.current = p;
  useEffect(() => {
    if (!n) return;
    setQuip((q) => {
      if (/loud/i.test(stage) && q !== QUIPS.loudness) return QUIPS.loudness;
      if (pRef.current > 0.75 && q !== QUIPS.exportLate) return QUIPS.exportLate;
      let next = q;
      while (next === q) next = pick(QUIPS.export);
      return next;
    });
  }, [n]);
  const catW = catSprite('walk1').w * 2;
  const x = Math.max(0, Math.min(1, p)) * Math.max(0, w - catW);
  return (
    <div className="export-cat" ref={ref}>
      <div className="export-cat-move" style={{ transform: `translateX(${x}px)` }}>
        <CatBubble key={quip} text={quip} className="export-bubble" style={{ transform: `translateX(${-Math.min(1, p) * 100}%)`, left: catW / 2 }} />
        <PixelCat pose="walk" scale={2} />
      </div>
    </div>
  );
}

/** The cat in the top bar: blinks now and then; a click repeats the last thing it said. */
export function BrandCat() {
  const [say, setSay] = useState<{ id: number; text: string } | null>(null);
  const t = useRef(0);
  useEffect(() => () => clearTimeout(t.current), []);
  const click = () => {
    const text = lastSaid || pick(QUIPS.idle);
    setSay({ id: Date.now(), text });
    clearTimeout(t.current);
    t.current = window.setTimeout(() => setSay(null), 3000);
  };
  return (
    <span className="brand-cat">
      <PixelCat pose="peek" scale={1.5} blink onClick={click} title="What did the cat say?" />
      {say && <span key={say.id} className="cat-bubble brand-bubble">{say.text}</span>}
    </span>
  );
}
