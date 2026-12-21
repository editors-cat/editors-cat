import { useEffect, useState, type ReactNode } from 'react';
import { api, toast, useStore } from '../lib/store';
import { buildReport, reportName } from '../lib/report';
import { totalDuration } from '../lib/timeline';
import {
  awardCtx, catMood, dayKey, getGlobal, type CatMood, getStats, seatedMin, setGlobal, setStats, sprintLeft, startSprint, stopSprint, streak, subscribeTracker, todayG, trackerLine,
} from '../lib/tracker';
import { Icon } from './Icon';
import { PixelCat } from './Cat';
import { AWARDS, getEarned, nextAward, type Award } from '../lib/awards';

/** 2h 05m · 37m · 0m */
export function fmtH(sec: number) {
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
const fmtClock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function parseClock(v: string): number | undefined {
  const p = v.trim().split(':').map(Number);
  if (!v.trim() || p.some((x) => Number.isNaN(x))) return undefined;
  return p.reduce((a, x) => a * 60 + x, 0);
}
const CURRENCIES = ['€', '$', '£', 'CZK', 'CHF'];
const money = (v: number, cur: string) => {
  const n = v >= 100 ? Math.round(v).toLocaleString() : v.toFixed(2);
  return cur.length === 1 ? `${cur}${n}` : `${n} ${cur}`;
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="row">
      <span className="row-label">{label}</span>
      <span className="row-ctl">{children}</span>
    </label>
  );
}

/** Number field that only commits on blur / Enter (no store writes while typing). */
function NumIn({ value, onCommit, placeholder, width = 64, step }: { value?: number; onCommit: (v?: number) => void; placeholder?: string; width?: number; step?: number }) {
  return (
    <input
      key={value ?? 'none'}
      type="number"
      min={0}
      step={step}
      defaultValue={value ?? ''}
      placeholder={placeholder}
      style={{ width }}
      onBlur={(e) => {
        const v = e.currentTarget.value === '' ? undefined : Math.max(0, Number(e.currentTarget.value));
        if (v !== value) onCommit(v);
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

function Ring({ frac, size = 58 }: { frac: number; size?: number }) {
  const r = size / 2 - 4;
  const c = 2 * Math.PI * r;
  const f = Math.max(0, Math.min(1, frac));
  return (
    <svg width={size} height={size} className={`ring ${frac >= 1 ? 'done' : ''}`}>
      <circle cx={size / 2} cy={size / 2} r={r} className="ring-bg" />
      <circle cx={size / 2} cy={size / 2} r={r} className="ring-fg" strokeDasharray={`${c * f} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  );
}

/** Last 14 days of work on this project. */
function Bars({ days }: { days: Record<string, number> }) {
  const list = Array.from({ length: 14 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (13 - i));
    const k = dayKey(d.getTime());
    return { k, v: days[k] ?? 0, d };
  });
  const max = Math.max(1800, ...list.map((x) => x.v));
  return (
    <div className="trk-bars">
      {list.map((x, i) => (
        <div key={x.k} className={`trk-bar ${i === 13 ? 'today' : ''}`} title={`${x.d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} · ${fmtH(x.v)}`}>
          <i style={{ height: `${Math.max(x.v ? 6 : 0, (x.v / max) * 100)}%` }} />
        </div>
      ))}
    </div>
  );
}

function deadlineNote(d: string) {
  const end = new Date(`${d}T23:59:59`).getTime();
  const days = Math.ceil((end - Date.now()) / 86_400_000) - 1;
  if (days > 1) return { t: `${days} days left`, cls: days <= 3 ? 'warn' : '' };
  if (days === 1) return { t: 'Due tomorrow', cls: 'warn' };
  if (days === 0) return { t: 'Due today. Breathe.', cls: 'warn' };
  return { t: `${-days} day${days === -1 ? '' : 's'} over. The client is typing…`, cls: 'over' };
}

export function TrackerPanel() {
  const [, setTick] = useState(0);
  useEffect(() => subscribeTracker(() => setTick((n) => n + 1)), []); // once a second, only while this panel is open
  const project = useStore((s) => s.project);
  const s = getStats();
  const g = getGlobal();
  const day = todayG();
  const left = sprintLeft();
  const len = totalDuration(project);
  const cur = s.cur ?? '€';
  const hours = s.active / 3600;
  const earned = s.rate ? hours * s.rate : 0;
  const focus = day.a + day.away > 0 ? Math.round((day.a / (day.a + day.away)) * 100) : null;
  const daysWorked = Object.values(s.days).filter((v) => v >= 60).length;
  const st = streak();
  const dl = s.deadline ? deadlineNote(s.deadline) : null;

  return (
    <>
      <TrackerCat />
      <div className="section trk-today">
        <div className="section-title">Today</div>
        <div className="trk-focus">
          <div className="trk-ring">
            <Ring frac={day.a / (g.goal * 60)} />
            <span>{Math.min(999, Math.round((day.a / (g.goal * 60)) * 100))}%</span>
          </div>
          <div className="trk-focus-txt">
            <b>{fmtH(day.a)}</b> <span className="dim">of {fmtH(g.goal * 60)} goal</span>
            <div className="trk-chips">
              {focus !== null && <span title="Work time vs. short drifts away (breaks over 20 min don't count against you)">{focus}% focus</span>}
              {st > 0 && <span title="Days in a row with 10+ minutes of work"><Icon name="flame" size={11} /> {st} day{st === 1 ? '' : 's'}</span>}
              {day.sprints > 0 && <span>{day.sprints} sprint{day.sprints === 1 ? '' : 's'}</span>}
            </div>
          </div>
        </div>
        <div className="trk-sprint">
          {left !== null ? (
            <>
              <span className="trk-sprint-clock"><span className="rec-dot" /> {fmtClock(left)}</span>
              <span className="dim">sprint</span>
              <button className="ghost small" onClick={stopSprint}>Stop</button>
            </>
          ) : (
            <>
              <button className="small" onClick={startSprint} title="A focused block of work; the cat checks in if you drift"><Icon name="clock" size={12} /> Start {g.sprint} min sprint</button>
              <span className="seg-mini">
                {[15, 25, 50].map((m) => <button key={m} className={g.sprint === m ? 'on' : ''} onClick={() => setGlobal({ sprint: m })}>{m}</button>)}
              </span>
            </>
          )}
        </div>
      </div>

      <div className="section">
        <div className="section-title">This project</div>
        <div className="trk-total">
          <b>{fmtH(s.active)}</b>
          <span className="dim">
            {s.first ? `since ${new Date(s.first).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} · ` : ''}
            {s.sessions || 1} session{s.sessions === 1 ? '' : 's'}
          </span>
        </div>
        <Bars days={s.days} />
        <div className="trk-tiles">
          <div title="Splits with the blade or S"><b>{s.cuts}</b><span>cuts</span></div>
          <div title="Every undoable change"><b>{s.edits}</b><span>edits</span></div>
          <div title="Material played in the monitors, at any speed"><b>{fmtH(s.played)}</b><span>watched</span></div>
          <div><b>{s.exports}</b><span>exports</span></div>
          <div><b>{s.saves}</b><span>saves</span></div>
          <div title="Average on the days you worked on it"><b>{fmtH(daysWorked ? s.active / daysWorked : 0)}</b><span>per day</span></div>
        </div>
        {s.fake?.runs ? (
          <div className="trk-fake" title="What the cat's Fake Cut did. Not counted above; the report can include it.">
            Fake Cuts: {s.fake.runs}× · {fmtH(s.fake.sec)} · {s.fake.cuts} cuts · {s.fake.edits} edits
          </div>
        ) : null}
      </div>

      <EditorsHealth />

      <div className="section">
        <div className="section-title">Goals</div>
        <Row label="Daily focus">
          <span className="pair"><NumIn value={g.goal} onCommit={(v) => setGlobal({ goal: Math.max(10, v ?? 120) })} step={15} /> <span className="dim">min</span></span>
        </Row>
        <Row label="Deadline">
          <span className="pair"><input type="date" value={s.deadline ?? ''} onChange={(e) => setStats({ deadline: e.target.value || undefined })} /></span>
        </Row>
        {dl && <div className={`trk-note ${dl.cls} trk-sub`}>{dl.t}</div>}
        <Row label="Cut length">
          <span className="pair">
            <input key={s.target ?? 'x'} style={{ width: 64 }} placeholder="m:ss" defaultValue={s.target ? fmtClock(s.target) : ''}
              onBlur={(e) => setStats({ target: parseClock(e.currentTarget.value) })} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
            <span className="dim">now {fmtClock(len)}</span>
          </span>
        </Row>
        {s.target ? (
          <div className="trk-len" title={`${fmtClock(len)} of ${fmtClock(s.target)}`}>
            <div className="trk-len-bar"><i className={len > s.target ? 'over' : ''} style={{ width: `${Math.min(100, (len / s.target) * 100)}%` }} /></div>
            <span className={len > s.target ? 'trk-note over' : 'dim'}>
              {len > s.target ? `${fmtClock(len - s.target)} over · time to kill a darling` : len >= s.target * 0.95 ? 'Right on length' : `${fmtClock(s.target - len)} to go`}
            </span>
          </div>
        ) : null}
      </div>

      <div className="section">
        <div className="section-title">Money</div>
        <Row label="Rate / hour">
          <span className="pair">
            <NumIn value={s.rate} onCommit={(v) => setStats({ rate: v || undefined })} placeholder="—" />
            <select value={cur} onChange={(e) => setStats({ cur: e.target.value })} style={{ width: 62 }}>
              {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </span>
        </Row>
        <Row label="Budget">
          <span className="pair"><NumIn value={s.budget} onCommit={(v) => setStats({ budget: v || undefined })} placeholder="optional" width={84} /></span>
        </Row>
        {(s.rate || s.budget) && (
          <div className="trk-money">
            {s.rate ? <div><b>{money(earned, cur)}</b><span className="dim"> earned · {hours.toFixed(1)} h × {money(s.rate, cur)}</span></div> : null}
            {s.budget ? (
              <>
                <div className="trk-len-bar"><i className={earned > s.budget ? 'over' : ''} style={{ width: `${Math.min(100, s.rate ? (earned / s.budget) * 100 : 0)}%` }} /></div>
                <div className="dim">
                  {s.rate ? `${Math.round((earned / s.budget) * 100)}% of ${money(s.budget, cur)} · ` : `${money(s.budget, cur)} fixed · `}
                  real rate {hours > 0.05 ? money(s.budget / hours, cur) : '—'}/h
                </div>
              </>
            ) : null}
          </div>
        )}
      </div>

      <ReportSection />

      <Awards />

    </>
  );
}

/** Editor's Health: the app keeps an eye on the person behind the timeline. */
function EditorsHealth() {
  const g = getGlobal();
  const m = seatedMin();
  const on = g.stand > 0;
  const note = !on
    ? 'Long edits are hard on backs and eyes. Let me nudge you to get up now and then.'
    : m < 25 ? 'You’re doing fine. I’ll tell you when it’s time to move.'
    : m < g.stand ? `${m} minutes in the chair. A stretch soon would be lovely.`
    : 'Time to stand up. Two minutes away from the desk and I’ll stop fussing.';
  return (
    <div className="section trk-health">
      <div className="section-title">Editor's Health</div>
      <div className="trk-health-note">{note}</div>
      <Row label="Stand up every">
        <span className="pair">
          <span className="seg-mini" title="After this long in the chair the cat asks you to get up. Two minutes away from the desk resets it.">
            {[0, 30, 45, 60, 90].map((x) => <button key={x} className={g.stand === x ? 'on' : ''} onClick={() => setGlobal({ stand: x })}>{x ? x : 'Off'}</button>)}
          </span>
          {on && <span className="dim">min</span>}
        </span>
      </Row>
      {on && (
        <div className="trk-len" title={`${m} of ${g.stand} minutes in the chair since your last pause`}>
          <div className="trk-len-bar"><i className={m >= g.stand ? 'over' : ''} style={{ width: `${Math.min(100, (m / g.stand) * 100)}%` }} /></div>
          <span className="dim">{m}′ seated</span>
        </div>
      )}
    </div>
  );
}

/** A tidy A4 PDF of the time spent on this project, for the client or the archive. */
function ReportSection() {
  const s = getStats();
  const [editor, setEditor] = useState(() => localStorage.getItem('report.editor') ?? '');
  const [money, setMoney] = useState(() => localStorage.getItem('report.money') !== '0');
  const [log, setLog] = useState(() => localStorage.getItem('report.log') !== '0');
  const [fake, setFake] = useState(() => localStorage.getItem('report.fake') === '1');
  const hasFake = !!(s.fake && (s.fake.sec >= 1 || s.fake.cuts));
  const reportSec = s.active + (hasFake && fake ? s.fake!.sec : 0);
  const [busy, setBusy] = useState(false);
  const hasMoney = !!(s.rate || s.budget);
  const save = async () => {
    setBusy(true);
    try {
      const html = buildReport({ editor: editor.trim(), client: s.client, money: hasMoney && money, log, fake: hasFake && fake });
      const file = await api.reportPdf(html, `${reportName()} — Work report`);
      if (file) {
        toast('Report saved. Very official.');
        api.openPath(file);
      }
    } catch (e) {
      toast(`Report failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="section">
      <div className="section-title">Report</div>
      <Row label="Editor">
        <input value={editor} placeholder="Your name" style={{ width: 150 }}
          onChange={(e) => { setEditor(e.target.value); localStorage.setItem('report.editor', e.target.value); }} />
      </Row>
      <Row label="Client">
        <input key={s.client ?? ''} defaultValue={s.client ?? ''} placeholder="optional" style={{ width: 150 }}
          onBlur={(e) => setStats({ client: e.currentTarget.value.trim() || undefined })} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      </Row>
      <div className="trk-rep-opts">
        <span className="trk-rep-inc">Include</span>
        <label title={hasMoney ? 'Hours × rate and budget' : 'Set a rate or budget under Money first'}>
          <input type="checkbox" checked={hasMoney && money} disabled={!hasMoney} onChange={(e) => { setMoney(e.target.checked); localStorage.setItem('report.money', e.target.checked ? '1' : '0'); }} /> Billing
        </label>
        <label title="A row for every day worked">
          <input type="checkbox" checked={log} onChange={(e) => { setLog(e.target.checked); localStorage.setItem('report.log', e.target.checked ? '1' : '0'); }} /> Daily log
        </label>
        <label title={hasFake ? `Count the cat's Fake Cuts as your work: ${fmtH(s.fake!.sec)}, ${s.fake!.cuts} cuts, ${s.fake!.edits} edits. We won't tell.` : 'No Fake Cuts on this project yet'}>
          <input type="checkbox" checked={hasFake && fake} disabled={!hasFake} onChange={(e) => { setFake(e.target.checked); localStorage.setItem('report.fake', e.target.checked ? '1' : '0'); }} /> Fake edits
        </label>
      </div>
      <button className="trk-rep-btn" disabled={busy || reportSec < 60} onClick={save} title={reportSec < 60 ? 'Work on it for a minute first. Reports need something to report.' : 'A4 PDF: time worked, days, activity'}>
        <Icon name="export" size={12} /> {busy ? 'Making PDF…' : 'Export PDF report…'}
      </button>
    </div>
  );
}

/** Awards: earned ones in colour, locked ones dim (secret ones stay a question mark). */
function Awards() {
  const [open, setOpen] = useState(() => localStorage.getItem('trk.awOpen') === '1');
  const earned = getEarned();
  const c = awardCtx();
  const got = AWARDS.filter((a) => earned[a.id]);
  const next = nextAward(c);
  const shown = AWARDS.filter((a) => !a.secret || earned[a.id]);
  const hidden = AWARDS.length - shown.length;
  const tip = (a: Award) => {
    const e = earned[a.id];
    if (!e) return `${a.name}\n${a.secret ? 'A secret. Keep editing.' : a.how}`;
    const when = new Date(e.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    return `${a.name}\n“${a.quip}”\n${a.how} · ${when}${e.p ? ` · ${e.p}` : ''}`;
  };
  return (
    <div className="section trk-awards">
      <button className="section-title trk-aw-head" onClick={() => { setOpen(!open); localStorage.setItem('trk.awOpen', open ? '0' : '1'); }}>
        <span>Awards</span>
        <span className="dim">{got.length} / {AWARDS.length}</span>
        <span className={`trk-aw-caret ${open ? 'open' : ''}`}>▸</span>
      </button>
      {next && (
        <div className="trk-aw-next" title={next.a.how}>
          <span className="trk-aw-badge locked">{next.a.g}</span>
          <div>
            <div><span className="dim">Next:</span> {next.a.name}</div>
            <div className="trk-len-bar"><i style={{ width: `${Math.min(100, (next.cur / next.need) * 100)}%` }} /></div>
          </div>
        </div>
      )}
      {open && (
        <div className="trk-aw-grid">
          {shown.map((a) => (
            <div key={a.id} className={`trk-aw ${earned[a.id] ? 'on' : ''}`} title={tip(a)}>
              <span className={`trk-aw-badge ${earned[a.id] ? '' : 'locked'}`}>{a.g}</span>
              <span className="trk-aw-txt">
                <span className="trk-aw-name">{a.name}</span>
                <span className="trk-aw-how">{earned[a.id] ? `“${a.quip}”` : a.how}</span>
              </span>
            </div>
          ))}
          {hidden > 0 && (
            <div className="trk-aw" title="Some awards are secret. Discretion is a virtue.">
              <span className="trk-aw-badge locked">?</span>
              <span className="trk-aw-txt"><span className="trk-aw-name">{hidden} secret ones</span><span className="trk-aw-how">Discretion is a virtue.</span></span>
            </div>
          )}
        </div>
      )}
      {!open && got.length > 0 && (
        <div className="trk-aw-strip">
          {got.slice(-8).map((a) => <span key={a.id} className="trk-aw-badge" title={tip(a)}>{a.g}</span>)}
        </div>
      )}
    </div>
  );
}

// ---------- the cat that keeps you company ----------
const MOOD_LINES: Record<CatMood, readonly string[]> = {
  walk: ['On patrol. All cuts accounted for.', 'Keeping pace with the edit. Roughly.', 'A brisk turn about the timeline.', 'Walking it off. The cut, I mean.', 'Supervising. From a respectful distance.'],
  sit: ['Having a little think. You too, I see.', 'Sitting. Pondering the pacing. Or tuna.', 'Paws together. Waiting politely.', 'Take your time. I have nine lives.', 'Contemplating the next cut. Or a nap.'],
  sleep: ['Zzz. Wake me at picture lock.', 'Just resting my eyes. Honestly.', 'Do not disturb. Unless it renders.', 'Dreaming of a locked cut.', 'Out cold. Like the client’s coffee.'],
  drowsy: ['Mm? Oh. You’re back.', 'Wasn’t asleep. Was reviewing. With my eyes shut.', 'Five more minutes…'],
  stretch: ['Right. Where were we? Ah. The edit.', 'Big stretch. Back to work, then.', 'Splendid. Shall we carry on?'],
};

function TrackerCat() {
  const { mood, since, slept } = catMood();
  const s = getStats();
  // one line per mood, changing every 40 s (not every second)
  const slot = Math.floor((Date.now() - since) / 40_000);
  let line = MOOD_LINES[mood][(slot + Math.floor(since / 1000)) % MOOD_LINES[mood].length];
  if (mood === 'walk' && slot % 2 === 1) line = trackerLine(s); // the project's own story, now and then
  if ((mood === 'drowsy' || mood === 'stretch') && slept >= 3600) line = `Slept ${Math.floor(slept / 3600)} h. Felt like a director’s cut.`;
  const walking = mood === 'walk';
  return (
    <div className={`trk-stage mood-${mood}`} title="The cat walks while you work, sits when you pause and naps when you’re away.">
      <div className={`trk-floor ${walking ? '' : 'still'}`}>
        <div className="trk-scene far" />
        <div className="trk-scene props" />
        <div className="trk-scene ground" />
        <div className="trk-cat">
          {mood === 'sleep' || mood === 'drowsy' ? (
            <PixelCat pose="sleep" scale={2} />
          ) : (
            <PixelCat pose={walking ? 'walk' : 'sit'} scale={2} blink={!walking} />
          )}
          {mood === 'sleep' && <span className="trk-zzz"><i>z</i><i>z</i><i>Z</i></span>}
        </div>
      </div>
      <div className="trk-cat-line">{line}</div>
    </div>
  );
}
