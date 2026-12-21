// Film grain plates shared by the preview (canvas tiles) and export (raw plates for ffmpeg).
//
// Approach (as in adptvgrnMod / GrainFactory-style graining): gaussian noise shaped to a grain
// size, blended over the picture in "overlay" mode with a mid-grey plate. Overlay leaves pure
// black and white untouched and puts the most grain in the mid-tones, like real film, and a new
// plate (+ random offset) every frame keeps the grain alive instead of looking like a dirty screen.

/** Grain std (8-bit levels) at amount = 1. */
export const GRAIN_STD = 40;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Gaussian sigma (px) of the grain for a frame of height `h`; `size` is the user control (1 = fine 35mm-like). */
export function grainSigma(size: number, h: number) {
  return 0.42 * size * (h / 1080);
}

/** Gaussian blur with wrap-around edges (so a tile repeats seamlessly). Returns a new array. Row-major loops only (cache friendly). */
function blurWrap(a: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma < 0.25) return a;
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= s;
  // horizontal
  const b = new Float32Array(w * h);
  const ix = new Int32Array(w + 2 * r);
  for (let i = 0; i < ix.length; i++) ix[i] = (((i - r) % w) + w) % w;
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let j = 0; j < k.length; j++) v += a[o + ix[x + j]] * k[j];
      b[o + x] = v;
    }
  }
  // vertical: accumulate whole source rows into the output row
  const c = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let j = 0; j < k.length; j++) {
      const src = ((((y + j - r) % h) + h) % h) * w;
      const kj = k[j];
      for (let x = 0; x < w; x++) c[o + x] += b[src + x] * kj;
    }
  }
  return c;
}

/** Zero-mean, unit-std grain field of w×h, seamless. */
export function grainField(w: number, h: number, sigma: number, seed: number): Float32Array {
  const rnd = mulberry32(seed * 7919 + 17);
  let a: Float32Array = new Float32Array(w * h);
  // sum of the 4 bytes of one xorshift draw ≈ gaussian (the blur makes it gaussian anyway): fast
  let x = (Math.floor(rnd() * 4294967295) | 1) >>> 0;
  for (let i = 0; i < a.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    a[i] = (x & 255) + ((x >>> 8) & 255) + ((x >>> 16) & 255) + ((x >>> 24) & 255);
  }
  a = blurWrap(a, w, h, sigma);
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i];
    sq += a[i] * a[i];
  }
  const mean = sum / a.length;
  const std = Math.sqrt(Math.max(1e-12, sq / a.length - mean * mean));
  for (let i = 0; i < a.length; i++) a[i] = (a[i] - mean) / std;
  return a;
}

/** 8-bit grey plate: 128 + grain·std, dithered. */
export function grainPlate(w: number, h: number, sigma: number, std: number, seed: number): Uint8Array {
  const g = grainField(w, h, sigma, seed);
  let x = (Math.floor(mulberry32(seed + 99991)() * 4294967295) | 1) >>> 0;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < g.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    const v = 128 + g[i] * std + (x & 1023) / 1024; // dithered
    out[i] = v < 0 ? 0 : v > 255 ? 255 : v; // Uint8Array truncates
  }
  return out;
}
