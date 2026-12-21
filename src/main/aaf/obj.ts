/**
 * AAF objects as structured storage (the layout the AAF SDK and pyaaf2 use): every object is a storage named after
 * the property that holds it, with a "properties" stream; strong references are child storages, vectors and sets
 * get an "index" stream, essence is a stream.
 */
import { randomBytes } from 'node:crypto';
import type { CfbNode, CfbStorage, Part } from './cfb';

/** AUID text (8-4-4-4-12) → the 16 bytes AAF stores (first three fields little-endian). */
export function auid(s: string): Buffer {
  const h = s.replace(/-/g, '');
  const b = Buffer.from(h, 'hex');
  const out = Buffer.alloc(16);
  out.writeUInt32LE(b.readUInt32BE(0), 0);
  out.writeUInt16LE(b.readUInt16BE(4), 4);
  out.writeUInt16LE(b.readUInt16BE(6), 6);
  b.copy(out, 8, 8);
  return out;
}

/** A fresh SMPTE UMID for a mob. */
export function newMobId(): Buffer {
  return Buffer.concat([Buffer.from('060a2b340101010501010f2013000000', 'hex'), randomBytes(16)]);
}
export const ZERO_MOB = Buffer.alloc(32);

export const u8 = (v: number) => Buffer.from([v & 0xff]);
export const u16 = (v: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(v);
  return b;
};
export const u32 = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0);
  return b;
};
export const i64 = (v: number) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(Math.round(v)));
  return b;
};
export const rational = (n: number, d: number) => {
  const b = Buffer.alloc(8);
  b.writeInt32LE(n);
  b.writeInt32LE(d, 4);
  return b;
};
export const str = (s: string) => Buffer.from(s + '\0', 'utf16le');
export function timestamp(d = new Date()) {
  const b = Buffer.alloc(8);
  b.writeInt16LE(d.getFullYear(), 0);
  b[2] = d.getMonth() + 1;
  b[3] = d.getDate();
  b[4] = d.getHours();
  b[5] = d.getMinutes();
  b[6] = d.getSeconds();
  b[7] = 0;
  return b;
}
/** Indirect value holding a Rational (ConstantValue::Value). */
export const indirectRational = (n: number, d: number) => Buffer.concat([u8(0x4c), auid('03010100-0000-0000-060e-2b3401040101'), rational(n, d)]);

type Prop =
  | { pid: number; t: 'data'; v: Buffer }
  | { pid: number; t: 'strong'; name: string; v: AObj }
  | { pid: number; t: 'vector'; name: string; v: AObj[] }
  | { pid: number; t: 'set'; name: string; v: AObj[]; keyPid: number; keySize: number; key: (o: AObj) => Buffer }
  | { pid: number; t: 'stream'; name: string; v: Part[] }
  | { pid: number; t: 'weak'; tag: number; keyPid: number; key: Buffer };

const SF = { data: 0x82, strong: 0x22, vector: 0x32, set: 0x3a, stream: 0x42, weak: 0x02 } as const;

export class AObj {
  props: Prop[] = [];
  constructor(public cls: string) {}
  data(pid: number, v: Buffer) {
    this.props.push({ pid, t: 'data', v });
    return this;
  }
  strong(pid: number, name: string, v: AObj) {
    this.props.push({ pid, t: 'strong', name, v });
    return this;
  }
  vector(pid: number, name: string, v: AObj[]) {
    this.props.push({ pid, t: 'vector', name, v });
    return this;
  }
  set(pid: number, name: string, v: AObj[], keyPid: number, keySize: number, key: (o: AObj) => Buffer) {
    this.props.push({ pid, t: 'set', name, v, keyPid, keySize, key });
    return this;
  }
  stream(pid: number, name: string, v: Part[]) {
    this.props.push({ pid, t: 'stream', name, v });
    return this;
  }
  weak(pid: number, tag: number, keyPid: number, key: Buffer) {
    this.props.push({ pid, t: 'weak', tag, keyPid, key });
    return this;
  }
  get(pid: number): Buffer | undefined {
    const p = this.props.find((x) => x.pid === pid);
    return p?.t === 'data' ? p.v : undefined;
  }
}

function squeeze(name: string, size: number) {
  if (name.length <= size) return name;
  const half = size >> 1;
  let out = '';
  for (let i = 0; i < size; i++) out += i < half ? name[i] : i === half ? '-' : name[name.length - (size - i)];
  return out;
}
export function mangle(name: string, pid: number, size: number) {
  const p = pid.toString(16);
  return `${squeeze(name, size - p.length - 2)}-${p}`;
}

/** The object as a storage named `name` (its properties stream plus children). */
export function objStorage(o: AObj, name: string): CfbStorage {
  const children: CfbNode[] = [];
  const entries: Buffer[] = [];
  const values: Buffer[] = [];
  for (const p of o.props) {
    let v: Buffer;
    if (p.t === 'data') v = p.v;
    else if (p.t === 'weak') v = Buffer.concat([u16(p.tag), u16(p.keyPid), u8(p.key.length), p.key]);
    else if (p.t === 'strong') {
      const n = mangle(p.name, p.pid, 32);
      children.push(objStorage(p.v, n));
      v = str(n);
    } else if (p.t === 'stream') {
      const n = mangle(p.name, p.pid, 32);
      children.push({ kind: 'stream', name: n, parts: p.v });
      v = Buffer.concat([u8(0x55), str(n)]);
    } else {
      const n = mangle(p.name, p.pid, 22);
      const head = [u32(p.v.length), u32(p.v.length), u32(0xffffffff)];
      if (p.t === 'vector') {
        children.push({ kind: 'stream', name: `${n} index`, parts: [Buffer.concat([...head, ...p.v.map((_, i) => u32(i))])] });
      } else {
        const rows = p.v.map((x, i) => Buffer.concat([u32(i), u32(1), p.key(x)]));
        children.push({ kind: 'stream', name: `${n} index`, parts: [Buffer.concat([...head, u16(p.keyPid), u8(p.keySize), ...rows])] });
      }
      p.v.forEach((x, i) => children.push(objStorage(x, `${n}{${i.toString(16)}}`)));
      v = str(n);
    }
    entries.push(Buffer.concat([u16(p.pid), u16(SF[p.t]), u16(v.length)]));
    values.push(v);
  }
  const props = Buffer.concat([u8(0x4c), u8(0x20), u16(o.props.length), ...entries, ...values]);
  children.push({ kind: 'stream', name: 'properties', parts: [props] });
  return { kind: 'storage', name, clsid: auid(o.cls), children };
}
