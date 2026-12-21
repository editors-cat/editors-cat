// Puts the Windows x64 ffmpeg.exe next to the macOS one in node_modules/ffmpeg-static, so a Windows build
// made on a Mac ships a working ffmpeg (ffprobe-static already carries every platform). Same release as the package.
//   node scripts/fetch-win-ffmpeg.mjs        (runs as part of npm run dist:win; skips if already there)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const dir = 'node_modules/ffmpeg-static';
const out = `${dir}/ffmpeg.exe`;
if (existsSync(out)) process.exit(0);
const tag = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'))['ffmpeg-static']['binary-release-tag'];
const url = `https://github.com/eugeneware/ffmpeg-static/releases/download/${tag}/ffmpeg-win32-x64.gz`;
console.log('downloading', url);
const res = await fetch(url);
if (!res.ok) throw new Error(`${res.status} ${url}`);
writeFileSync(out, gunzipSync(Buffer.from(await res.arrayBuffer())));
console.log('wrote', out);
