import type { FuzzyDate, Gender } from './types';

/**
 * On-device OCR with Tesseract.js. The image never leaves the browser.
 * The OCR engine + English language data are served from this site (public/ocr,
 * copied in by scripts/copy-ocr-assets.mjs) — no third-party CDN.
 */
export interface OcrRow {
  id: string;
  text: string;
  /** Position in the image, in image pixels. */
  bbox: { x0: number; y0: number; x1: number; y1: number };
  confidence: number;
}

export async function recognizeRows(
  image: Blob,
  onProgress?: (p: number, status: string) => void,
): Promise<{ text: string; rows: OcrRow[] }> {
  const { createWorker } = await import('tesseract.js');
  const base = `${import.meta.env.BASE_URL}ocr`;
  const worker = await createWorker('eng', 1, {
    workerPath: `${base}/worker.min.js`,
    corePath: base,
    langPath: base,
    logger: (m) => onProgress?.(m.progress ?? 0, m.status),
  });
  try {
    const { data } = await worker.recognize(image, {}, { text: true, blocks: true });
    const rows: OcrRow[] = [];
    for (const b of data.blocks ?? [])
      for (const par of b.paragraphs)
        for (const l of par.lines) {
          const text = l.text.trim();
          if (text) rows.push({ id: `r${rows.length}`, text, bbox: l.bbox, confidence: l.confidence });
        }
    return { text: data.text, rows };
  } finally {
    await worker.terminate();
  }
}

export interface ParsedRecord {
  firstName: string;
  middleName: string;
  knownAs: string;
  surname: string;
  maidenName: string;
  gender: Gender;
  birth: FuzzyDate;
  death: FuzzyDate;
  jobs: string[];
  sections: { title: string; text: string }[];
}

export const emptyRecord = (): ParsedRecord => ({
  firstName: '', middleName: '', knownAs: '', surname: '', maidenName: '', gender: 'unknown',
  birth: {}, death: {}, jobs: [], sections: [],
});

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const EST = /\b(c\.|ca\.?|circa|abt\.?|about|approx\.?|est\.?|~)\s*$/i;

/** Find the first date in a string. Supports 12/03/1890, 12 March 1890, March 12, 1890, March 1890, 1890. */
export function findDate(s: string): FuzzyDate | null {
  const patterns: [RegExp, (m: RegExpMatchArray) => FuzzyDate][] = [
    // dd/mm/yyyy or dd-mm-yyyy or dd.mm.yyyy (day first, as used in AU/UK records)
    [/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/, (m) => ({ day: +m[1], month: +m[2], year: +m[3] })],
    // 12 March 1890 / 12th Mar. 1890
    [
      /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/,
      (m) => ({ day: +m[1], month: MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()], year: +m[3] }),
    ],
    // March 12, 1890
    [
      /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/,
      (m) => ({ day: +m[2], month: MONTHS[m[1].slice(0, 3).toLowerCase()], year: +m[3] }),
    ],
    // March 1890
    [/\b([A-Za-z]{3,9})\.?\s+(\d{4})\b/, (m) => ({ month: MONTHS[m[1].slice(0, 3).toLowerCase()], year: +m[2] })],
    // 1890
    [/\b(1[5-9]\d{2}|20\d{2})\b/, (m) => ({ year: +m[1] })],
  ];
  for (const [re, build] of patterns) {
    const m = s.match(re);
    if (!m) continue;
    const d = build(m);
    if ('month' in d && !(d.month! >= 1 && d.month! <= 12)) continue; // e.g. "abt 1890" isn't a month
    if (d.day !== undefined && !(d.day >= 1 && d.day <= 31)) continue;
    const before = s.slice(0, m.index);
    if (EST.test(before)) d.estimated = true;
    return d;
  }
  return null;
}

const cap = (w: string) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w);
const cleanName = (s: string) =>
  s
    .replace(/[^A-Za-z' -]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 || /^[A-Z]$/.test(w))
    .map(cap);


// ---------------------------------------------------------------------------
// Row → field matching

/** Where a row's text goes. `section:<title>` puts it in a custom section with that title. */
export type Target =
  | 'ignore'
  | 'fullName'
  | 'firstName'
  | 'middleName'
  | 'knownAs'
  | 'surname'
  | 'maidenName'
  | 'gender'
  | 'birth'
  | 'death'
  | 'job'
  | `section:${string}`;

export const TARGET_LABELS: Record<Exclude<Target, `section:${string}`>, string> = {
  ignore: "Don't use",
  fullName: 'Full name (first, middle, surname)',
  firstName: 'First name',
  middleName: 'Middle name(s)',
  knownAs: 'Known as (nickname)',
  surname: 'Surname',
  maidenName: 'Maiden name',
  gender: 'Gender',
  birth: 'Birth date',
  death: 'Death date',
  job: 'Job',
};

export interface Assignment {
  target: Target;
  /** Text to use (the row text with any label like "Born:" removed). Editable by the user. */
  value: string;
}

const LABELS: [RegExp, Target][] = [
  [/^(?:full\s+)?name/i, 'fullName'],
  [/^(?:first|given|christian|fore)\s*names?/i, 'firstName'],
  [/^middle\s*names?/i, 'middleName'],
  [/^(?:known\s+as|nick\s*names?|preferred\s+names?|called|a\.?k\.?a\.?)/i, 'knownAs'],
  [/^(?:surname|last\s*name|family\s*name)/i, 'surname'],
  [/^(?:n[ée]e|maiden(?:\s*name)?)/i, 'maidenName'],
  [/^(?:gender|sex)/i, 'gender'],
  [/^(?:born|birth|date of birth|dob|b\.)/i, 'birth'],
  [/^(?:died|death|date of death|dod|deceased|d\.)/i, 'death'],
  [/^(?:occupation|job|trade|profession|work)/i, 'job'],
];

/** Method 1: "Label: value". Returns the target and the value with the label removed. */
function fromLabel(text: string): Assignment | null {
  for (const [re, target] of LABELS) {
    const m = text.match(re);
    if (m) {
      const value = text.slice(m[0].length).replace(/^[\s:;.,\-–]+/, '').trim();
      return { target, value };
    }
  }
  // Any other "Something: value" becomes a custom section titled "Something"
  const custom = text.match(/^([A-Za-z][A-Za-z '’-]{1,30}?)\s*:\s*(.+)$/);
  if (custom) return { target: `section:${cap(custom[1].trim())}`, value: custom[2].trim() };
  return null;
}

const GENDER_RE = /^(f|m|female|male|woman|man|girl|boy)\.?$/i;

/**
 * First pass at matching rows to fields.
 * Labelled rows ("Born: 1891") use the label; unlabelled rows (one value per row) are
 * matched by what they look like and their order: name first, then dates (birth, then death).
 */
export function autoAssign(rows: OcrRow[]): Record<string, Assignment> {
  const out: Record<string, Assignment> = {};
  const used = new Set<Target>();
  const take = (id: string, a: Assignment) => {
    out[id] = a;
    used.add(a.target);
  };
  // labelled rows first
  for (const r of rows) {
    const a = fromLabel(r.text);
    if (a) take(r.id, a);
  }
  // then unlabelled rows by content, in reading order
  for (const r of rows) {
    if (out[r.id]) continue;
    const t = r.text.trim();
    if (GENDER_RE.test(t) && !used.has('gender')) take(r.id, { target: 'gender', value: t });
    else if (/\bn[ée]e\b/i.test(t) && !used.has('maidenName'))
      take(r.id, { target: 'maidenName', value: t.replace(/.*\bn[ée]e\b[\s:]*/i, '') });
    else if (findDate(t) && /\d/.test(t)) {
      const target: Target = /\b(died|d\.|death|buried)/i.test(t) || used.has('birth') ? 'death' : 'birth';
      if (!used.has(target)) take(r.id, { target, value: t });
      else out[r.id] = { target: 'ignore', value: t };
    } else if (!/\d/.test(t) && cleanName(t).length >= 1 && !used.has('fullName') && !used.has('firstName') && !used.has('surname'))
      take(r.id, { target: 'fullName', value: t });
    else out[r.id] = { target: 'ignore', value: t };
  }
  return out;
}

const parseGender = (v: string): Gender =>
  /^(f|female|woman|girl)/i.test(v.trim()) ? 'female' : /^(m|male|man|boy)/i.test(v.trim()) ? 'male' : v.trim() ? 'other' : 'unknown';

/** Turn the user's row → field choices into card details. */
export function buildRecord(rows: OcrRow[], assign: Record<string, Assignment>): ParsedRecord {
  const rec = emptyRecord();
  for (const r of rows) {
    const a = assign[r.id];
    if (!a || a.target === 'ignore' || !a.value.trim()) continue;
    const v = a.value.trim();
    // a nickname in quotes inside a name: Robert "Bob" Smith (taken out before the name is split up)
    const quoted = /["“”‘’]([^"“”‘’]{2,})["“”‘’]|(?:^|\s)'([^']{2,})'(?=\s|$)/;
    const q = a.target === 'fullName' || a.target === 'firstName' ? v.match(quoted) : null;
    if (q && !rec.knownAs) rec.knownAs = cleanName(q[1] ?? q[2]).join(' ');
    const name = q ? v.replace(quoted, ' ') : v;
    switch (a.target) {
      case 'fullName': {
        const w = cleanName(name.replace(/\bn[ée]e\b.*$/i, '')).filter((x) => !/^(Mr|Mrs|Miss|Ms|Dr|Rev)$/i.test(x));
        if (w.length === 1) rec.surname = w[0];
        else if (w.length > 1) {
          rec.firstName = w[0];
          rec.middleName = w.slice(1, -1).join(' ');
          rec.surname = w[w.length - 1];
        }
        break;
      }
      case 'firstName': {
        const w = cleanName(name);
        rec.firstName = w[0] ?? '';
        if (w.length > 1 && !rec.middleName) rec.middleName = w.slice(1).join(' ');
        break;
      }
      case 'middleName':
        rec.middleName = cleanName(v).join(' ');
        break;
      case 'knownAs':
        rec.knownAs = cleanName(v).join(' ');
        break;
      case 'surname':
        rec.surname = cleanName(v).join(' ');
        break;
      case 'maidenName':
        rec.maidenName = cleanName(v).join(' ');
        break;
      case 'gender':
        rec.gender = parseGender(v);
        break;
      case 'birth':
        rec.birth = findDate(v) ?? {};
        break;
      case 'death':
        rec.death = findDate(v) ?? {};
        break;
      case 'job':
        rec.jobs.push(cap(v));
        break;
      default: {
        const title = a.target.slice('section:'.length).trim() || 'Notes';
        const existing = rec.sections.find((s) => s.title === title);
        if (existing) existing.text += '\n' + v;
        else rec.sections.push({ title, text: v });
      }
    }
  }
  if (rec.maidenName && rec.gender === 'unknown') rec.gender = 'female';
  return rec;
}
