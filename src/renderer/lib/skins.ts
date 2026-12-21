/**
 * Interface skins. A skin is only a `data-skin` attribute on <html>; the colours live in styles.css
 * as CSS variables, so switching costs one style recalc and nothing while editing.
 */
export const SKINS = [
  { id: 'cat', name: "Editor's Cat", note: 'The default. Calm dark grey, blue accents.', sw: ['#16171a', '#2b3a66', '#6e8bff', '#4f9be8'] },
  { id: 'graphite', name: 'Graphite', note: 'Neutral grey with no colour cast. For grading and judging colour.', sw: ['#1e1e1e', '#4a4a4a', '#8fb3b3', '#6f7f7f'] },
  { id: 'composer', name: 'Composer Classic', note: 'A nod to the classic Media Composer look: grey windows, lavender segments, green timecode. Muscle memory not included.', sw: ['#5c5e63', '#a7a7dc', '#3d6fe0', '#9fd0a8'] },
  { id: 'pixel', name: 'Pixel Cat', note: 'Square corners, pixel shadows, cat orange. Same pro tools, more purr.', sw: ['#1c1530', '#4b3aa3', '#ff9e3d', '#2fb8a8'] },
] as const;

export type SkinId = (typeof SKINS)[number]['id'];

export function currentSkin(): SkinId {
  const s = localStorage.getItem('skin');
  return SKINS.some((k) => k.id === s) ? (s as SkinId) : 'cat';
}

export function applySkin(id: SkinId = currentSkin()) {
  localStorage.setItem('skin', id);
  if (id === 'cat') delete document.documentElement.dataset.skin;
  else document.documentElement.dataset.skin = id;
}
