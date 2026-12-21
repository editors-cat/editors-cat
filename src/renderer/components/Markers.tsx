import { useState } from 'react';
import { toast, useStore } from '../lib/store';
import { fmtTime } from '../lib/timeline';
import { cycleMarkerColor, goToMarker, removeMarker, seekTimeline, setMarkerNote, TL } from '../lib/markers';
import { Icon } from './Icon';

/** Every marker in the project, by clip. Click to jump there in the source viewer; notes are editable. */
export function MarkersPanel() {
  const media = useStore((s) => s.project.media);
  const tlMarks = useStore((s) => s.project.markers) ?? [];
  const fps = useStore((s) => s.project.settings.fps);
  const source = useStore((s) => s.source);
  const [q, setQ] = useState('');
  const withMarks = media.filter((m) => m.markers?.length);
  // the clip open in the source viewer first, then by name
  const groups = [...withMarks].sort((a, b) => (a.id === source ? -1 : b.id === source ? 1 : a.name.localeCompare(b.name)));
  const total = withMarks.reduce((n, m) => n + m.markers!.length, 0) + tlMarks.length;
  const needle = q.trim().toLowerCase();

  const copyList = () => {
    const line = (k: { t: number; color?: string; note?: string }) => `  ${fmtTime(k.t, fps)}  ${k.color ?? 'red'}${k.note ? `  ${k.note}` : ''}`;
    const txt = [...(tlMarks.length ? [['Timeline', ...tlMarks.map(line)].join('\n')] : []), ...groups.map((m) => [m.name, ...m.markers!.map(line)].join('\n'))].join('\n\n');
    navigator.clipboard.writeText(txt).then(() => toast(`${total} markers copied. Paste them somewhere sensible.`));
  };

  if (!total)
    return (
      <div className="mk-empty">
        <Icon name="marker" size={22} />
        <div>No markers yet.</div>
        <div className="dim">On the timeline press <kbd>M</kbd>: the marker goes on the clip under the playhead (and shows in its source too). <kbd>⇧M</kbd> marks the timeline itself. <kbd>[</kbd> <kbd>]</kbd> jump between them.</div>
      </div>
    );

  return (
    <div className="mk-panel">
      <div className="mk-tools">
        <input type="search" placeholder={`Search ${total} markers…`} value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="ghost icon small" onClick={copyList} title="Copy the list (timecode, colour, note)"><Icon name="copy" size={13} /></button>
      </div>
      {(() => {
        // the timeline's own markers first: click the timecode to go there
        const list = tlMarks.filter((k) => !needle || (k.note ?? '').toLowerCase().includes(needle) || 'timeline'.includes(needle) || fmtTime(k.t, fps).includes(needle));
        if (!list.length) return null;
        return (
          <div className="mk-group open">
            <div className="mk-clip"><Icon name="marker" size={12} /><span>Timeline</span><span className="dim">{list.length}</span></div>
            {list.map((k) => (
              <div key={k.id} className={`mk-row mk-${k.color ?? 'red'}`}>
                <button className="mk-dot" onClick={() => cycleMarkerColor(TL, k.id)} title="Change colour" />
                <button className="mk-tc" onClick={() => seekTimeline(k.t)} title="Go there on the timeline">{fmtTime(k.t, fps)}</button>
                <NoteInput value={k.note ?? ''} onCommit={(v) => setMarkerNote(TL, k.id, v)} />
                <button className="ghost icon small mk-del" onClick={() => removeMarker(TL, k.id)} title="Remove marker"><Icon name="x" size={11} /></button>
              </div>
            ))}
          </div>
        );
      })()}
      {groups.map((m) => {
        const list = m.markers!.filter((k) => !needle || (k.note ?? '').toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle) || fmtTime(k.t, fps).includes(needle));
        if (!list.length) return null;
        return (
          <div key={m.id} className={`mk-group ${m.id === source ? 'open' : ''}`}>
            <div className="mk-clip" title={m.path}>
              <Icon name={m.kind === 'audio' ? 'music' : 'film'} size={12} />
              <span>{m.name}</span>
              <span className="dim">{list.length}</span>
            </div>
            {list.map((k) => (
              <div key={k.id} className={`mk-row mk-${k.color ?? 'red'}`}>
                <button className="mk-dot" onClick={() => cycleMarkerColor(m.id, k.id)} title="Change colour" />
                <button className="mk-tc" onClick={() => goToMarker(m.id, k.t)} title="Show in the source viewer">{fmtTime(k.t, fps)}</button>
                <NoteInput value={k.note ?? ''} onCommit={(v) => setMarkerNote(m.id, k.id, v)} />
                <button className="ghost icon small mk-del" onClick={() => removeMarker(m.id, k.id)} title="Remove marker"><Icon name="x" size={11} /></button>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function NoteInput({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  const [was, setWas] = useState(value);
  if (was !== value) {
    setWas(value);
    setV(value);
  }
  return (
    <input
      className="mk-note"
      value={v}
      placeholder="Add a note…"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onCommit(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setV(value);
          setTimeout(() => (e.target as HTMLInputElement).blur());
        }
      }}
    />
  );
}
