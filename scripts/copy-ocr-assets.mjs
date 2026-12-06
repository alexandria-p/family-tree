// Copies the OCR engine + English language data into public/ocr so the site
// serves them itself (no third-party CDN; the photo never leaves the browser).
import { cpSync, mkdirSync, readdirSync } from 'node:fs';

const out = 'public/ocr';
mkdirSync(out, { recursive: true });
cpSync('node_modules/tesseract.js/dist/worker.min.js', `${out}/worker.min.js`);
for (const f of readdirSync('node_modules/tesseract.js-core')) {
  if (/^tesseract-core.*lstm\.wasm\.js$/.test(f)) cpSync(`node_modules/tesseract.js-core/${f}`, `${out}/${f}`);
}
cpSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', `${out}/eng.traineddata.gz`);
// Handwriting reader runtime (onnxruntime for the browser, as shipped with @huggingface/transformers). The model
// itself is committed in public/trocr/Xenova/ (see .github/workflows/fetch-handwriting-model.yml).
const ort = 'public/trocr/ort';
mkdirSync(ort, { recursive: true });
for (const f of readdirSync('node_modules/@huggingface/transformers/dist')) {
  if (/^ort-wasm.*\.(wasm|mjs)$/.test(f)) cpSync(`node_modules/@huggingface/transformers/dist/${f}`, `${ort}/${f}`);
}
console.log('OCR assets copied to', out, 'and', ort);
