// Builds a small ICC v2 display profile for sRGB (IEC 61966-2.1), used as the
// PDF/A output intent. Generated in code so no third-party profile is bundled.
// Colorants are the sRGB primaries chromatically adapted to D50 (Bradford),
// the tone curve is the sRGB transfer function sampled at 1024 points.

const D50 = [0.9642, 1.0, 0.8249];
const RED = [0.4361, 0.2225, 0.0139];
const GREEN = [0.3851, 0.7169, 0.0971];
const BLUE = [0.1431, 0.0606, 0.7141];

class Writer {
  private buf: number[] = [];
  get length() {
    return this.buf.length;
  }
  u8(v: number) {
    this.buf.push(v & 255);
  }
  u16(v: number) {
    this.u8(v >> 8);
    this.u8(v);
  }
  u32(v: number) {
    this.u16(v >>> 16);
    this.u16(v & 0xffff);
  }
  s15f16(v: number) {
    this.u32(Math.round(v * 65536) >>> 0);
  }
  ascii(s: string, len = s.length) {
    for (let i = 0; i < len; i++) this.u8(i < s.length ? s.charCodeAt(i) : 0);
  }
  pad4() {
    while (this.buf.length % 4) this.u8(0);
  }
  bytes() {
    return Uint8Array.from(this.buf);
  }
}

function xyzTag(v: number[]): Uint8Array {
  const w = new Writer();
  w.ascii("XYZ ");
  w.u32(0);
  v.forEach((c) => w.s15f16(c));
  return w.bytes();
}

function curvTag(): Uint8Array {
  const w = new Writer();
  w.ascii("curv");
  w.u32(0);
  const n = 1024;
  w.u32(n);
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    const y = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    w.u16(Math.round(y * 65535));
  }
  return w.bytes();
}

function descTag(text: string): Uint8Array {
  const w = new Writer();
  w.ascii("desc");
  w.u32(0);
  w.u32(text.length + 1);
  w.ascii(text + "\0");
  w.u32(0); // unicode language code
  w.u32(0); // unicode count
  w.u16(0); // scriptcode code
  w.u8(0); // scriptcode count
  w.ascii("", 67);
  return w.bytes();
}

function textTag(text: string): Uint8Array {
  const w = new Writer();
  w.ascii("text");
  w.u32(0);
  w.ascii(text + "\0");
  return w.bytes();
}

export function srgbIccProfile(): Uint8Array {
  const curve = curvTag();
  const tags: [string, Uint8Array][] = [
    ["desc", descTag("sRGB IEC61966-2.1")],
    ["cprt", textTag("No copyright, use freely (CartiglioPDF)")],
    ["wtpt", xyzTag(D50)],
    ["rXYZ", xyzTag(RED)],
    ["gXYZ", xyzTag(GREEN)],
    ["bXYZ", xyzTag(BLUE)],
    ["rTRC", curve],
    ["gTRC", curve],
    ["bTRC", curve],
  ];
  // lay out tag data after header (128) + tag table (4 + 12 per tag);
  // identical data blocks (the three curves) are stored once
  let offset = 128 + 4 + 12 * tags.length;
  const placed = new Map<Uint8Array, number>();
  const table: [string, number, number][] = [];
  const blobs: Uint8Array[] = [];
  for (const [sig, data] of tags) {
    if (!placed.has(data)) {
      offset = (offset + 3) & ~3;
      placed.set(data, offset);
      blobs.push(data);
      offset += data.length;
    }
    table.push([sig, placed.get(data)!, data.length]);
  }
  const total = (offset + 3) & ~3;

  const w = new Writer();
  w.u32(total); // profile size
  w.u32(0); // preferred CMM
  w.u32(0x02100000); // version 2.1
  w.ascii("mntr");
  w.ascii("RGB ");
  w.ascii("XYZ ");
  [2026, 1, 1, 0, 0, 0].forEach((v) => w.u16(v)); // creation date
  w.ascii("acsp");
  w.u32(0); // platform
  w.u32(0); // flags
  w.u32(0); // manufacturer
  w.u32(0); // model
  w.u32(0); // attributes
  w.u32(0);
  w.u32(0); // rendering intent: perceptual
  D50.forEach((c) => w.s15f16(c)); // PCS illuminant
  w.u32(0); // creator
  w.ascii("", 16); // profile ID (unused in v2)
  w.ascii("", 28); // reserved
  w.u32(tags.length);
  for (const [sig, off, len] of table) {
    w.ascii(sig);
    w.u32(off);
    w.u32(len);
  }
  for (const b of blobs) {
    w.pad4();
    b.forEach((x) => w.u8(x));
  }
  w.pad4();
  return w.bytes();
}
