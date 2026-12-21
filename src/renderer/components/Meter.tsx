import { useEffect, useRef, useState } from 'react';
import { engine } from '../lib/engine';
import { Icon } from './Icon';

const MIN_DB = -60;
const TICKS = [0, -6, -12, -18, -24, -36, -48];
const toDb = (v: number) => (v > 1e-6 ? 20 * Math.log10(v) : -Infinity);

/**
 * Stereo level meter of the preview mix (dBFS): bar = peak with fast attack / slow release,
 * thin line = held peak, number on top = loudest peak since the last reset (click to reset).
 */
export function Meter() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [scope, setScope] = useState(false);
  const maxRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const cv = ref.current!;
    const ctx = cv.getContext('2d')!;
    const level = [MIN_DB, MIN_DB];
    const hold = [MIN_DB, MIN_DB];
    const holdT = [0, 0];
    let max = -Infinity;
    let raf = 0;
    let last = performance.now();
    const reset = () => {
      max = -Infinity;
      if (maxRef.current) maxRef.current.textContent = '–∞';
    };
    maxRef.current!.onclick = reset;

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const dpr = window.devicePixelRatio || 1;
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      const lv = engine.levels();
      for (let ch = 0; ch < 2; ch++) {
        const db = Math.max(MIN_DB, lv ? toDb(lv.peak[ch]) : MIN_DB);
        level[ch] = db > level[ch] ? db : Math.max(MIN_DB, level[ch] - 26 * dt); // ~26 dB/s fall
        if (db >= hold[ch] || now - holdT[ch] > 1500) {
          hold[ch] = db >= hold[ch] ? db : Math.max(MIN_DB, hold[ch] - 20 * dt);
          if (db >= hold[ch]) holdT[ch] = now;
        }
        if (lv && db > max) {
          max = db;
          if (maxRef.current) {
            maxRef.current.textContent = max >= -0.05 ? 'CLIP' : max.toFixed(1);
            maxRef.current.classList.toggle('clip', max >= -0.05);
            maxRef.current.classList.toggle('hot', max > -6 && max < -0.05);
          }
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const y = (db: number) => Math.round((1 - (db - MIN_DB) / -MIN_DB) * h);
      const barW = 7;
      const xs = [w - 2 * barW - 4, w - barW - 2];
      // scale
      ctx.font = '9px -apple-system, system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const t of TICKS) {
        const yy = Math.max(5, Math.min(h - 5, y(t)));
        ctx.fillStyle = 'rgba(255,255,255,0.38)';
        ctx.fillText(String(-t || 0), xs[0] - 4, yy);
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.fillRect(xs[0], y(t), barW * 2 + 2, 1);
      }
      for (let ch = 0; ch < 2; ch++) {
        const x = xs[ch];
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(x, 0, barW, h);
        const top = y(level[ch]);
        // green up to -12, yellow to -6, orange to -1, red above
        const seg = (from: number, to: number, color: string) => {
          const a = Math.max(top, y(to));
          const b = y(from);
          if (b > a) {
            ctx.fillStyle = color;
            ctx.fillRect(x, a, barW, b - a);
          }
        };
        seg(MIN_DB, -12, '#3ecf6e');
        seg(-12, -6, '#d8d23a');
        seg(-6, -1, '#f0952e');
        seg(-1, 0, '#ff4b4b');
        if (hold[ch] > MIN_DB + 0.5) {
          ctx.fillStyle = hold[ch] > -1 ? '#ff4b4b' : 'rgba(255,255,255,0.85)';
          ctx.fillRect(x, y(hold[ch]), barW, 2);
        }
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="meter" title="Preview level (dBFS, peak). Click the bars for the stereo scope, the number to reset the max. Keep peaks below −1 dB.">
      <button className="meter-max" ref={maxRef}>–∞</button>
      <canvas ref={ref} onClick={() => setScope((s) => !s)} style={{ cursor: 'pointer' }} />
      {scope && <StereoScope onClose={() => setScope(false)} />}
      <div className="meter-lr"><span>L</span><span>R</span></div>
    </div>
  );
}

/**
 * Stereo scope (goniometer) of the preview mix, shown only when asked for (click the meter).
 * Vertical line = mono, a line leaning left/right = sound on one side only, a cloud = real stereo,
 * a horizontal line = out of phase. Below: correlation (−1 … +1) and left/right balance.
 */
function StereoScope({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const corrRef = useRef<HTMLDivElement>(null);
  const balRef = useRef<HTMLDivElement>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const cv = ref.current!;
    const ctx = cv.getContext('2d')!;
    const S = 180;
    const dpr = window.devicePixelRatio || 1;
    cv.width = S * dpr;
    cv.height = S * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let raf = 0;
    let corr = 1;
    let bal = 0;
    const grid = () => {
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(S / 2, 6); ctx.lineTo(S / 2, S - 6); // M (mono)
      ctx.moveTo(6, S / 2); ctx.lineTo(S - 6, S / 2); // S
      ctx.moveTo(18, 18); ctx.lineTo(S - 18, S - 18); // L
      ctx.moveTo(S - 18, 18); ctx.lineTo(18, S - 18); // R
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.font = '9px -apple-system, system-ui, sans-serif';
      ctx.fillText('L', 14, 14);
      ctx.fillText('R', S - 20, 14);
      ctx.fillText('M', S / 2 + 4, 12);
    };
    const draw = () => {
      raf = requestAnimationFrame(draw);
      ctx.fillStyle = 'rgba(14,15,18,0.35)'; // trails
      ctx.fillRect(0, 0, S, S);
      grid();
      const d = engine.stereo();
      if (!d) {
        if (noteRef.current) noteRef.current.textContent = 'Play to see the stereo image';
        return;
      }
      const [L, R] = d;
      let lr = 0, ll = 0, rr = 0, peak = 0;
      for (let i = 0; i < L.length; i++) {
        lr += L[i] * R[i];
        ll += L[i] * L[i];
        rr += R[i] * R[i];
        peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
      }
      // auto gain so quiet passages are still visible
      const g = (S / 2 - 10) / Math.max(0.08, peak * 1.05) / Math.SQRT2;
      ctx.fillStyle = 'rgba(110,230,160,0.85)';
      for (let i = 0; i < L.length; i += 2) {
        const x = S / 2 + (R[i] - L[i]) * g;
        const y = S / 2 - (L[i] + R[i]) * g;
        ctx.fillRect(x, y, 1.2, 1.2);
      }
      const silent = ll + rr < 1e-6;
      // one side (almost) silent: no phase relation to speak of
      const c = silent ? corr : Math.min(ll, rr) < 1e-3 * Math.max(ll, rr) ? 0 : lr / Math.sqrt(ll * rr);
      corr += (c - corr) * 0.15;
      const b = silent ? 0 : (Math.sqrt(rr) - Math.sqrt(ll)) / (Math.sqrt(rr) + Math.sqrt(ll) + 1e-9);
      bal += (b - bal) * 0.15;
      if (corrRef.current) {
        corrRef.current.style.left = `${((corr + 1) / 2) * 100}%`;
        corrRef.current.style.background = corr < 0 ? '#ff5b5b' : corr > 0.95 ? '#d8d23a' : '#3ecf6e';
      }
      if (balRef.current) balRef.current.style.left = `${((bal + 1) / 2) * 100}%`;
      if (noteRef.current)
        noteRef.current.textContent = silent ? 'Silence'
          : Math.abs(bal) > 0.6 ? `Mostly ${bal < 0 ? 'left' : 'right'} side`
          : corr < -0.2 ? 'Out of phase! Check the mono mix'
          : corr > 0.97 ? 'Mono (same on both sides)'
          : 'Stereo';
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="stereo-scope" onClick={(e) => e.stopPropagation()}>
      <div className="scope-head">
        <span>Stereo</span>
        <button className="ghost icon small" onClick={onClose} title="Close"><Icon name="x" size={12} /></button>
      </div>
      <canvas ref={ref} style={{ width: 180, height: 180 }} />
      <div className="scope-row"><span>−1</span><div className="scope-bar"><i ref={corrRef} /></div><span>+1</span></div>
      <div className="scope-row"><span>L</span><div className="scope-bar"><i ref={balRef} /></div><span>R</span></div>
      <div className="scope-note" ref={noteRef} />
    </div>
  );
}
