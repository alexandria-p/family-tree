/**
 * Handwriting reader for "Card from photo" (TrOCR, run in the browser with Transformers.js).
 *
 * Tesseract (ocr.ts) is good at finding where each row of writing is, but poor at reading handwritten capitals.
 * TrOCR reads one line of handwriting at a time and is much better at it, so: Tesseract finds the rows, then each
 * row is cut out of the photo, cleaned up (ruled lines, card edge, shadows removed) and read again by TrOCR.
 *
 * Only loaded when a photo is read in "Card from photo": nobody else downloads it. The model is committed to the
 * repository (public/trocr/, see .github/workflows/fetch-handwriting-model.yml) and the runtime is copied in at
 * build time (scripts/copy-ocr-assets.mjs), so the site serves everything itself and the photo never leaves the
 * device.
 */

const MODEL = 'Xenova/trocr-small-handwritten';

export type ReadLine = (rgb: Uint8ClampedArray, w: number, h: number) => Promise<string>;

let loading: Promise<ReadLine> | null = null;

/** Approximate size of the first download (model + runtime), as told to people before it starts. */
export const READER_DOWNLOAD_MB = 90;
const READY_KEY = 'ft-handwriting-reader-ready';

export type ReaderState = { status: 'idle' | 'loading' | 'ready' | 'failed'; p: number };
let state: ReaderState = { status: 'idle', p: 0 };
const listeners = new Set<() => void>();
const setState = (s: ReaderState) => {
  state = s;
  listeners.forEach((l) => l());
};
/** For React (useSyncExternalStore): whether the reader is loading, and how far. */
export const readerState = {
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  get: () => state,
};

/** True once the reader has been downloaded on this device (the browser keeps it, so it loads quickly). */
export const readerDownloadedHere = () => localStorage.getItem(READY_KEY) === '1';

/** Load the reader once per page. `onProgress` gets 0..1 while the model downloads (the first time only). */
export function loadHandwritingReader(onProgress?: (p: number) => void): Promise<ReadLine> {
  const progressTo = (p: number) => {
    setState({ status: 'loading', p });
    onProgress?.(p);
  };
  if (state.status !== 'ready') setState({ status: 'loading', p: state.p });
  if (loading && onProgress) {
    // someone else started it (e.g. while the photo was being chosen): follow along
    const off = readerState.subscribe(() => onProgress(state.p));
    loading.finally(off);
  }
  loading ??= (async () => {
    const { pipeline, env, RawImage } = await import('@huggingface/transformers');
    const base = import.meta.env.BASE_URL;
    env.allowRemoteModels = false; // only ever our own copy
    env.allowLocalModels = true;
    env.localModelPath = `${base}trocr/`;
    const wasm = env.backends.onnx.wasm!;
    wasm.wasmPaths = `${base}trocr/ort/`;
    wasm.numThreads = 1; // GitHub Pages can't enable shared memory for threads
    const sizes = new Map<string, { loaded: number; total: number }>();
    const read = await pipeline('image-to-text', MODEL, {
      device: 'wasm',
      dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
      progress_callback: (e: { status: string; file?: string; loaded?: number; total?: number }) => {
        if (e.status !== 'progress' || !e.file || !e.total) return;
        sizes.set(e.file, { loaded: e.loaded ?? 0, total: e.total });
        let loaded = 0, total = 0;
        for (const s of sizes.values()) (loaded += s.loaded), (total += s.total);
        progressTo(total ? loaded / total : 0);
      },
    });
    localStorage.setItem(READY_KEY, '1');
    setState({ status: 'ready', p: 1 });
    return async (rgb, w, h) => {
      const out = (await read(new RawImage(rgb, w, h, 3), { max_new_tokens: 48 })) as { generated_text: string }[];
      return out[0]?.generated_text ?? '';
    };
  })();
  loading.catch(() => {
    loading = null; // let a later photo try again
    setState({ status: 'failed', p: 0 });
  });
  return loading;
}

/** Tidy what TrOCR wrote: stray marks at the ends, spaced-out brackets and colons, "Knee Hale" → "(née Hale)". */
export function tidyReading(t: string): string {
  return t
    .replace(/\s+/g, ' ')
    .replace(/^[\s#"'`._\-—–,:;|*~]+/, '')
    .replace(/[\s"'`_\-—–,;|*~]+$/, '')
    .replace(/(\w{3,})\.$/, '$1')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s+:\s*/g, ': ')
    .replace(/^\(?\s*k?n[eé]e\s+(?=[A-Z])/i, '(née ')
    .trim();
}

// ---------------------------------------------------------------------------
// Cleaning up one row before it's read

const percentile = (v: Float32Array, p: number) => {
  const hist = new Uint32Array(256);
  for (const x of v) hist[Math.max(0, Math.min(255, x | 0))]++;
  let n = 0;
  const want = v.length * p;
  for (let i = 0; i < 256; i++) if ((n += hist[i]) >= want) return i;
  return 255;
};

/**
 * One row cut out of the photo (RGBA) → black writing on white (RGB), trimmed to the writing, or null if there's
 * no writing in it. Removes what TrOCR would otherwise try to read: blue/pink ruled lines, other flat lines, the
 * edge of the card, shadows, specks, and bits of the rows above and below.
 */
export function cleanRow(rgba: Uint8ClampedArray, W: number, H: number): { rgb: Uint8ClampedArray; w: number; h: number } | null {
  const n = W * H;
  const lum = new Float32Array(n);
  const tinted = new Uint8Array(n);
  for (let i = 0, j = 0; j < n; i += 4, j++) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    lum[j] = 0.299 * r + 0.587 * g + 0.114 * b;
    tinted[j] = b - r > 12 ? 1 : 0; // ruled lines are blue
  }
  const paper = percentile(lum, 0.85);
  // how dark the writing typically is: the middle of the clearly-darker-than-paper pixels (a black card edge or
  // shadow is only a small share of them, so it doesn't make pale pencil look like paper)
  const darker: number[] = [];
  for (let j = 0; j < n; j++) if (!tinted[j] && lum[j] < paper * 0.85) darker.push(lum[j]);
  if (!darker.length) return null;
  const dark = percentile(Float32Array.from(darker), 0.5);
  const x = new Float32Array(n);
  const ink = new Uint8Array(n);
  for (let j = 0; j < n; j++) {
    // 0 = typical ink, 1 = paper; the cut-off (0.5) is half-way between them
    let v = Math.min(1, Math.max(0, (lum[j] - dark) / Math.max(1, paper - dark)));
    if (tinted[j] || v > 0.7) v = 1; // coloured lines, shadows and grain → paper
    x[j] = v;
    ink[j] = v < 0.5 ? 1 : 0;
  }

  // pieces of ink (8-connected)
  const lab = new Int32Array(n).fill(0);
  const boxes: { x0: number; y0: number; x1: number; y1: number; area: number }[] = [{ x0: 0, y0: 0, x1: 0, y1: 0, area: 0 }];
  const stack: number[] = [];
  for (let s = 0; s < n; s++) {
    if (!ink[s] || lab[s]) continue;
    const id = boxes.length;
    const box = { x0: W, y0: H, x1: 0, y1: 0, area: 0 };
    lab[s] = id;
    stack.push(s);
    while (stack.length) {
      const k = stack.pop()!;
      const px = k % W, py = (k - px) / W;
      box.area++;
      if (px < box.x0) box.x0 = px;
      if (px > box.x1) box.x1 = px;
      if (py < box.y0) box.y0 = py;
      if (py > box.y1) box.y1 = py;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx, ny = py + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const q = ny * W + nx;
          if (ink[q] && !lab[q]) (lab[q] = id), stack.push(q);
        }
    }
    boxes.push(box);
  }
  const dims = boxes.map((b) => ({ h: b.y1 - b.y0 + 1, w: b.x1 - b.x0 + 1, area: b.area }));
  const writing = (i: number, smallOk: boolean) => {
    const { h, w, area } = dims[i];
    if (h < H * (smallOk ? 0.03 : 0.12)) return false; // specks (dots only count inside the line of writing)
    if (w > 6 * h && h < H * 0.25) return false; // flat runs: a ruled line
    if (area > 0.55 * h * w && h > H * 0.3 && w > h * 0.5) return false; // a solid blob: shadow
    return true;
  };
  const big = boxes.map((_, i) => i > 0 && writing(i, false));

  // the main band of writing: rows of pixels around the busiest one
  const prof = new Uint32Array(H);
  for (let j = 0; j < n; j++) if (lab[j] && big[lab[j]]) prof[(j / W) | 0]++;
  let peak = 0;
  for (let y = 1; y < H; y++) if (prof[y] > prof[peak]) peak = y;
  if (!prof[peak]) return null;
  const thr = prof[peak] * 0.04;
  let top = peak, bot = peak;
  while (top > 0 && prof[top - 1] > thr) top--;
  while (bot < H - 1 && prof[bot + 1] > thr) bot++;
  const bandH = bot - top + 1;

  // keep writing that reaches into the band, and small marks (dots, colons) inside it
  let ids: number[] = [];
  for (let i = 1; i < boxes.length; i++) {
    const b = boxes[i];
    if (b.y1 < top || b.y0 > bot) continue;
    if (big[i] || (writing(i, true) && b.y0 >= top - 2 && b.y1 <= bot + 2)) ids.push(i);
  }
  // a thin upright bar (the card's edge) or a dot only counts if it's near the rest of the writing
  const solid = (i: number) => !(dims[i].w < dims[i].h * 0.2 && dims[i].h > H * 0.4) && dims[i].h >= H * 0.12;
  const core = ids.filter(solid);
  const gap = (i: number) => {
    let g = Infinity;
    for (const j of core) if (j !== i) g = Math.min(g, Math.max(0, boxes[j].x0 - boxes[i].x1, boxes[i].x0 - boxes[j].x1));
    return g;
  };
  if (core.length) ids = ids.filter((i) => solid(i) || gap(i) < bandH * 1.2);
  if (!ids.length) return null;
  // groups of pieces separated by wide gaps: drop a group with little ink next to the main one (specks from a
  // shadow, a mark on the card), keeping real words even when far apart ("Wife:      Edith Whitmore")
  const sorted = [...ids].sort((a, b) => boxes[a].x0 - boxes[b].x0);
  const groups: number[][] = [];
  let right = -Infinity;
  for (const i of sorted) {
    if (!groups.length || boxes[i].x0 - right > bandH * 1.5) groups.push([]);
    groups[groups.length - 1].push(i);
    right = Math.max(right, boxes[i].x1);
  }
  if (groups.length > 1) {
    const inkOf = (g: number[]) => g.reduce((t, i) => t + boxes[i].area, 0);
    const most = Math.max(...groups.map(inkOf));
    ids = groups.filter((g) => inkOf(g) >= most * 0.15).flat();
  }
  const keep = new Uint8Array(boxes.length);
  for (const i of ids) keep[i] = 1;

  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (const i of ids) {
    const b = boxes[i];
    x0 = Math.min(x0, b.x0), y0 = Math.min(y0, b.y0), x1 = Math.max(x1, b.x1), y1 = Math.max(y1, b.y1);
  }
  const pad = Math.max(4, Math.round((y1 - y0) / 6));
  x0 = Math.max(0, x0 - pad), y0 = Math.max(0, y0 - pad), x1 = Math.min(W - 1, x1 + pad), y1 = Math.min(H - 1, y1 + pad);
  // white margin all round, as in the handwriting the model learnt from
  const m = Math.round((y1 - y0 + 1) / 4);
  const w = x1 - x0 + 1 + 2 * m, h = y1 - y0 + 1 + 2 * m;
  const rgb = new Uint8ClampedArray(w * h * 3).fill(255);
  for (let y = y0; y <= y1; y++)
    for (let xx = x0; xx <= x1; xx++) {
      const j = y * W + xx;
      if (!lab[j] || !keep[lab[j]]) continue;
      const v = Math.round(x[j] * 255);
      const o = ((y - y0 + m) * w + (xx - x0 + m)) * 3;
      rgb[o] = rgb[o + 1] = rgb[o + 2] = v;
    }
  return { rgb, w, h };
}

/** Cut a row out of the photo (with some room above and below), at most `maxH` pixels tall. */
export function cutRow(
  photo: ImageBitmap,
  box: { x0: number; y0: number; x1: number; y1: number },
  maxH = 160,
): { rgba: Uint8ClampedArray; w: number; h: number } {
  const ph = box.y1 - box.y0;
  const pad = Math.round(ph * 0.25);
  const sx = Math.max(0, Math.round(box.x0 - pad)), sy = Math.max(0, Math.round(box.y0 - pad));
  const sw = Math.min(photo.width - sx, Math.round(box.x1 - box.x0 + 2 * pad));
  const sh = Math.min(photo.height - sy, Math.round(ph + 2 * pad));
  const scale = Math.min(1, maxH / sh);
  const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(photo, sx, sy, sw, sh, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  c.width = c.height = 0; // free it now (Safari holds canvas memory for a while)
  return { rgba, w, h };
}
