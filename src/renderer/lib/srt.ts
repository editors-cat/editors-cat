export interface Cue {
  start: number;
  end: number;
  text: string;
}

function ts(s: string): number {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/.exec(s.trim());
  if (!m) return NaN;
  return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

/** Parses SRT and WebVTT. */
export function parseSubtitles(src: string): Cue[] {
  const blocks = src.replace(/\r/g, '').replace(/^﻿/, '').split(/\n{2,}/);
  const cues: Cue[] = [];
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim() !== '');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, z] = lines[i].split('-->');
    const start = ts(a);
    const end = ts(z);
    if (!isFinite(start) || !isFinite(end) || end <= start) continue;
    const text = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').replace(/\{\\[^}]+\}/g, '').trim();
    if (text) cues.push({ start, end, text });
  }
  return cues;
}
