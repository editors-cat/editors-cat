/**
 * Dissolve looks: one set of rules, drawn twice — on the canvas in the preview (engine.ts) and with FFmpeg's
 * fast filters in the export (main/looks.ts: maps made here, scaled up and merged there).
 * Bands are in output pixels and the randomness is an integer hash, so both draw the same tears.
 *
 * q = progress 0 → 1 (outgoing A → incoming B); frame f of an N-frame dissolve is q = f / N.
 */
export type XfStyle = 'fade' | 'glitch';

export const XF_STYLES: { id: XfStyle; name: string; desc: string }[] = [
  { id: 'fade', name: 'Cross dissolve', desc: 'The classic. Polite, invisible.' },
  { id: 'glitch', name: 'Signal Loss', desc: 'Bands tear sideways and split colour, flicking between shots' },
];

/** Integer hash, exact in doubles (same result in the preview and the export). Returns 0 ≤ h < 1. */
export function xhash(i: number, j: number, s: number) {
  const a = (i * 374761 + j * 668265 + s) % 1000003;
  return ((a * a) % 1000003) / 1000003;
}

const tri = (q: number) => 1 - Math.abs(2 * q - 1);

/** Signal Loss: horizontal bands, re-rolled a few times a second. */
export const GL = {
  bands: 16,
  rolls: 14,
  amp: (q: number) => Math.pow(tri(q), 0.6),
  band: (j: number, q: number) => {
    const k = Math.floor(q * GL.rolls);
    const e = GL.amp(q);
    const on = xhash(j, k, 11) < 0.15 + 0.75 * e;
    return { on, dx: on ? (xhash(j, k, 23) - 0.5) * 0.3 * e : 0, split: on ? 0.02 * e : 0, b: xhash(j, k, 37) < q };
  },
};

/** A saved look this version knows (older projects may name looks that are gone): anything else plays as a cross dissolve. */
export const knownLook = (s: string | undefined): XfStyle => (s === 'glitch' ? 'glitch' : 'fade');
