import { diffTrees } from './cloud';
import type { Person, Relationship, SectionTemplate, Tree } from './types';

/**
 * Undo / redo of this person's own changes. Each entry holds, for every card, line and template a change
 * touched, how it was before and after (null = didn't exist). Undoing puts the "before" back, but only if
 * nothing touched has been changed by someone else since; otherwise it says so and leaves their work alone.
 */
interface Snap {
  people: Record<string, Person | null>;
  rels: Record<string, Relationship | null>;
  templates: Record<string, SectionTemplate | null>;
}
export interface UndoEntry {
  before: Snap;
  after: Snap;
  at: number;
  keys: string;
  /** Set for continuous changes (typing in one box, one drag): consecutive ones with the same value are one step. */
  merge?: string;
}

/** Steps kept. */
export const UNDO_LIMIT = 100;
/**
 * How long a step can be undone. Files removed by a change are only deleted for good after a little longer
 * than this (see retireDocFiles in storage.ts), so undoing a removal always brings its file back.
 */
export const UNDO_MAX_AGE_MS = 55 * 60 * 1000;
/** Typing in one box, or one drag, with pauses shorter than this is one step. */
const MERGE_MS = 1500;

const byId = <T extends { id: string }>(list: T[] | undefined, id: string) => list?.find((x) => x.id === id) ?? null;

export function entryFor(prev: Tree, next: Tree): UndoEntry | null {
  const d = diffTrees(prev, next);
  const people = [...d.people.upsert.map((p) => p.id), ...d.people.remove];
  const rels = [...d.relationships.upsert.map((r) => r.id), ...d.relationships.remove];
  const templates = [...d.templates.upsert.map((t) => t.id), ...d.templates.remove];
  if (!people.length && !rels.length && !templates.length) return null;
  const snap = (t: Tree): Snap => ({
    people: Object.fromEntries(people.map((id) => [id, t.people[id] ?? null])),
    rels: Object.fromEntries(rels.map((id) => [id, byId(t.relationships, id)])),
    templates: Object.fromEntries(templates.map((id) => [id, byId(t.templates, id)])),
  });
  return {
    before: snap(prev),
    after: snap(next),
    at: Date.now(),
    keys: [people.sort().join(','), rels.sort().join(','), templates.sort().join(',')].join('|'),
  };
}

/** Add a change to the history, folding it into the last step if it's a continuation of it. */
export function pushEntry(history: UndoEntry[], e: UndoEntry): UndoEntry[] {
  const last = history[history.length - 1];
  if (last && e.merge && last.merge === e.merge && last.keys === e.keys && e.at - last.at < MERGE_MS) {
    return [...history.slice(0, -1), { ...last, after: e.after, at: e.at }];
  }
  return [...history, e].slice(-UNDO_LIMIT);
}

/** Two steps made as one (e.g. a card from a photo: the card, its relatives and their lines). */
export function mergeEntries(a: UndoEntry, b: UndoEntry): UndoEntry {
  const merge = <T,>(x: Record<string, T>, y: Record<string, T>, keepFirst: boolean) => (keepFirst ? { ...y, ...x } : { ...x, ...y });
  const side = (x: Snap, y: Snap, keepFirst: boolean): Snap => ({
    people: merge(x.people, y.people, keepFirst),
    rels: merge(x.rels, y.rels, keepFirst),
    templates: merge(x.templates, y.templates, keepFirst),
  });
  // "before" is the earliest state of each thing, "after" the latest
  const before = side(a.before, b.before, true);
  const after = side(a.after, b.after, false);
  const keys = [Object.keys(after.people).sort().join(','), Object.keys(after.rels).sort().join(','), Object.keys(after.templates).sort().join(',')].join('|');
  return { before, after, at: b.at, keys, merge: b.merge ?? a.merge };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Is everything this step touched still as the step left it (nobody else has changed it since)? */
export function stillAsLeft(t: Tree, s: Snap): boolean {
  return (
    Object.entries(s.people).every(([id, p]) => same(t.people[id], p)) &&
    Object.entries(s.rels).every(([id, r]) => same(byId(t.relationships, id), r)) &&
    Object.entries(s.templates).every(([id, x]) => same(byId(t.templates, id), x))
  );
}

/** The tree with the things in `s` set back to how `s` has them. */
export function restore(t: Tree, s: Snap): Tree {
  const people = { ...t.people };
  for (const [id, p] of Object.entries(s.people)) {
    if (p) people[id] = p;
    else delete people[id];
  }
  const setList = <T extends { id: string }>(list: T[], m: Record<string, T | null>) => {
    const out = list.filter((x) => !(x.id in m));
    for (const [id, x] of Object.entries(m)) {
      if (!x) continue;
      const at = list.findIndex((y) => y.id === id);
      if (at >= 0) out.splice(Math.min(at, out.length), 0, x); // keep its place in the list
      else out.push(x);
    }
    return out;
  };
  return { ...t, people, relationships: setList(t.relationships, s.rels), templates: setList(t.templates ?? [], s.templates) };
}

const boxIds = new WeakMap<Element, string>();
let nextBox = 0;
/** While typing: the box being typed in (so its keystrokes are one step). */
export function typingIn(): string | undefined {
  const el = document.activeElement;
  if (!el || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return undefined;
  if (!boxIds.has(el)) boxIds.set(el, `box${++nextBox}`);
  return boxIds.get(el);
}
