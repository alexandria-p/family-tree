/**
 * @mentions in chat messages and comments: a person using the app (`user`) or an index card (`card`).
 *
 * Stored in the message text as a token, `@[Shown name](u:<id>)` or `@[Shown name](c:<id>)`, so a mention
 * keeps pointing at the same person / card when names change (the current name is shown). While writing or
 * editing, the text box only shows "@Shown name"; the mentions picked from the list are kept alongside and
 * turned into tokens when the message is sent.
 */

export type MentionKind = 'user' | 'card';
export interface Mention {
  kind: MentionKind;
  id: string;
  /** The name as written in the text box (without "@"). */
  label: string;
}
export interface MentionOption extends Mention {
  /** Extra line in the list: "Uses the app" / the card's dates. */
  detail?: string;
  color?: string;
  initials?: string;
}
export type Segment = { text: string } | { mention: Mention };

const TOKEN = /@\[([^\]\n]{1,120})\]\((u|c):([A-Za-z0-9_-]{1,64})\)/g;
const clean = (label: string) => label.replace(/[\]\n]/g, '').trim();
const token = (m: Mention) => `@[${clean(m.label)}](${m.kind === 'user' ? 'u' : 'c'}:${m.id})`;

/** A stored message split into plain text and mentions. */
export function parseMessage(stored: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of stored.matchAll(TOKEN)) {
    if (m.index! > last) out.push({ text: stored.slice(last, m.index) });
    out.push({ mention: { kind: m[2] === 'u' ? 'user' : 'card', id: m[3], label: m[1] } });
    last = m.index! + m[0].length;
  }
  if (last < stored.length) out.push({ text: stored.slice(last) });
  return out;
}

/** The text box's text plus the mentions picked in it → the text to store. Longest names first, so "@Ann" doesn't eat "@Ann Lee". */
export function toStored(text: string, mentions: Mention[]): string {
  let s = text;
  const seen = new Set<string>();
  for (const m of [...mentions].sort((a, b) => b.label.length - a.label.length)) {
    const plain = '@' + m.label;
    if (seen.has(plain)) continue;
    seen.add(plain);
    // only whole names: not followed by more letters ("@Ann" in "@Annie" stays plain)
    s = s.replace(new RegExp(escape(plain) + '(?![\\p{L}\\p{N}])', 'gu'), () => token(m));
  }
  return s;
}

/** A stored message → what the text box shows, and the mentions in it (to edit a message). */
export function toEditable(stored: string): { text: string; mentions: Mention[] } {
  const mentions: Mention[] = [];
  const text = parseMessage(stored)
    .map((s) => {
      if ('text' in s) return s.text;
      mentions.push(s.mention);
      return '@' + s.mention.label;
    })
    .join('');
  return { text, mentions };
}

/** The text as it reads (mentions as "@Name"), e.g. for length checks or previews. */
export const plainText = (stored: string) => toEditable(stored).text;

/** Does this message mention this person (by account id)? */
export const mentionsUser = (stored: string, userId: string) =>
  parseMessage(stored).some((s) => 'mention' in s && s.mention.kind === 'user' && s.mention.id === userId);

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The "@…" being typed just before the caret, if any: "@" at the start or after a space / bracket,
 * followed by up to 40 characters with no new line (names have spaces, so a space doesn't end it).
 */
export function activeQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  if (at > 0 && !/[\s([{"'“‘]/.test(before[at - 1])) return null; // e.g. an e-mail address
  const query = before.slice(at + 1);
  if (query.length > 40 || /[\n@]/.test(query) || /\s{2}/.test(query)) return null;
  return { start: at, query };
}

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[“”"']/g, '')
    .toLowerCase();

/**
 * Options matching what's been typed after "@": every typed word must start a word of the name (in order
 * of typing, so "ed wh" finds Edith Whitmore). People using the app come first, then cards; within each,
 * names that start with what was typed come first.
 */
export function matchOptions(options: MentionOption[], query: string, max = 8): MentionOption[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  const scored = options
    .map((o) => {
      const name = norm(o.label);
      const nameWords = name.split(/[\s\-–—]+/);
      let from = 0;
      for (const w of words) {
        const i = nameWords.findIndex((nw, k) => k >= from && nw.startsWith(w));
        if (i < 0) return null;
        from = i + 1;
      }
      const score = (o.kind === 'user' ? 0 : 10) + (words.length && name.startsWith(words.join(' ')) ? 0 : 1);
      return { o, score };
    })
    .filter((x): x is { o: MentionOption; score: number } => x !== null)
    .sort((a, b) => a.score - b.score || a.o.label.localeCompare(b.o.label));
  return scored.slice(0, max).map((x) => x.o);
}
