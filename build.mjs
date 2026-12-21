import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const watch = process.argv.includes('--watch');
mkdirSync('dist', { recursive: true });

const common = { bundle: true, sourcemap: true, logLevel: 'info', minify: !watch, target: 'es2022' };

const configs = [
  { ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', platform: 'node', format: 'cjs',
    external: ['electron', 'ffmpeg-static', 'ffprobe-static'] },
  { ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload.js', platform: 'node', format: 'cjs',
    external: ['electron'] },
  { ...common, entryPoints: ['src/renderer/main.tsx'], outfile: 'dist/renderer.js', platform: 'browser', format: 'iife',
    jsx: 'automatic', define: { 'process.env.NODE_ENV': watch ? '"development"' : '"production"' } },
];

// index.html: the splash cat's walk frames are baked in as inline SVG, so it shows before any JS runs
const catMod = await esbuild.build({ entryPoints: ['src/renderer/lib/cat.ts'], bundle: true, format: 'esm', write: false, platform: 'neutral' });
const { catSvg } = await import('data:text/javascript;base64,' + Buffer.from(catMod.outputFiles[0].text).toString('base64'));
const frames = ['walk1', 'walk2', 'walk3', 'walk4'].map((p) => catSvg(p)).join('');
// boot.js: let the splash paint first, then load the (heavier) app
writeFileSync('dist/boot.js', "requestAnimationFrame(()=>setTimeout(()=>{const s=document.createElement('script');s.src='renderer.js';document.body.appendChild(s)},0));\n");
writeFileSync('dist/index.html', readFileSync('src/renderer/index.html', 'utf8').replace('<!--SPLASH-CAT-->', frames));
cpSync('src/renderer/styles.css', 'dist/styles.css');
cpSync('src/renderer/assets', 'dist/assets', { recursive: true });

if (watch) {
  for (const c of configs) (await esbuild.context(c)).watch();
} else {
  await Promise.all(configs.map((c) => esbuild.build(c)));
}
