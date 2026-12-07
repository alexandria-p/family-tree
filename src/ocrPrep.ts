import { freeCanvas } from './images';
/**
 * Clean up a phone photo of an index card before reading it:
 *  1. find the card (a large, smooth, light area) and crop away the background — a textured carpet or
 *     tablecloth otherwise turns into dozens of rows of nonsense text;
 *  2. even out the lighting (shadows, a dim corner) and turn it into black writing on white.
 * Everything happens on this device.
 */

export interface Gray {
  w: number;
  h: number;
  /** one byte per pixel, 0 = black */
  px: Uint8ClampedArray;
}

export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Grayscale, keeping writing dark and coloured ruled lines light (the brightest channel hides blue/red lines). */
export function toGray(rgba: Uint8ClampedArray, w: number, h: number): { lum: Gray; ink: Gray } {
  const lum = new Uint8ClampedArray(w * h);
  const ink = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; j < w * h; i += 4, j++) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    lum[j] = (r * 299 + g * 587 + b * 114) / 1000;
    // pencil/ink is dark in every channel; pale blue or pink lines are bright in at least one
    ink[j] = Math.max(r, g, b) * 0.85 + lum[j] * 0.15;
  }
  return { lum: { w, h, px: lum }, ink: { w, h, px: ink } };
}

/**
 * Where the card is: the biggest connected patch of smooth, light cells. Returns null when nothing card-like
 * stands out (e.g. the photo is all card already, or a printed page fills the frame).
 */
export function findCard(g: Gray): Crop | null {
  const cell = Math.max(8, Math.round(Math.max(g.w, g.h) / 120));
  const cw = Math.floor(g.w / cell), ch = Math.floor(g.h / cell);
  if (cw < 4 || ch < 4) return null;
  const mean = new Float32Array(cw * ch);
  const sd = new Float32Array(cw * ch);
  for (let cy = 0; cy < ch; cy++)
    for (let cx = 0; cx < cw; cx++) {
      let s = 0, s2 = 0;
      for (let y = cy * cell; y < (cy + 1) * cell; y += 2)
        for (let x = cx * cell; x < (cx + 1) * cell; x += 2) {
          const v = g.px[y * g.w + x];
          s += v;
          s2 += v * v;
        }
      const n = Math.ceil(cell / 2) ** 2;
      const m = s / n;
      mean[cy * cw + cx] = m;
      sd[cy * cw + cx] = Math.sqrt(Math.max(0, s2 / n - m * m));
    }
  // "light": brighter than most of the photo; "smooth": little texture. Writing makes a few cells busy, which is
  // fine — they're inside the card's outline.
  const sorted = Array.from(mean).sort((a, b) => a - b);
  const light = Math.max(90, sorted[Math.floor(sorted.length * 0.5)] * 0.9, sorted[Math.floor(sorted.length * 0.9)] * 0.72);
  const paper = new Uint8Array(cw * ch);
  for (let i = 0; i < paper.length; i++) paper[i] = mean[i] >= light && sd[i] < 28 ? 1 : 0;

  // biggest connected patch (4-neighbours)
  const label = new Int32Array(cw * ch).fill(-1);
  let best = { size: 0, x0: 0, y0: 0, x1: 0, y1: 0 };
  const stack: number[] = [];
  for (let start = 0; start < paper.length; start++) {
    if (!paper[start] || label[start] >= 0) continue;
    const comp = { size: 0, x0: cw, y0: ch, x1: 0, y1: 0 };
    label[start] = start;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % cw, y = (i - x) / cw;
      comp.size++;
      comp.x0 = Math.min(comp.x0, x);
      comp.y0 = Math.min(comp.y0, y);
      comp.x1 = Math.max(comp.x1, x);
      comp.y1 = Math.max(comp.y1, y);
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
        const k = ny * cw + nx;
        if (paper[k] && label[k] < 0) {
          label[k] = start;
          stack.push(k);
        }
      }
    }
    if (comp.size > best.size) best = comp;
  }
  const area = (best.x1 - best.x0 + 1) * (best.y1 - best.y0 + 1);
  // too small to be the card, or already (nearly) the whole photo: don't crop
  if (best.size < cw * ch * 0.08 || area > cw * ch * 0.92) return null;
  // the outline's own cells may be part background: step in by half a cell
  const pad = Math.round(cell / 2);
  const x = (best.x0 * cell) + pad, y = (best.y0 * cell) + pad;
  return { x, y, w: (best.x1 + 1) * cell - pad - x, h: (best.y1 + 1) * cell - pad - y };
}

/**
 * Black writing on white, judged against the local background (so a shadow across the card doesn't
 * turn into a black blob). Uses an integral image: each pixel is compared with the mean of a window around it.
 */
export function binarize(g: Gray, crop: Crop, k = 0.88, c = 10): Gray {
  const { x: ox, y: oy, w, h } = crop;
  const W = w + 1;
  const sum = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += g.px[(y + oy) * g.w + (x + ox)];
      sum[(y + 1) * W + (x + 1)] = sum[y * W + (x + 1)] + row;
    }
  }
  const r = Math.max(8, Math.round(Math.min(w, h) / 24));
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const n = (x1 - x0) * (y1 - y0);
      const m = (sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0]) / n;
      const v = g.px[(y + oy) * g.w + (x + ox)];
      out[y * w + x] = v < m * k && v < m - c ? 0 : 255;
    }
  }
  return { w, h, px: out };
}

/** Throw away specks: dark pixels with almost no dark neighbours (paper grain, carpet fluff at the edge). */
export function despeckle(g: Gray): Gray {
  const { w, h, px } = g;
  const out = new Uint8ClampedArray(px);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (px[i]) continue;
      let dark = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dy || dx) && !px[i + dy * w + dx]) dark++;
      if (dark < 2) out[i] = 255;
    }
  return { w, h, px: out };
}

export interface Prepared {
  /** cleaned-up picture to read */
  image: Blob;
  /** where it sits in the original picture (in the original picture's pixels) */
  crop: Crop;
  /** prepared pixels per original pixel */
  scale: number;
}

/** Browser: photo → cropped, cleaned PNG for the text reader, plus how to map positions back onto the photo. */
export async function prepareForOcr(photo: Blob, maxSide = 2000): Promise<Prepared | null> {
  try {
    const bmp = await createImageBitmap(photo);
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const { lum, ink } = toGray(ctx.getImageData(0, 0, w, h).data, w, h);
    const card = findCard(lum) ?? { x: 0, y: 0, w, h };
    const clean = despeckle(binarize(ink, card));
    const out = document.createElement('canvas');
    out.width = clean.w;
    out.height = clean.h;
    const octx = out.getContext('2d')!;
    const img = octx.createImageData(clean.w, clean.h);
    for (let j = 0, i = 0; j < clean.px.length; j++, i += 4) {
      img.data[i] = img.data[i + 1] = img.data[i + 2] = clean.px[j];
      img.data[i + 3] = 255;
    }
    octx.putImageData(img, 0, 0);
    const image = await new Promise<Blob | null>((res) => out.toBlob(res, 'image/png'));
    freeCanvas(canvas);
    freeCanvas(out);
    if (!image) return null;
    return { image, scale, crop: { x: card.x / scale, y: card.y / scale, w: card.w / scale, h: card.h / scale } };
  } catch (e) {
    console.warn('photo clean-up failed; reading the photo as it is', e);
    return null;
  }
}
