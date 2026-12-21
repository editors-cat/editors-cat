/**
 * Minimal writer for Microsoft Compound File Binary (structured storage), version 4 with 4096-byte sectors —
 * the container AAF files use. Write-only, built for one pass: the whole tree is laid out first, then written
 * sequentially (big streams are copied from files on disk, so essence never has to sit in memory).
 */
import { closeSync, openSync, readSync, writeSync } from 'node:fs';

const SECTOR = 4096;
const MINI = 64;
const CUTOFF = 4096;
const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
const NOSTREAM = 0xffffffff;
const PER_FAT = SECTOR / 4;

/** Part of a stream's content: bytes in memory or a whole file on disk. */
export type Part = Buffer | { file: string; size: number };

export interface CfbStream {
  kind: 'stream';
  name: string;
  parts: Part[];
}
export interface CfbStorage {
  kind: 'storage';
  name: string;
  clsid?: Buffer; // 16 bytes
  children: CfbNode[];
}
export type CfbNode = CfbStream | CfbStorage;

const partSize = (p: Part) => (Buffer.isBuffer(p) ? p.length : p.size);
const streamSize = (s: CfbStream) => s.parts.reduce((a, p) => a + partSize(p), 0);

/** CFB sibling order: shorter names first, then by upper-cased UTF-16 code units. */
function cmpName(a: string, b: string) {
  if (a.length !== b.length) return a.length - b.length;
  const A = a.toUpperCase();
  const B = b.toUpperCase();
  for (let i = 0; i < A.length; i++) {
    const d = A.charCodeAt(i) - B.charCodeAt(i);
    if (d) return d;
  }
  return 0;
}

interface Dir {
  node: CfbNode | null; // null = root
  name: string;
  type: number; // 1 storage, 2 stream, 5 root
  clsid?: Buffer;
  left: number;
  right: number;
  child: number;
  black: boolean;
  start: number;
  size: number;
}

export function writeCfb(outPath: string, root: CfbStorage, headerClsid: Buffer) {
  // directory entries, children of each storage as a balanced red-black tree
  const dirs: Dir[] = [];
  const add = (node: CfbNode | null, name: string, type: number, clsid?: Buffer) => {
    dirs.push({ node, name, type, clsid, left: NOSTREAM, right: NOSTREAM, child: NOSTREAM, black: true, start: ENDOFCHAIN, size: 0 });
    return dirs.length - 1;
  };
  const visit = (st: CfbStorage, id: number) => {
    const kids = [...st.children].sort((a, b) => cmpName(a.name, b.name));
    const ids = kids.map((k) => (k.kind === 'storage' ? add(k, k.name, 1, k.clsid) : add(k, k.name, 2)));
    // depth of each node in the middle-split tree, to colour the deepest level red when it is not full
    const depth = new Map<number, number>();
    let maxDepth = 0;
    const build = (lo: number, hi: number, d: number): number => {
      if (lo > hi) return NOSTREAM;
      const mid = (lo + hi) >> 1;
      const me = ids[mid];
      depth.set(me, d);
      maxDepth = Math.max(maxDepth, d);
      dirs[me].left = build(lo, mid - 1, d + 1);
      dirs[me].right = build(mid + 1, hi, d + 1);
      return me;
    };
    dirs[id].child = build(0, ids.length - 1, 0);
    const full = ids.length === (1 << (maxDepth + 1)) - 1;
    if (!full && maxDepth > 0) for (const k of ids) if (depth.get(k) === maxDepth) dirs[k].black = false;
    kids.forEach((k, i) => {
      if (k.kind === 'storage') visit(k, ids[i]);
    });
  };
  add(null, 'Root Entry', 5, root.clsid);
  visit(root, 0);

  // sector layout: big streams, mini stream, directory, mini FAT, FAT, DIFAT
  const fat: number[] = [];
  const chain = (n: number) => {
    const s = fat.length;
    for (let i = 0; i < n; i++) fat.push(i === n - 1 ? ENDOFCHAIN : s + i + 1);
    return n ? s : ENDOFCHAIN;
  };
  const minifat: number[] = [];
  const smalls: { d: Dir; s: CfbStream }[] = [];
  const bigs: { d: Dir; s: CfbStream }[] = [];
  for (const d of dirs) {
    if (d.node?.kind !== 'stream') continue;
    d.size = streamSize(d.node);
    if (d.size >= CUTOFF) bigs.push({ d, s: d.node });
    else if (d.size > 0) smalls.push({ d, s: d.node });
  }
  for (const b of bigs) b.d.start = chain(Math.ceil(b.d.size / SECTOR));
  for (const m of smalls) {
    const n = Math.ceil(m.d.size / MINI);
    m.d.start = minifat.length;
    for (let i = 0; i < n; i++) minifat.push(i === n - 1 ? ENDOFCHAIN : m.d.start + i + 1);
  }
  const miniBytes = minifat.length * MINI;
  dirs[0].size = miniBytes;
  dirs[0].start = chain(Math.ceil(miniBytes / SECTOR));
  const dirSectors = Math.ceil((dirs.length * 128) / SECTOR);
  const dirStart = chain(dirSectors);
  const minifatSectors = Math.ceil((minifat.length * 4) / SECTOR);
  const minifatStart = minifatSectors ? chain(minifatSectors) : ENDOFCHAIN;
  // FAT and DIFAT sectors also need FAT entries: grow until it fits
  let nFat = 0;
  let nDifat = 0;
  for (;;) {
    const total = fat.length + nFat + nDifat;
    const f = Math.ceil(total / PER_FAT);
    const df = f > 109 ? Math.ceil((f - 109) / (PER_FAT - 1)) : 0;
    if (f === nFat && df === nDifat) break;
    nFat = f;
    nDifat = df;
  }
  const fatStart = fat.length;
  for (let i = 0; i < nFat; i++) fat.push(FATSECT);
  const difatStart = fat.length;
  for (let i = 0; i < nDifat; i++) fat.push(DIFSECT);

  const fd = openSync(outPath, 'w');
  try {
    let pos = SECTOR; // sector 0 starts after the 4096-byte header block
    const put = (b: Buffer) => {
      writeSync(fd, b, 0, b.length, pos);
      pos += b.length;
    };
    const padTo = (unit: number) => {
      const r = (pos - SECTOR) % unit;
      if (r) put(Buffer.alloc(unit - r));
    };
    const putParts = (parts: Part[]) => {
      for (const p of parts) {
        if (Buffer.isBuffer(p)) put(p);
        else copyFile(fd, p.file, p.size, pos), (pos += p.size);
      }
    };
    for (const b of bigs) {
      putParts(b.s.parts);
      padTo(SECTOR);
    }
    const miniBase = pos;
    for (const m of smalls) {
      pos = miniBase + m.d.start * MINI;
      putParts(m.s.parts);
    }
    pos = miniBase + miniBytes;
    padTo(SECTOR);
    // directory
    const db = Buffer.alloc(dirSectors * SECTOR);
    for (let i = dirs.length; i < dirSectors * (SECTOR / 128); i++) {
      // unused entries: no siblings / child
      db.writeUInt32LE(NOSTREAM, i * 128 + 68);
      db.writeUInt32LE(NOSTREAM, i * 128 + 72);
      db.writeUInt32LE(NOSTREAM, i * 128 + 76);
    }
    dirs.forEach((d, i) => {
      const o = i * 128;
      const nm = Buffer.from(d.name + '\0', 'utf16le');
      if (nm.length > 64) throw new Error(`CFB name too long: ${d.name}`);
      nm.copy(db, o);
      db.writeUInt16LE(nm.length, o + 64);
      db[o + 66] = d.type;
      db[o + 67] = d.black ? 1 : 0;
      db.writeUInt32LE(d.left, o + 68);
      db.writeUInt32LE(d.right, o + 72);
      db.writeUInt32LE(d.child, o + 76);
      d.clsid?.copy(db, o + 80);
      db.writeUInt32LE(d.type === 1 ? 0 : d.start, o + 116);
      db.writeBigUInt64LE(BigInt(d.type === 1 ? 0 : d.size), o + 120);
      if (d.type === 2 && d.size === 0) db.writeUInt32LE(ENDOFCHAIN, o + 116);
    });
    put(db);
    if (minifatSectors) {
      const mb = Buffer.alloc(minifatSectors * SECTOR, 0xff);
      minifat.forEach((v, i) => mb.writeUInt32LE(v, i * 4));
      put(mb);
    }
    const fb = Buffer.alloc(nFat * SECTOR, 0xff);
    fat.forEach((v, i) => fb.writeUInt32LE(v, i * 4));
    put(fb);
    const fatSectors = Array.from({ length: nFat }, (_, i) => fatStart + i);
    if (nDifat) {
      const xb = Buffer.alloc(nDifat * SECTOR, 0xff);
      const rest = fatSectors.slice(109);
      for (let s = 0; s < nDifat; s++) {
        for (let k = 0; k < PER_FAT - 1; k++) {
          const v = rest[s * (PER_FAT - 1) + k];
          if (v !== undefined) xb.writeUInt32LE(v, s * SECTOR + k * 4);
        }
        xb.writeUInt32LE(s === nDifat - 1 ? ENDOFCHAIN : difatStart + s + 1, s * SECTOR + SECTOR - 4);
      }
      put(xb);
    }
    // header
    const h = Buffer.alloc(SECTOR);
    Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(h, 0);
    headerClsid.copy(h, 8);
    h.writeUInt16LE(0x3e, 24); // minor
    h.writeUInt16LE(4, 26); // major
    h.writeUInt16LE(0xfffe, 28);
    h.writeUInt16LE(12, 30); // 4096
    h.writeUInt16LE(6, 32); // 64
    h.writeUInt32LE(dirSectors, 40);
    h.writeUInt32LE(nFat, 44);
    h.writeUInt32LE(dirStart, 48);
    h.writeUInt32LE(0, 52);
    h.writeUInt32LE(CUTOFF, 56);
    h.writeUInt32LE(minifatStart, 60);
    h.writeUInt32LE(minifatSectors, 64);
    h.writeUInt32LE(nDifat ? difatStart : ENDOFCHAIN, 68);
    h.writeUInt32LE(nDifat, 72);
    for (let i = 0; i < 109; i++) h.writeUInt32LE(fatSectors[i] ?? FREESECT, 76 + i * 4);
    writeSync(fd, h, 0, SECTOR, 0);
  } finally {
    closeSync(fd);
  }
}

function copyFile(fd: number, file: string, size: number, at: number) {
  const src = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4 << 20);
    let done = 0;
    while (done < size) {
      const n = readSync(src, buf, 0, Math.min(buf.length, size - done), done);
      if (n <= 0) throw new Error(`Short read: ${file}`);
      writeSync(fd, buf, 0, n, at + done);
      done += n;
    }
  } finally {
    closeSync(src);
  }
}
