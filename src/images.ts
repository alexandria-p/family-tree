/** Give a canvas's memory back now: Safari otherwise holds it for a while, and on a phone that adds up. */
export function freeCanvas(c: HTMLCanvasElement) {
  c.width = 0;
  c.height = 0;
}

/**
 * Re-encode an uploaded image through a canvas. This:
 *  - strips EXIF metadata (GPS location, camera details)
 *  - applies the photo's rotation
 *  - downsizes very large phone photos
 * Non-image files (e.g. PDFs) are returned unchanged.
 */
export async function sanitizeUpload(file: File, maxDim = 2400): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, type, 0.88));
    freeCanvas(canvas);
    return blob ?? file;
  } catch {
    return file; // browser can't decode (e.g. HEIC on some browsers) — keep original
  }
}

// ---------- originals: kept as uploaded, minus hidden location / camera details ----------

/** Display copies are this many pixels on their longest side at most. */
export const DISPLAY_MAX_DIM = 1600;

/**
 * The uploaded file with its hidden metadata (GPS location, camera, dates, comments) taken out, and nothing
 * else changed: the picture data is copied byte for byte, so there is no loss of quality. A JPEG keeps its
 * rotation. PNG and WebP lose their text/EXIF/XMP chunks. Other files are returned as they are.
 */
export async function stripMetadata(file: Blob): Promise<Blob> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const out =
      file.type === 'image/jpeg' ? stripJpeg(bytes) : file.type === 'image/png' ? stripPng(bytes) : file.type === 'image/webp' ? stripWebp(bytes) : null;
    return out ? new Blob([out as BlobPart], { type: file.type }) : file;
  } catch {
    return file; // not what it claims to be: keep it as it is
  }
}

/** JPEG: drop APP1 (EXIF/XMP), APP13 (IPTC) and comments; put back a tiny EXIF holding only the rotation. */
export function stripJpeg(b: Uint8Array): Uint8Array | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const keep: Uint8Array[] = [b.subarray(0, 2)];
  let orientation = 1;
  let i = 2;
  let insertAt = 1; // after SOI, or after APP0 (JFIF must come first)
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xda) {
      keep.push(b.subarray(i)); // start of scan: the picture data and the rest, unchanged
      break;
    }
    const len = (b[i + 2] << 8) | b[i + 3];
    const seg = b.subarray(i, i + 2 + len);
    if (marker === 0xe1) {
      const o = exifOrientation(seg.subarray(4));
      if (o) orientation = o;
    } else if (marker !== 0xed && marker !== 0xfe) {
      keep.push(seg);
      if (marker === 0xe0 && keep.length === 2) insertAt = 2;
    }
    i += 2 + len;
  }
  if (orientation !== 1) keep.splice(insertAt, 0, orientationApp1(orientation));
  return concat(keep);
}

/** The Orientation tag (0x0112) of an APP1 EXIF block, if any. */
function exifOrientation(p: Uint8Array): number | null {
  if (String.fromCharCode(...p.subarray(0, 4)) !== 'Exif') return null;
  const t = p.subarray(6);
  const le = t[0] === 0x49;
  const u16 = (o: number) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
  const u32 = (o: number) => (le ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16) | (t[o + 3] << 24)) >>> 0 : ((t[o] << 24) | (t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]) >>> 0);
  const ifd = u32(4);
  const n = u16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** A minimal APP1 EXIF segment holding only the Orientation tag. */
function orientationApp1(orientation: number): Uint8Array {
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = body.length + 2;
  return new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...body]);
}

const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

export function stripPng(b: Uint8Array): Uint8Array | null {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((v, k) => b[k] === v)) return null;
  const keep: Uint8Array[] = [b.subarray(0, 8)];
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 8;
  while (i + 12 <= b.length) {
    const len = dv.getUint32(i);
    const type = String.fromCharCode(...b.subarray(i + 4, i + 8));
    const end = i + 12 + len;
    if (!PNG_DROP.has(type)) keep.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  return concat(keep);
}

export function stripWebp(b: Uint8Array): Uint8Array | null {
  const tag = (o: number) => String.fromCharCode(...b.subarray(o, o + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const keep: Uint8Array[] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = tag(i);
    const len = dv.getUint32(i + 4, true);
    const end = Math.min(b.length, i + 8 + len + (len & 1));
    if (type !== 'EXIF' && type !== 'XMP ') {
      const chunk = b.slice(i, end);
      if (type === 'VP8X') chunk[8] &= ~0x0c; // no EXIF / XMP any more
      keep.push(chunk);
    }
    i = end;
  }
  const body = concat(keep);
  const head = new Uint8Array(12);
  head.set(b.subarray(0, 12));
  new DataView(head.buffer).setUint32(4, body.length + 4, true);
  return concat([head, body]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * A smaller copy of a photo for showing in the app (cards, thumbnails, the document list), or null if the
 * original is already small enough to show as it is (or can't be read here, e.g. HEIC in most browsers, or
 * an animated GIF, which would lose its animation).
 */
export async function makeDisplayCopy(file: Blob, maxDim = DISPLAY_MAX_DIM): Promise<Blob | null> {
  if (!/^image\/(jpeg|png|webp|heic|heif|bmp)$/.test(file.type)) return null;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const big = Math.max(bmp.width, bmp.height);
    const needed = big > maxDim || file.size > 600 * 1024 || !/^image\/(jpeg|png|webp)$/.test(file.type);
    if (!needed) {
      bmp.close();
      return null;
    }
    const scale = Math.min(1, maxDim / big);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, type, 0.85));
    return blob && blob.size < file.size ? blob : null;
  } catch {
    return null;
  }
}
