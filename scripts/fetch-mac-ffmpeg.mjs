// Swaps the macOS ffmpeg/ffprobe from the npm packages for redistributable, native arm64 GPL builds.
// Why: ffmpeg-static's mac binary is built with --enable-nonfree (FFmpeg says: "not legally redistributable"),
// and ffprobe-static's "arm64" ffprobe is really x86_64 (needs Rosetta). Builds by Martin Riedl, FFmpeg 9.1 release.
//   node scripts/fetch-mac-ffmpeg.mjs     (runs as part of npm run dist:mac; skips once the swap is done)
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = 'https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1';
const targets = {
  ffmpeg: 'node_modules/ffmpeg-static/ffmpeg',
  ffprobe: 'node_modules/ffprobe-static/bin/darwin/arm64/ffprobe',
};
const stamp = 'node_modules/.editors-cat-mac-ffmpeg';
if (existsSync(stamp) && readFileSync(stamp, 'utf8') === BASE) process.exit(0);

const tmp = mkdtempSync(join(tmpdir(), 'ec-ffmpeg-'));
for (const [name, dest] of Object.entries(targets)) {
  const url = `${BASE}/${name}.zip`;
  console.log('downloading', url);
  const zip = Buffer.from(await (await fetch(url)).arrayBuffer());
  const want = (await (await fetch(`${url}.sha256`)).text()).trim().split(/\s+/)[0].toLowerCase();
  const got = createHash('sha256').update(zip).digest('hex');
  if (want !== got) throw new Error(`${name}: sha256 mismatch (${got} ≠ ${want})`);
  const z = join(tmp, `${name}.zip`);
  writeFileSync(z, zip);
  execFileSync('unzip', ['-o', '-q', z, '-d', tmp]);
  const bin = join(tmp, name);
  const info = execFileSync(bin, ['-hide_banner', '-L']).toString();
  if (/nonfree/i.test(info)) throw new Error(`${name}: nonfree build, refusing`);
  writeFileSync(dest, readFileSync(bin));
  chmodSync(dest, 0o755);
  console.log('wrote', dest);
}
writeFileSync(stamp, BASE);
