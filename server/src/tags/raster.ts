import { deflateSync } from 'zlib';
import { TAG_FONT } from './font';

/** One glyph of the tag font, ready to draw. */
interface Glyph { adv: number; w: number; h: number; left: number; top: number; stride: number; bits: Uint8Array }
interface Face { size: number; cap: number; desc: number; glyphs: Map<number, Glyph> }

const faces = new Map<number, Face>();
export const FONT_SIZES = Object.keys(TAG_FONT).map(Number).sort((a, b) => a - b);

/** Font of the given pixel size (the nearest smaller size that exists). */
export function font(size: number): Face {
  const px = [...FONT_SIZES].reverse().find((s) => s <= size) ?? FONT_SIZES[0];
  let f = faces.get(px);
  if (f) return f;
  const src = TAG_FONT[px];
  const data = Buffer.from(src.b, 'base64');
  const glyphs = new Map<number, Glyph>();
  let off = 0;
  for (let i = 0; i < src.m.length; i += 6) {
    const [code, adv, w, h, left, top] = src.m.slice(i, i + 6);
    const stride = (w + 7) >> 3;
    glyphs.set(code, { adv, w, h, left, top, stride, bits: data.subarray(off, off + stride * h) });
    off += stride * h;
  }
  const H = glyphs.get(72), g = ['g', 'j', 'p', 'q', 'y'].map((c) => glyphs.get(c.charCodeAt(0))!);
  f = { size: px, cap: H ? -H.top : src.a, desc: Math.max(...g.map((x) => x.top + x.h)), glyphs };
  faces.set(px, f);
  return f;
}

/** A black-and-white picture of a tag, one bit per printer dot (1 = black). */
export class Bitmap {
  readonly stride: number;
  readonly bits: Uint8Array;
  constructor(readonly w: number, readonly h: number) {
    this.stride = (w + 7) >> 3;
    this.bits = new Uint8Array(this.stride * h);
  }
  get(x: number, y: number) {
    return x >= 0 && y >= 0 && x < this.w && y < this.h && (this.bits[y * this.stride + (x >> 3)] & (0x80 >> (x & 7))) !== 0;
  }
  set(x: number, y: number) {
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.bits[y * this.stride + (x >> 3)] |= 0x80 >> (x & 7);
  }
  fill(x: number, y: number, w: number, h: number) {
    const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.w, Math.round(x + w)), y1 = Math.min(this.h, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.bits[yy * this.stride + (xx >> 3)] |= 0x80 >> (xx & 7);
  }
  frame(x: number, y: number, w: number, h: number, t = 1) {
    this.fill(x, y, w, t); this.fill(x, y + h - t, w, t); this.fill(x, y, t, h); this.fill(x + w - t, y, t, h);
  }
  /** Width of a text in dots. */
  static measure(text: string, size: number) {
    const f = font(size);
    let w = 0;
    for (const ch of text) w += (f.glyphs.get(ch.codePointAt(0)!) ?? f.glyphs.get(63)!).adv;
    return w;
  }
  /** Draws text with its baseline at y; returns the width drawn. */
  text(x: number, y: number, text: string, size: number) {
    const f = font(size);
    let pen = Math.round(x);
    for (const ch of text) {
      const g = f.glyphs.get(ch.codePointAt(0)!) ?? f.glyphs.get(63)!;
      for (let gy = 0; gy < g.h; gy++) {
        for (let gx = 0; gx < g.w; gx++) {
          if (g.bits[gy * g.stride + (gx >> 3)] & (0x80 >> (gx & 7))) this.set(pen + g.left + gx, Math.round(y) + g.top + gy);
        }
      }
      pen += g.adv;
    }
    return pen - Math.round(x);
  }
  /** Copies another bitmap onto this one at (x, y); anything outside is cut off. */
  blit(src: Bitmap, x: number, y: number) {
    for (let sy = 0; sy < src.h; sy++) for (let sx = 0; sx < src.w; sx++) if (src.get(sx, sy)) this.set(sx + x, sy + y);
  }
  rotate180() {
    const out = new Bitmap(this.w, this.h);
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) if (this.get(x, y)) out.set(this.w - 1 - x, this.h - 1 - y);
    return out;
  }
  blackDots() {
    let n = 0;
    for (const b of this.bits) for (let v = b; v; v &= v - 1) n++;
    return n;
  }

  /** ZPL graphic field: ^GFA with plain hex rows (1 = black), understood by every ZPL / BPLZ printer. */
  zplGraphic() {
    const n = this.bits.length;
    return `^GFA,${n},${n},${this.stride},${Buffer.from(this.bits).toString('hex').toUpperCase()}`;
  }
  /** TSPL BITMAP data: same rows, but TSPL prints a 0 bit as a black dot. */
  tsplBitmap(x = 0, y = 0) {
    const inv = Buffer.alloc(this.bits.length);
    for (let i = 0; i < inv.length; i++) inv[i] = ~this.bits[i] & 0xff;
    return Buffer.concat([Buffer.from(`BITMAP ${x},${y},${this.stride},${this.h},0,`, 'latin1'), inv, Buffer.from('\r\n', 'latin1')]);
  }
}

/** Grey picture for previews (0 = black, 255 = white). */
export class Gray {
  readonly px: Uint8Array;
  constructor(readonly w: number, readonly h: number, bg = 255) { this.px = new Uint8Array(w * h).fill(bg); }
  fill(x: number, y: number, w: number, h: number, v: number) {
    const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.w, Math.round(x + w)), y1 = Math.min(this.h, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) this.px.fill(v, yy * this.w + x0, yy * this.w + x1);
  }
  set(x: number, y: number, v: number) { if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.px[y * this.w + x] = v; }
  png() { return encodePng(this.w, this.h, this.px); }
}

/** 8-bit greyscale PNG (no extra packages: zlib is part of Node). */
export function encodePng(w: number, h: number, gray: Uint8Array) {
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w + 1)] = 0; Buffer.from(gray.buffer, gray.byteOffset + y * w, w).copy(raw, y * (w + 1) + 1); }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

let crcTable: Int32Array | null = null;
function crc32(buf: Buffer) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c; }
  }
  let c = -1;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}
