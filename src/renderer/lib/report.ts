/**
 * Work report: a one-to-two page A4 PDF of the time spent on the open project.
 * Built here as a self-contained HTML document (inline CSS and SVG, no scripts),
 * printed to PDF by the main process.
 */
import { catSvg } from './cat';
import { getState } from './store';
import { totalDuration } from './timeline';
import { dayKey, getStats, withFake, type ProjectStats } from './tracker';

export interface ReportOptions {
  editor: string;
  client?: string;
  /** hours × rate, budget */
  money: boolean;
  /** table of every day worked */
  log: boolean;
  /** count the cat's Fake Cuts as work */
  fake?: boolean;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const LOCALE = 'en-GB';
const dateLong = (t: number) => new Date(t).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' });
const dateShort = (k: string) => new Date(`${k}T12:00:00`).toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
/** 12 h 05 min */
const hm = (sec: number) => {
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
};
/** 1:02:05 or 4:05 */
const clock = (sec: number) => {
  const s = Math.round(sec);
  const p = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`;
};
const money = (v: number, cur: string) => {
  const n = v.toLocaleString(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return cur.length === 1 ? `${cur}${n}` : `${n} ${cur}`;
};
const fpsTxt = (f: number) => `${+f.toFixed(3)} fps`;

/** Bars per day across the whole period (per week once it gets long). */
function chart(days: Record<string, number>, from: string, to: string) {
  const start = new Date(`${from}T12:00:00`);
  const end = new Date(`${to}T12:00:00`);
  const span = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  const weekly = span > 42;
  const buckets: { label: string; v: number; sub?: string }[] = [];
  if (!weekly) {
    for (let i = 0; i < Math.max(span, 7); i++) {
      const d = new Date(start);
      d.setDate(d.getDate() + i);
      const k = dayKey(d.getTime());
      buckets.push({ label: String(d.getDate()), sub: d.getDate() === 1 || i === 0 ? d.toLocaleDateString(LOCALE, { month: 'short' }) : undefined, v: days[k] ?? 0 });
    }
  } else {
    const d = new Date(start);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
    while (d <= end) {
      let v = 0;
      for (let i = 0; i < 7; i++) {
        const x = new Date(d);
        x.setDate(x.getDate() + i);
        v += days[dayKey(x.getTime())] ?? 0;
      }
      buckets.push({ label: d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' }), v });
      d.setDate(d.getDate() + 7);
    }
  }
  const W = 640, H = 150, top = 14, base = H - 26;
  const max = Math.max(...buckets.map((b) => b.v), 3600);
  const stepH = max > 12 * 3600 ? 4 * 3600 : max > 5 * 3600 ? 2 * 3600 : 3600;
  const ceil = Math.ceil(max / stepH) * stepH;
  const n = buckets.length;
  const slot = W / n;
  const bw = Math.max(2, Math.min(26, slot * 0.62));
  const y = (v: number) => base - (v / ceil) * (base - top);
  let g = '';
  for (let v = 0; v <= ceil; v += stepH) {
    g += `<line x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="${v ? 'grid' : 'axis'}"/>`;
    if (v) g += `<text x="${W}" y="${y(v) - 4}" class="tick" text-anchor="end">${v / 3600} h</text>`;
  }
  const every = Math.ceil(n / (weekly ? 10 : 16));
  buckets.forEach((b, i) => {
    const x = i * slot + (slot - bw) / 2;
    if (b.v > 0) g += `<rect x="${x.toFixed(1)}" y="${y(b.v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(base - y(b.v)).toFixed(1)}" rx="1.5" class="bar"/>`;
    if (i % every === 0) g += `<text x="${(x + bw / 2).toFixed(1)}" y="${base + 13}" class="tick" text-anchor="middle">${esc(b.label)}</text>`;
    if (b.sub && !weekly) g += `<text x="${(x + bw / 2).toFixed(1)}" y="${base + 24}" class="tick sub" text-anchor="middle">${esc(b.sub)}</text>`;
  });
  return { svg: `<svg viewBox="0 0 ${W} ${H}" class="chart" preserveAspectRatio="none">${g}</svg>`, weekly };
}

export function reportName() {
  const p = getState().projectPath;
  return p ? p.split(/[\\/]/).pop()!.replace(/\.mep$/i, '') : 'Untitled project';
}

export function buildReport(o: ReportOptions, raw: ProjectStats = getStats()): string {
  const s = o.fake ? withFake(raw) : raw;
  const st = getState();
  const proj = st.project;
  const name = reportName();
  const now = Date.now();
  const worked = Object.entries(s.days).filter(([, v]) => v >= 60).sort(([a], [b]) => a.localeCompare(b));
  const first = worked[0]?.[0] ?? dayKey(s.first ?? now);
  const last = worked[worked.length - 1]?.[0] ?? dayKey(s.last ?? now);
  const len = totalDuration(proj);
  const hours = s.active / 3600;
  const cur = s.cur ?? '€';
  const { svg, weekly } = chart(s.days, first, last);
  const longest = worked.reduce((m, [, v]) => Math.max(m, v), 0);
  const perDay = worked.length ? s.active / worked.length : 0;
  const period = first === last ? dateLong(new Date(`${first}T12:00:00`).getTime()) : `${dateLong(new Date(`${first}T12:00:00`).getTime())} – ${dateLong(new Date(`${last}T12:00:00`).getTime())}`;
  const ref = `EC-${dayKey(now).replace(/-/g, '')}-${Math.abs([...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)).toString(36).slice(0, 4).toUpperCase()}`;
  const showMoney = o.money && (s.rate || s.budget);
  const earned = s.rate ? hours * s.rate : 0;

  const fig = (label: string, value: string, note = '') => `<div class="fig"><div class="fig-l">${label}</div><div class="fig-v">${value}</div>${note ? `<div class="fig-n">${note}</div>` : ''}</div>`;
  const kv = (k: string, v: string) => `<div class="kv"><span>${k}</span><b>${v}</b></div>`;

  const rows = worked.map(([k, v]) => `<tr><td>${dateShort(k)}</td><td class="num">${hm(v)}</td><td class="num">${(v / 3600).toFixed(2)}</td><td class="share"><i style="width:${((v / Math.max(1, longest)) * 100).toFixed(1)}%"></i></td></tr>`).join('');

  const moneyBlock = showMoney ? `
    <section class="block">
      <h2>Billing</h2>
      <table class="bill">
        ${s.rate ? `<tr><td>Editing time</td><td class="num">${hours.toFixed(2)} h</td><td class="num">× ${money(s.rate, cur)}</td><td class="num strong">${money(earned, cur)}</td></tr>` : ''}
        ${s.budget ? `<tr><td>Agreed budget</td><td></td><td></td><td class="num">${money(s.budget, cur)}</td></tr>` : ''}
        ${s.budget && s.rate ? `<tr><td>Budget used</td><td></td><td></td><td class="num">${Math.round((earned / s.budget) * 100)} %</td></tr>` : ''}
        ${s.budget && hours > 0.05 ? `<tr><td>Effective hourly rate</td><td></td><td></td><td class="num">${money(s.budget / hours, cur)}</td></tr>` : ''}
      </table>
    </section>` : '';

  const cat = catSvg('sitside', 'mark');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(name)} — Work report</title>
<style>
@page { size: A4; margin: 15mm 0 13mm; }
* { box-sizing: border-box; margin: 0; padding: 0; }
:root { --ink: #16161a; --ink2: #4a4a52; --ink3: #8a8a93; --line: #e4e3df; --soft: #f5f4f1; --acc: #e8893a; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: "Helvetica Neue", "Inter", "Segoe UI", Arial, sans-serif; color: var(--ink); font-size: 9.5pt; line-height: 1.45; font-variant-numeric: tabular-nums; }
.page { width: 210mm; min-height: 268mm; padding: 1mm 17mm 0; position: relative; display: flex; flex-direction: column; }
.page + .page { break-before: page; }
.run { display: flex; justify-content: space-between; font-size: 7.5pt; color: var(--ink3); padding-bottom: 3mm; border-bottom: 1px solid var(--line); margin-bottom: 7mm; }
.run b { color: var(--ink); font-weight: 600; }
thead { display: table-header-group; }
.top { display: flex; justify-content: space-between; align-items: flex-start; padding-bottom: 6mm; }
.brand { display: flex; align-items: center; gap: 8px; font-size: 8pt; letter-spacing: .14em; text-transform: uppercase; color: var(--ink2); font-weight: 600; }
.brand svg.mark { width: 34px; height: auto; display: block; }
.doc { text-align: right; font-size: 8pt; color: var(--ink3); line-height: 1.6; }
.doc b { color: var(--ink); font-weight: 600; letter-spacing: .1em; text-transform: uppercase; font-size: 7.5pt; display: block; margin-bottom: 1px; }
.rule { height: 2px; background: var(--ink); }
.rule.acc { background: linear-gradient(90deg, var(--acc) 0 22mm, var(--ink) 22mm); }
.title { padding: 7mm 0 5.5mm; }
.eyebrow { font-size: 7.5pt; letter-spacing: .18em; text-transform: uppercase; color: var(--ink3); font-weight: 600; margin-bottom: 3mm; }
h1 { font-size: 25pt; line-height: 1.1; font-weight: 700; letter-spacing: -.02em; }
.sub { margin-top: 2.5mm; color: var(--ink2); font-size: 10pt; }
.meta { display: grid; grid-template-columns: repeat(4, 1fr); border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
.meta div { padding: 3.2mm 0; }
.meta div + div { padding-left: 4mm; border-left: 1px solid var(--line); }
.meta span { display: block; font-size: 7pt; letter-spacing: .14em; text-transform: uppercase; color: var(--ink3); margin-bottom: 1mm; font-weight: 600; }
.meta b { font-weight: 600; font-size: 9.5pt; }
.figs { display: grid; grid-template-columns: 1.3fr .8fr .8fr 1.25fr; gap: 0; margin: 7mm 0 1mm; }
.fig { padding-right: 4mm; }
.fig + .fig { padding-left: 4mm; border-left: 1px solid var(--line); }
.fig-l { font-size: 7pt; letter-spacing: .14em; text-transform: uppercase; color: var(--ink3); font-weight: 600; }
.fig-v { white-space: nowrap; font-size: 19pt; font-weight: 300; letter-spacing: -.02em; line-height: 1.15; margin-top: 1.5mm; }
.fig:first-child .fig-v { font-weight: 600; }
.fig-n { font-size: 8pt; color: var(--ink2); margin-top: .5mm; }
.block { margin-top: 6.5mm; break-inside: avoid; }
h2 { font-size: 7.5pt; letter-spacing: .18em; text-transform: uppercase; color: var(--ink); font-weight: 700; padding-bottom: 2.2mm; border-bottom: 1px solid var(--ink); margin-bottom: 3.5mm; display: flex; justify-content: space-between; }
h2 small { font-size: 7pt; letter-spacing: .08em; color: var(--ink3); font-weight: 500; text-transform: none; }
.chart { width: 100%; height: 38mm; display: block; overflow: visible; }
.chart .bar { fill: var(--ink); }
.chart .grid { stroke: var(--line); stroke-width: .6; }
.chart .axis { stroke: var(--ink); stroke-width: .8; }
.chart .tick { font-size: 7.5px; fill: var(--ink3); font-family: inherit; }
.chart .tick.sub { fill: var(--ink2); font-weight: 600; }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 10mm; }
.kv { display: flex; justify-content: space-between; padding: 1.6mm 0; border-bottom: 1px solid var(--line); }
.kv span { color: var(--ink2); }
.kv b { font-weight: 600; }
table { width: 100%; border-collapse: collapse; }
td, th { padding: 1.7mm 0; border-bottom: 1px solid var(--line); text-align: left; vertical-align: middle; }
th { font-size: 7pt; letter-spacing: .14em; text-transform: uppercase; color: var(--ink3); font-weight: 600; }
.num { text-align: right; white-space: nowrap; }
td.num + td.num, th.num + th.num { padding-left: 6mm; }
.share { width: 34%; padding-left: 7mm; }
.share i { display: block; height: 4px; background: var(--ink); border-radius: 2px; }
tr { break-inside: avoid; }
tfoot td { border-top: 1px solid var(--ink); border-bottom: none; font-weight: 700; padding-top: 2.4mm; }
.bill td { padding: 1.7mm 0; }
.bill td.num { width: 22%; }
.bill .strong { font-weight: 700; font-size: 11pt; }
.spacer { flex: 1; min-height: 8mm; }
.sign { display: grid; grid-template-columns: 1fr 1fr; gap: 14mm; margin-top: 10mm; break-inside: avoid; }
.sign div { border-top: 1px solid var(--ink); padding-top: 2mm; font-size: 8pt; color: var(--ink2); }
.sign b { display: block; color: var(--ink); font-size: 9.5pt; font-weight: 600; }
.foot { margin-top: 8mm; padding-top: 3mm; border-top: 1px solid var(--line); display: flex; justify-content: space-between; gap: 10mm; font-size: 7pt; color: var(--ink3); line-height: 1.5; }
.foot p { max-width: 128mm; }
</style></head><body><div class="page">
  <header class="top">
    <div class="brand">${cat}<span>Editor's Cat</span></div>
    <div class="doc"><b>Work report</b>${esc(ref)}<br>${dateLong(now)}</div>
  </header>
  <div class="rule acc"></div>

  <section class="title">
    <div class="eyebrow">Post-production · Editing</div>
    <h1>${esc(name)}</h1>
    <div class="sub">${esc(period)}</div>
  </section>

  <div class="meta">
    <div><span>Editor</span><b>${esc(o.editor || '—')}</b></div>
    <div><span>Client</span><b>${esc(o.client || '—')}</b></div>
    <div><span>Format</span><b>${proj.settings.width} × ${proj.settings.height} · ${fpsTxt(proj.settings.fps)}</b></div>
    <div><span>Cut length</span><b>${clock(len)}${s.target ? ` <small style="color:var(--ink3);font-weight:500">/ ${clock(s.target)}</small>` : ''}</b></div>
  </div>

  <div class="figs">
    ${fig('Time worked', hm(s.active), `${hours.toFixed(2)} hours`)}
    ${fig('Working days', String(worked.length || (s.active ? 1 : 0)), perDay ? `${hm(perDay)} per day` : '')}
    ${fig('Sessions', String(Math.max(1, s.sessions)), '')}
    ${fig('Material reviewed', hm(s.played), 'played in the monitors')}
  </div>

  <section class="block">
    <h2>Time by ${weekly ? 'week' : 'day'}<small>hours of active editing</small></h2>
    ${svg}
  </section>

  <section class="block cols">
    <div>
      <h2>Activity</h2>
      ${kv('Cuts', s.cuts.toLocaleString(LOCALE))}
      ${kv('Edits (all changes)', s.edits.toLocaleString(LOCALE))}
      ${kv('Exports', String(s.exports))}
      ${kv('Saves', String(s.saves))}
    </div>
    <div>
      <h2>Schedule</h2>
      ${kv('First day', dateShort(first))}
      ${kv('Last day', dateShort(last))}
      ${kv('Longest day', longest ? hm(longest) : '—')}
      ${kv('Deadline', s.deadline ? dateShort(s.deadline) : '—')}
    </div>
  </section>

  ${moneyBlock}

  ${o.log && worked.length ? `</div><div class="page">
  <div class="run"><span><b>${esc(name)}</b> · Work report</span><span>${esc(ref)}</span></div>
  <section class="block" style="break-inside:auto;margin-top:0">
    <h2>Daily log<small>${worked.length} day${worked.length === 1 ? '' : 's'}</small></h2>
    <table>
      <thead><tr><th>Date</th><th class="num">Time</th><th class="num">Hours</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td>Total</td><td class="num">${hm(s.active)}</td><td class="num">${hours.toFixed(2)}</td><td></td></tr></tfoot>
    </table>
  </section>` : ''}

  <div class="spacer"></div>
  <div class="sign">
    <div><b>${esc(o.editor || ' ')}</b>Editor</div>
    <div><b>${esc(o.client || ' ')}</b>${o.client ? 'Client' : 'Approved by'}</div>
  </div>
  <footer class="foot">
    <p>Time is measured automatically while the project is open: editing input and playback count as work; idle stretches over 90 seconds are left out. Figures cover this project only.</p>
    <span>Editor's Cat · ${dateLong(now)}</span>
  </footer>
</div></body></html>`;
}
