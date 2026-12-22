import { detectImageType } from "./imageType.ts";

/*
 * Removes what a photo says beyond its pixels, before it is stored anywhere: where
 * and when it was taken, the camera and its serial number, edit history, thumbnails
 * of the uncropped original, and anything tacked on after the end of the file (S18).
 *
 * It works on the file's structure and never decodes or re-encodes the picture, so
 * quality doesn't change. Each format keeps a short list of parts needed to show it
 * properly; everything else goes, including parts we've never heard of. A file whose
 * structure doesn't add up is refused rather than passed on half-checked.
 */

export class BadImageError extends Error {}

const bad = (): never => {
  throw new BadImageError("The image file is damaged");
};

// ─── JPEG ─────────────────────────────────────────────────────────────────────

const EXIF_HEADER = Buffer.from("Exif\0\0", "latin1");
const ORIENTATION_TAG = 0x0112;

/** The orientation (2–8) in an Exif segment's TIFF data, or null if upright or unreadable. */
const readOrientation = (tiff: Buffer): number | null => {
  if (tiff.length < 14) return null;
  const order = tiff.toString("latin1", 0, 2);
  if (order !== "II" && order !== "MM") return null;
  const le = order === "II";
  const u16 = (at: number) => (le ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at: number) => (le ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return null;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return null;
    if (u16(entry) !== ORIENTATION_TAG) continue;
    const value = u16(entry + 8);
    return value >= 2 && value <= 8 ? value : null;
  }
  return null;
};

/** An Exif segment that says which way up the photo goes, and nothing else. */
const orientationSegment = (orientation: number): Buffer => {
  const tiff = Buffer.alloc(26);
  tiff.write("MM", 0, "latin1");
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4); // where the tag list starts
  tiff.writeUInt16BE(1, 8); // one tag
  tiff.writeUInt16BE(ORIENTATION_TAG, 10);
  tiff.writeUInt16BE(3, 12); // a 16-bit number
  tiff.writeUInt32BE(1, 14); // one of them
  tiff.writeUInt16BE(orientation, 18);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(2 + EXIF_HEADER.length + tiff.length, 2);
  return Buffer.concat([head, EXIF_HEADER, tiff]);
};

const startsWith = (data: Buffer, text: string): boolean =>
  data.subarray(0, text.length).toString("latin1") === text;

const stripJpeg = (buf: Buffer): Buffer => {
  const out: Buffer[] = [buf.subarray(0, 2)];
  let orientation: number | null = null;
  let orientationAt = 1;
  let sawScan = false;
  let at = 2;

  for (;;) {
    if (at + 2 > buf.length || buf[at] !== 0xff) bad();
    // Any number of 0xFF fill bytes may come before a marker
    while (buf[at + 1] === 0xff) at++;
    const marker = buf[at + 1];
    if (marker === undefined) bad();
    if (marker === 0xd9) {
      if (!sawScan) bad();
      out.push(buf.subarray(at, at + 2));
      break; // the end: whatever follows isn't part of the picture
    }
    if (at + 4 > buf.length) bad();
    const length = buf.readUInt16BE(at + 2);
    const end = at + 2 + length;
    if (length < 2 || end > buf.length) bad();
    const data = buf.subarray(at + 4, end);
    const segment = buf.subarray(at, end);

    if (marker === 0xe0 && startsWith(data, "JFIF\0")) {
      // Its optional thumbnail stays behind
      if (data.length < 14) bad();
      const jfif = Buffer.from(segment.subarray(0, 18));
      jfif.writeUInt16BE(16, 2);
      jfif[16] = 0;
      jfif[17] = 0;
      out.push(jfif);
      orientationAt = out.length;
    } else if (marker === 0xe1) {
      if (startsWith(data, "Exif\0\0")) orientation ??= readOrientation(data.subarray(6));
    } else if (marker === 0xe2 && startsWith(data, "ICC_PROFILE\0")) {
      out.push(segment);
    } else if (marker === 0xee && startsWith(data, "Adobe")) {
      out.push(segment); // which way the colours are stored
    } else if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      // Other app data and comments: gone
    } else {
      out.push(segment);
    }
    at = end;

    if (marker === 0xda) {
      sawScan = true;
      // Compressed pixels run until the next real marker (not an escaped 0xFF or a restart)
      const start = at;
      for (;;) {
        at = buf.indexOf(0xff, at);
        if (at === -1 || at + 1 >= buf.length) return bad();
        const next = buf[at + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) at += 2;
        else if (next === 0xff) at += 1;
        else break;
      }
      out.push(buf.subarray(start, at));
    }
  }

  if (orientation) out.splice(orientationAt, 0, orientationSegment(orientation));
  return Buffer.concat(out);
};

// ─── PNG ──────────────────────────────────────────────────────────────────────

const PNG_KEEP = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND", // the picture
  "tRNS",
  "cHRM",
  "gAMA",
  "iCCP",
  "sBIT",
  "sRGB",
  "cICP",
  "mDCV",
  "cLLI",
  "bKGD",
  "pHYs", // how it looks
  "acTL",
  "fcTL",
  "fdAT", // animation
]);

const stripPng = (buf: Buffer): Buffer => {
  const out: Buffer[] = [buf.subarray(0, 8)];
  let at = 8;
  let sawPixels = false;
  for (;;) {
    if (at + 12 > buf.length) bad();
    const end = at + 12 + buf.readUInt32BE(at);
    if (end > buf.length) bad();
    const type = buf.toString("latin1", at + 4, at + 8);
    if (at === 8 && type !== "IHDR") bad();
    if (type === "IDAT") sawPixels = true;
    if (PNG_KEEP.has(type)) out.push(buf.subarray(at, end));
    // Capital first letter: the picture can't be shown without it, and we don't know it
    else if (/^[A-Z]/.test(type)) bad();
    at = end;
    if (type === "IEND") break;
  }
  if (!sawPixels) bad();
  return Buffer.concat(out);
};

// ─── WebP ─────────────────────────────────────────────────────────────────────

const WEBP_KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);
const VP8X_EXIF_AND_XMP = 0x08 | 0x04;

const stripWebp = (buf: Buffer): Buffer => {
  const total = 8 + buf.readUInt32LE(4);
  if (total > buf.length || total < 20) bad();
  const out: Buffer[] = [];
  let sawPixels = false;
  let at = 12;
  while (at < total) {
    if (at + 8 > total) bad();
    const type = buf.toString("latin1", at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (at + 8 + size > total) bad();
    // Odd-sized chunks have a padding byte, which some writers leave off the last one
    const end = Math.min(at + 8 + size + (size % 2), total);
    if (WEBP_KEEP.has(type)) {
      const chunk = Buffer.from(buf.subarray(at, end));
      if (type === "VP8X") {
        if (size < 10) bad();
        chunk[8] &= ~VP8X_EXIF_AND_XMP; // it no longer has any
      } else if (type !== "ICCP" && type !== "ANIM") sawPixels = true;
      out.push(chunk);
      if ((end - at) % 2) out.push(Buffer.from([0]));
    }
    at = end;
  }
  if (!sawPixels) bad();
  const body = Buffer.concat(out);
  const head = Buffer.from(buf.subarray(0, 12));
  head.writeUInt32LE(4 + body.length, 4);
  return Buffer.concat([head, body]);
};

// ─── GIF ──────────────────────────────────────────────────────────────────────

const stripGif = (buf: Buffer): Buffer => {
  /** The end of a run of data blocks, each led by its length and closed by a zero */
  const skipBlocks = (from: number): number => {
    let i = from;
    while (i < buf.length && buf[i] !== 0) i += buf[i] + 1;
    return i < buf.length ? i + 1 : bad();
  };
  const colorTable = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 0x07) + 1) : 0);

  if (buf.length < 13) bad();
  let at = 13 + colorTable(buf[10]);
  if (at > buf.length) bad();
  const out: Buffer[] = [buf.subarray(0, at)];
  let sawPixels = false;

  for (;;) {
    const kind = buf[at];
    if (kind === 0x3b) {
      out.push(buf.subarray(at, at + 1));
      break; // the end
    }
    if (kind === 0x2c) {
      if (at + 11 > buf.length) bad();
      const end = skipBlocks(at + 10 + colorTable(buf[at + 9]) + 1);
      out.push(buf.subarray(at, end));
      sawPixels = true;
      at = end;
    } else if (kind === 0x21) {
      const end = skipBlocks(at + 2);
      const label = buf[at + 1];
      // Timing and transparency of a frame, and how often to loop. Not comments,
      // captions or other programs' data.
      const loops =
        label === 0xff &&
        /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(buf.toString("latin1", at + 3, at + 14));
      if (label === 0xf9 || loops) out.push(buf.subarray(at, end));
      at = end;
    } else {
      bad();
    }
  }
  if (!sawPixels) bad();
  return Buffer.concat(out);
};

/** The image without its metadata. Throws BadImageError if the file doesn't hold together. */
export const stripMetadata = (buf: Buffer): Buffer => {
  switch (detectImageType(buf)) {
    case "jpeg":
      return stripJpeg(buf);
    case "png":
      return stripPng(buf);
    case "webp":
      return stripWebp(buf);
    case "gif":
      return stripGif(buf);
    default:
      return bad();
  }
};
