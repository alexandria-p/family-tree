import { prepareForOcr, type Prepared } from './ocrPrep';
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
  /** The first reading (Tesseract), when the handwriting reader's was used instead. */
  firstReading?: string;
}

/** Text that looks like real writing rather than a misread texture: mostly letters/digits, some real words. */
export function looksLikeWriting(text: string, confidence: number): boolean {
  const t = text.replace(/\s+/g, ' ').trim();
  const letters = (t.match(/[A-Za-z0-9]/g) ?? []).length;
  if (letters < 2) return false;
  // at least one real word or number (not just fragments like "ER i i")
  if (!t.split(' ').some((w) => w.replace(/[^A-Za-z0-9]/g, '').length >= 3)) return false;
  if (letters / t.replace(/ /g, '').length < 0.6) return false;
  // nonsense rows are many 1–2 letter fragments
  const words = t.split(' ');
  const short = words.filter((w) => w.replace(/[^A-Za-z0-9]/g, '').length <= 2).length;
  if (words.length >= 4 && short / words.length > 0.5) return false;
  // Tesseract's confidence is unreliable for handwriting (a perfectly read "Geologist" can score 1), so only
  // rows that are both low-confidence and short are dropped
  return confidence >= 5 || letters >= 6;
}

export async function recognizeRows(
  image: Blob,
  onProgress?: (p: number, status: string) => void,
  opts: { psm?: string; handwriting?: boolean } = {},
): Promise<{ text: string; rows: OcrRow[]; prepared: Prepared | null }> {
  const { createWorker } = await import('tesseract.js');
  const base = `${import.meta.env.BASE_URL}ocr`;
  onProgress?.(0, 'preparing photo');
  // crop to the card and clean up the background first (see ocrPrep.ts)
  const prepared = await prepareForOcr(image);
  const passes = opts.psm ? [opts.psm] : ['3', '11'];
  let pass = 0;
  const worker = await createWorker('eng', 1, {
    workerPath: `${base}/worker.min.js`,
    corePath: base,
    langPath: base,
    // one progress bar across both readings
    logger: (m) => onProgress?.(m.status === 'recognizing text' ? (pass + (m.progress ?? 0)) / passes.length : (m.progress ?? 0), m.status),
  });
  try {
    const picture = prepared?.image ?? image;
    // positions in the cleaned-up picture → positions in the photo shown on screen
    const map = (b: OcrRow['bbox']): OcrRow['bbox'] => {
      if (!prepared) return b;
      const { crop, scale } = prepared;
      return { x0: crop.x + b.x0 / scale, y0: crop.y + b.y0 / scale, x1: crop.x + b.x1 / scale, y1: crop.y + b.y1 / scale };
    };
    const lines: { text: string; bbox: OcrRow['bbox']; confidence: number }[] = [];
    const read = async (psm: string) => {
      await worker.setParameters({ tessedit_pageseg_mode: psm as never });
      const { data } = await worker.recognize(picture, {}, { text: true, blocks: true });
      const found: typeof lines = [];
      for (const b of data.blocks ?? [])
        for (const par of b.paragraphs)
          for (const l of par.lines) {
            // ruled-line fragments read as dashes/underscores at either end
            const text = l.text.replace(/\s+/g, ' ').replace(/^[\s_—–\-=~.,|]+|[\s_—–\-=~,|]+$/g, '').trim();
            if (text && looksLikeWriting(text, l.confidence)) found.push({ text, bbox: l.bbox, confidence: l.confidence });
          }
      return found;
    };
    // Handwriting is read inconsistently, so read twice: as a page, then as scattered text, and add any line the
    // second reading found that the first missed (a line that doesn't overlap one already found).
    const overlaps = (a: OcrRow['bbox'], b: OcrRow['bbox']) => {
      const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      return ix > 0 && iy > 0.4 * Math.min(a.y1 - a.y0, b.y1 - b.y0);
    };
    for (; pass < passes.length; pass++)
      for (const l of await read(passes[pass])) if (!lines.some((m) => overlaps(m.bbox, l.bbox))) lines.push(l);
    lines.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
    const rows: OcrRow[] = lines.map((l, i) => ({ id: `r${i}`, text: l.text, bbox: map(l.bbox), confidence: l.confidence }));
    await worker.terminate();
    if (opts.handwriting !== false) await rereadHandwriting(image, rows, onProgress);
    return { text: rows.map((r) => r.text).join('\n'), rows, prepared };
  } finally {
    await worker.terminate().catch(() => {});
  }
}

/**
 * Read each row again with the handwriting reader (handwriting.ts), which is far better at handwritten capitals
 * than Tesseract. Its reading replaces Tesseract's when it looks like writing. If the reader can't load (very old
 * browser), Tesseract's readings stay.
 */
const PRINTED_CONFIDENCE = 80;

async function rereadHandwriting(photoBlob: Blob, rows: OcrRow[], onProgress?: (p: number, status: string) => void) {
  if (!rows.length) return;
  try {
    const { loadHandwritingReader, cutRow, cleanRow, tidyReading } = await import('./handwriting');
    onProgress?.(0, 'loading handwriting reader');
    const read = await loadHandwritingReader((p) => onProgress?.(p, 'loading handwriting reader'));
    const photo = await createImageBitmap(photoBlob);
    try {
      for (let i = 0; i < rows.length; i++) {
        onProgress?.(i / rows.length, 'reading handwriting');
        // Printed or typed rows come back from Tesseract with high confidence (90+; handwriting rarely passes
        // 60) and TrOCR, which only knows handwriting, tends to read them worse: keep those as they are.
        if (rows[i].confidence >= PRINTED_CONFIDENCE) continue;
        const cut = cutRow(photo, rows[i].bbox);
        const clean = cleanRow(cut.rgba, cut.w, cut.h);
        if (!clean) continue;
        const text = tidyReading(await read(clean.rgb, clean.w, clean.h));
        if (text && looksLikeWriting(text, 100) && text !== rows[i].text) {
          rows[i].firstReading = rows[i].text;
          rows[i].text = text;
        }
      }
    } finally {
      photo.close?.();
    }
    onProgress?.(1, 'reading handwriting');
  } catch (e) {
    console.warn('Handwriting reader unavailable; keeping the first reading', e);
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
  /** People named on the card ("Wife: Edith Whitmore (née Hale)"), each becoming their own card, connected. */
  relatives: Relative[];
}

export type RelRole = 'spouse' | 'partner' | 'parent' | 'child' | 'sibling';

export interface Relative {
  /** The word used on the card, e.g. "Wife" (shown to the user) */
  label: string;
  role: RelRole;
  firstName: string;
  middleName: string;
  /** nickname: Edith "Edie" Whitmore, or a "Known as: Edie" line under theirs */
  knownAs: string;
  surname: string;
  maidenName: string;
  gender: Gender;
  birth: FuzzyDate;
  death: FuzzyDate;
  /** anything else written about them */
  notes: string;
  /** what to do: make a new card, connect to a card already on the board, or just keep it as a note */
  action: 'new' | 'existing' | 'note';
  existingId?: string;
}

/** Relationship words → role and the relative's gender (wife → spouse, female). Plurals too ("Children", "Sons"). */
const RELATION_WORDS: [RegExp, RelRole, Gender][] = [
  [/^(wife|wives)$/i, 'spouse', 'female'],
  [/^husbands?$/i, 'spouse', 'male'],
  [/^(spouse|married|married to)$/i, 'spouse', 'unknown'],
  [/^(partners?|fianc[ée]e?s?)$/i, 'partner', 'unknown'],
  [/^(mother|mum|mom)$/i, 'parent', 'female'],
  [/^(father|dad)$/i, 'parent', 'male'],
  [/^parents?$/i, 'parent', 'unknown'],
  [/^daughters?$/i, 'child', 'female'],
  [/^sons?$/i, 'child', 'male'],
  [/^(child|children|kids?)$/i, 'child', 'unknown'],
  [/^sisters?$/i, 'sibling', 'female'],
  [/^brothers?$/i, 'sibling', 'male'],
  [/^(siblings?)$/i, 'sibling', 'unknown'],
];
export const relationOf = (title: string): { role: RelRole; gender: Gender } | null => {
  // "Stepson", "Half-sister", "Twin brother" are still a son, a sister, a brother
  const t = title.trim().replace(/^(step|half|twin)[\s-]*/i, '');
  for (const [re, role, gender] of RELATION_WORDS) if (re.test(t)) return { role, gender };
  return null;
};

/**
 * "Edith Whitmore (née Hale)\nb. 1950" → one relative; "Tom, Ann and Sue" (children, siblings) → three.
 * Dates go to birth/death, "née X" to the maiden name, anything else to notes.
 */
export function parseRelatives(label: string, role: RelRole, gender: Gender, text: string): Relative[] {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  // one label per person: "Children: Tom and Ann" → Child, Child
  const single = label.replace(/^children$/i, 'Child').replace(/^(sons|daughters|brothers|sisters|parents|partners|husbands|siblings)$/i, (w) => w.slice(0, -1)).replace(/^wives$/i, 'Wife');
  const make = (nameText: string): Relative => {
    const maiden = nameText.match(/\(?\s*n[eéèêë]{2}\s+([^)]*)\)?/i);
    const quoted = nameText.match(QUOTED_NICK);
    const w = cleanName(nameText.replace(/\(?\s*n[eéèêë]{2}\s+[^)]*\)?/i, '').replace(QUOTED_NICK, ' ').replace(/\(.*?\)/g, ' '));
    return {
      label: single, role, gender,
      firstName: w.length > 1 ? w[0] : w[0] ?? '',
      middleName: w.length > 2 ? w.slice(1, -1).join(' ') : '',
      knownAs: quoted ? cleanName(quoted[1] ?? quoted[2]).join(' ') : '',
      surname: w.length > 1 ? w[w.length - 1] : '',
      maidenName: maiden ? cleanName(maiden[1]).join(' ') : '',
      birth: {}, death: {}, notes: '', action: 'new',
    };
  };
  const [first, ...rest] = lines;
  // several names in one line: only for children/siblings ("Tom, Ann and Sue")
  const names = role === 'child' || role === 'sibling' ? first.split(/\s*(?:,|&|\band\b)\s*/i).filter((x) => cleanName(x).length) : [first];
  const people = names.map(make);
  const one = people.length === 1 ? people[0] : null;
  for (const l of rest) {
    const nee = l.match(/^\(?\s*n[eéèêë]{2}\s+([^)]*)\)?$/i);
    const nick = l.match(KNOWN_AS_LINE) ?? l.match(QUOTED_ONLY);
    if (one && nick) {
      one.knownAs = cleanName(nick[1]).join(' ');
      continue;
    }
    const date = findDate(l);
    if (one && nee) one.maidenName = cleanName(nee[1]).join(' ');
    else if (one && date && /\b(d\.|died|death|dec)/i.test(l)) one.death = date;
    else if (one && date) one.birth = date;
    else for (const p of people) p.notes = [p.notes, l].filter(Boolean).join('\n');
  }
  // a wife's maiden name: if she's only got her married surname, fine; if only "née", use it as her surname too
  for (const p of people) if (!p.surname && p.maidenName) p.surname = p.maidenName;
  return people;
}

export const emptyRecord = (): ParsedRecord => ({
  firstName: '', middleName: '', knownAs: '', surname: '', maidenName: '', gender: 'unknown',
  birth: {}, death: {}, jobs: [], sections: [], relatives: [],
});

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const EST = /\b(c\.|ca\.?|circa|abt\.?|about|approx\.?|est\.?|~)\s*$/i;

/** Find the first date in a string. Supports 12/03/1890, 12 March 1890, March 12, 1890, March 1890, 1890. */
/** Handwriting misreads inside numbers: "199%" → "1998", "l9O2" → "1902". Only touches number-like words. */
const DIGIT_LOOKALIKES: Record<string, string> = { O: '0', o: '0', D: '0', l: '1', I: '1', '|': '1', i: '1', Z: '2', z: '2', S: '5', s: '5', $: '5', G: '6', b: '6', T: '7', B: '8', '&': '8', '%': '8', g: '9', q: '9' };
export function fixDigits(s: string): string {
  return s.replace(/[0-9OoDlIi|ZzSs$GbTB&%gq]{4}/g, (w) => {
    const digits = (w.match(/\d/g) ?? []).length;
    return digits >= 2 ? w.replace(/\D/g, (c) => DIGIT_LOOKALIKES[c] ?? c) : w;
  });
}

export function findDate(input: string): FuzzyDate | null {
  const s = fixDigits(input);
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

/** a nickname in quotes inside a name: Robert "Bob" Smith / Robert 'Bob' Smith */
const QUOTED_NICK = /["“”‘’]([^"“”‘’]{2,})["“”‘’]|(?:^|\s)'([^']{2,})'(?=\s|$)/;
/** "Known as: Edie", "Nickname - Em", "aka Em" */
/** a line that is only a nickname in quotes: "Em" */
const QUOTED_ONLY = /^[^A-Za-z"“”‘’']{0,3}["“”‘’']\s*([A-Za-z][A-Za-z .'-]{0,30}?)\s*["“”‘’']\W*$/;
const KNOWN_AS_LINE = /^(?:known\s+as|nick\s*names?|preferred\s+names?|called|a\.?k\.?a\.?)[\s:;.,\-–]+(.+)$/i;

const cap = (w: string) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w);
const cleanName = (s: string) =>
  s
    .replace(/[^A-Za-z' -]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 || /^[A-Z]$/.test(w))
    .map(cap);


// ---------------------------------------------------------------------------
// Relationship words on a row ("Wife: Edith Whitmore", "SON - Tom", "Daughter of John Smith")

/** Words for a relative, each with the section title it becomes (plurals stay plural so several names split). */
const RELATIVE_WORDS: [string[], string][] = [
  [['wife'], 'Wife'], [['wives'], 'Wives'],
  [['husband'], 'Husband'], [['husbands'], 'Husbands'],
  [['spouse', 'married'], 'Spouse'],
  [['partner', 'fiance', 'fiancee', 'fiancé', 'fiancée'], 'Partner'], [['partners'], 'Partners'],
  [['mother', 'mum', 'mom', 'mam', 'mama', 'mamma', 'mummy', 'mommy'], 'Mother'],
  [['father', 'dad', 'papa', 'daddy'], 'Father'],
  [['parent', 'parents'], 'Parents'],
  [['son'], 'Son'], [['sons'], 'Sons'],
  [['daughter'], 'Daughter'], [['daughters'], 'Daughters'],
  [['child', 'kid'], 'Child'], [['children', 'kids', 'issue'], 'Children'],
  [['sister'], 'Sister'], [['sisters'], 'Sisters'],
  [['brother'], 'Brother'], [['brothers'], 'Brothers'],
  [['sibling'], 'Sibling'], [['siblings'], 'Siblings'],
];
/** "X of / to <name>": the named person's relationship to this one is the other way round. */
const OF_PHRASES: Record<string, string> = {
  son: 'Parents', daughter: 'Parents', child: 'Parents', stepson: 'Parents', stepdaughter: 'Parents',
  father: 'Children', mother: 'Children', parent: 'Children',
  wife: 'Husband', widow: 'Husband', husband: 'Wife', widower: 'Wife', married: 'Spouse', spouse: 'Spouse',
  brother: 'Siblings', sister: 'Siblings', sibling: 'Siblings',
};
/** Real words close to a relationship word ("Laughter" ≈ "Daughter", "Marked" ≈ "Married"): never read as one. */
const NOT_RELATIVES = new Set(['wise', 'wire', 'wide', 'wine', 'wipe', 'wild', 'will', 'wish', 'with', 'wifi', 'hush', 'husbandry', 'marked', 'marries', 'marred', 'mailed', 'parted', 'patent', 'parental', 'partier', 'motor', 'smother', 'farther', 'feather', 'fathom', 'sitter', 'sifter', 'sisterly', 'brothel', 'brothy', 'broth', 'daughtery', 'chilled', 'chiller', 'siblingly', 'spruce', 'spouses', 'issued']);

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/**
 * The section title for a relationship word, allowing for a misread letter or two when `loose`
 * ("Wite", "Husbnd", "Daugther"); only exact matches otherwise. Step-, half- and twin- are kept in the title.
 */
function relativeTitle(word: string, loose: boolean): string | null {
  const w = word.toLowerCase().replace(/[’']/g, '');
  const pre = w.match(/^(step|half|twin)-?/)?.[1] ?? '';
  const core = w.slice(w.match(/^(step|half|twin)-?/)?.[0].length ?? 0);
  const titled = (t: string) => (pre === 'step' ? 'Step' + t.toLowerCase() : pre === 'half' ? 'Half-' + t.toLowerCase() : pre === 'twin' ? 'Twin ' + t.toLowerCase() : t);
  for (const [words, title] of RELATIVE_WORDS) if (words.includes(core)) return titled(title);
  // a misread word: same first letter (readers rarely get that wrong), one letter off, two for long words
  if (!loose || core.length < 4 || NOT_RELATIVES.has(core)) return null;
  for (const [words, title] of RELATIVE_WORDS)
    for (const x of words)
      if (x.length >= 4 && x[0] === core[0] && editDistance(core, x) <= (x.length >= 8 ? 2 : 1)) return titled(title);
  return null;
}

/**
 * A row that starts with a relationship word: "Wife: Edith Whitmore", "SON - Tom", "Husband John Price" (no colon:
 * only the exact word), "Wite: Edith" (misread: only with a colon or dash after it), "Daughter of John Smith".
 * `value` is what follows; it may be empty ("Children:" with the names on the rows below).
 */
export function relativeLabel(text: string): { title: string; value: string } | null {
  const m = text.trim().match(/^(\p{L}[\p{L}’'-]{1,15})(?:\s+(of|to)(?![\p{L}]))?\s*([:;.,=~|\-–—]*)\s*(.*)$/u);
  if (!m) return null;
  const [, word, joiner, sep, rest] = m;
  if (/\d/.test(rest.slice(0, 1))) return null; // "Son 1950"…: not a name after it
  if (joiner) {
    const t = OF_PHRASES[word.toLowerCase()] ?? (joiner.toLowerCase() === 'to' && /^married$/i.test(word) ? 'Spouse' : undefined);
    return t && /[A-Za-z]/.test(rest) ? { title: t, value: rest.trim() } : null;
  }
  const hasSep = sep.length > 0;
  // without a colon or dash, only an exact word followed by a name ("Wife Edith Whitmore"); never a lone word
  const title = relativeTitle(word, hasSep);
  if (!title) return null;
  if (!hasSep && !/^[A-Za-z(]/.test(rest)) return null;
  if (!rest && !hasSep) return null;
  return { title, value: rest.trim() };
}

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
  [/^(?:n[eéèêë]{2}(?![A-Za-zÀ-ÿ])|maiden(?:\s*name)?)/i, 'maidenName'],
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
const isGender = (t: string) => GENDER_RE.test(t.replace(/[^A-Za-z.]/g, ''));
/** A single word that reads like an occupation: Geologist, Farmer, Tailor, Blacksmith, Seamstress… */
const JOB_WORD = /^[A-Za-z]{4,}(ist|er|or|man|woman|maker|wright|smith|ian|ant|ent|ess|eer|ary|ic)$/i;
/** "(née Hale)" or any bracketed note on its own line (stray marks in front are ignored) */
const FOLLOW_ON = /^[^A-Za-z(]{0,3}(\(.*\)?|n[eéèêë]{2}(?![A-Za-zÀ-ÿ]).*)$/i;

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
  let prevLabel: Assignment | null = null;
  /** a relationship label with nothing after it ("Children:"): the next unlabelled row holds the names */
  let waiting: Target | null = null;
  for (const r of rows) {
    // a relationship word, in this reading or the other one ("Wife:" dropped by one reader but not the other)
    const rel = relativeLabel(r.text) ?? (r.firstReading ? relativeLabel(r.firstReading) : null);
    if (rel) {
      const own = relativeLabel(r.text);
      const value = own ? own.value : r.text.trim(); // the label came from the other reading: this one is just the name
      out[r.id] = { target: `section:${rel.title}`, value };
      waiting = value ? null : out[r.id].target;
      prevLabel = out[r.id];
      continue;
    }
    const a0 = fromLabel(r.text);
    if (waiting && !a0) {
      out[r.id] = { target: waiting, value: r.text.trim() };
      waiting = null;
      prevLabel = out[r.id];
      continue;
    }
    waiting = null;
    const a = a0;
    // "b. 1928" right under "Husband: John Price" is the husband's, not this person's
    if (a && (a.target === 'birth' || a.target === 'death' || a.target === 'knownAs') && prevLabel && prevLabel.target.startsWith('section:') && relationOf(prevLabel.target.slice(8)))
      out[r.id] = { target: prevLabel.target, value: r.text.trim() };
    else if (a) take(r.id, a);
    // a nickname or (née …) line in between doesn't break the link to the relative above
    if (a || !(FOLLOW_ON.test(r.text.trim()) || QUOTED_ONLY.test(r.text.trim()))) prevLabel = out[r.id] ?? a;
  }
  // the name: prefer a line of 2–4 words (a name) over a single word (often a job or a place)
  const nameLike = (t: string) => !/\d/.test(t) && !isGender(t) && !/\bn[eéèêë]{2}(?![A-Za-zÀ-ÿ])/i.test(t) && cleanName(t).length >= 1;
  if (!used.has('fullName') && !used.has('firstName') && !used.has('surname')) {
    const nameRow =
      rows.find((r) => !out[r.id] && nameLike(r.text) && cleanName(r.text).length >= 2 && cleanName(r.text).length <= 4) ??
      rows.find((r) => !out[r.id] && nameLike(r.text) && !JOB_WORD.test(r.text.trim()));
    if (nameRow) take(nameRow.id, { target: 'fullName', value: nameRow.text.trim() });
  }
  // then the other unlabelled rows by content, in reading order
  let prev: Assignment | undefined;
  for (const r of rows) {
    if (out[r.id]) {
      prev = out[r.id];
      continue;
    }
    const t = r.text.trim();
    // "(née Hale)" under "Wife: Edith Whitmore" is the wife's maiden name, not this person's: keep it with that line
    if ((FOLLOW_ON.test(t) || QUOTED_ONLY.test(t)) && prev && prev.target.startsWith('section:')) out[r.id] = { target: prev.target, value: t.replace(/^[^A-Za-z("“”‘’']+/, '') };
    else if (QUOTED_ONLY.test(t) && !used.has('knownAs')) take(r.id, { target: 'knownAs', value: t.match(QUOTED_ONLY)![1] });
    else if (isGender(t) && !used.has('gender')) take(r.id, { target: 'gender', value: t.replace(/[^A-Za-z]/g, '') });
    else if (/\bn[eéèêë]{2}(?![A-Za-zÀ-ÿ])/i.test(t) && !used.has('maidenName'))
      take(r.id, { target: 'maidenName', value: t.replace(/.*\bn[eéèêë]{2}(?![A-Za-zÀ-ÿ])[\s:]*/i, '').replace(/[()]/g, '').trim() });
    else if (findDate(t) && /\d/.test(t)) {
      const target: Target = /\b(died|d\.|death|buried)/i.test(t) || used.has('birth') ? 'death' : 'birth';
      if (!used.has(target)) take(r.id, { target, value: t });
      else out[r.id] = { target: 'ignore', value: t };
    } else if (!/\d/.test(t) && JOB_WORD.test(t.replace(/[^A-Za-z]/g, ''))) take(r.id, { target: 'job', value: t.replace(/[^A-Za-z ]/g, '').trim() });
    else out[r.id] = { target: 'ignore', value: t };
    prev = out[r.id];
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
    const quoted = QUOTED_NICK;
    const q = a.target === 'fullName' || a.target === 'firstName' ? v.match(quoted) : null;
    if (q && !rec.knownAs) rec.knownAs = cleanName(q[1] ?? q[2]).join(' ');
    const name = q ? v.replace(quoted, ' ') : v;
    switch (a.target) {
      case 'fullName': {
        const w = cleanName(name.replace(/\bn[eéèêë]{2}(?![A-Za-zÀ-ÿ]).*$/i, '')).filter((x) => !/^(Mr|Mrs|Miss|Ms|Dr|Rev)$/i.test(x));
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
  // sections titled with a relationship ("Wife", "Father", "Children") become people of their own
  rec.sections = rec.sections.filter((sec) => {
    const rel = relationOf(sec.title);
    if (!rel) return true;
    const found = parseRelatives(cap(sec.title), rel.role, rel.gender, sec.text);
    // "Children: Tom, Ann" → the family surname; brothers/sisters → this person's birth surname
    for (const x of found)
      if (!x.surname) x.surname = rel.role === 'child' ? rec.surname : rel.role === 'sibling' ? rec.maidenName || rec.surname : '';
    rec.relatives.push(...found);
    return !found.length;
  });
  return rec;
}
