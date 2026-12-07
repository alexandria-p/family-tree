import { diffTrees } from './cloud';
import { displayName } from './model';
import type { BinItem, Person, Relationship, SectionTemplate, Tree } from './types';

/**
 * Undo / redo of this person's own changes. Each entry holds, for every card, line and template a change
 * touched, how it was before and after (null = didn't exist). Undoing puts the "before" back, but only if
 * nothing touched has been changed by someone else since; otherwise it says so and leaves their work alone.
 */
interface Snap {
  people: Record<string, Person | null>;
  rels: Record<string, Relationship | null>;
  templates: Record<string, SectionTemplate | null>;
  /** Recycle bin items (a removal puts one in; undoing it takes it out again). */
  bin: Record<string, BinItem | null>;
}
export interface UndoEntry {
  before: Snap;
  after: Snap;
  at: number;
  keys: string;
  /** Set for continuous changes (typing in one box, one drag): consecutive ones with the same value are one step. */
  merge?: string;
  /** What the step did, for the history list ("Removed section \"Army\" from Edith Smith"). */
  label?: string;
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
  const bin = [...d.bin.upsert.map((b) => b.id), ...d.bin.remove];
  if (!people.length && !rels.length && !templates.length && !bin.length) return null;
  const snap = (t: Tree): Snap => ({
    people: Object.fromEntries(people.map((id) => [id, t.people[id] ?? null])),
    rels: Object.fromEntries(rels.map((id) => [id, byId(t.relationships, id)])),
    templates: Object.fromEntries(templates.map((id) => [id, byId(t.templates, id)])),
    bin: Object.fromEntries(bin.map((id) => [id, byId(t.bin, id)])),
  });
  return {
    before: snap(prev),
    after: snap(next),
    at: Date.now(),
    // bin items are new each time, so they're left out: typing that empties then refills… is still one box
    keys: [people.sort().join(','), rels.sort().join(','), templates.sort().join(',')].join('|'),
  };
}

/** Add a change to the history, folding it into the last step if it's a continuation of it. */
export function pushEntry(history: UndoEntry[], e: UndoEntry): UndoEntry[] {
  const last = history[history.length - 1];
  if (last && e.merge && last.merge === e.merge && last.keys === e.keys && e.at - last.at < MERGE_MS) {
    return [...history.slice(0, -1), { ...mergeEntries(last, e), merge: e.merge, label: e.label ?? last.label }];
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
    bin: merge(x.bin ?? {}, y.bin ?? {}, keepFirst),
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
    Object.entries(s.templates).every(([id, x]) => same(byId(t.templates, id), x)) &&
    Object.entries(s.bin ?? {}).every(([id, x]) => same(byId(t.bin, id), x))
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
  return {
    ...t,
    people,
    relationships: setList(t.relationships, s.rels),
    templates: setList(t.templates ?? [], s.templates),
    bin: setList(t.bin ?? [], s.bin ?? {}),
  };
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

// ---------- labels for the history list ----------

const q = (s: string | undefined) => (s?.trim() ? `"${s.trim()}"` : '');
const added = <T extends { id: string }>(a: T[] | undefined, b: T[] | undefined) => (b ?? []).filter((x) => !(a ?? []).some((y) => y.id === x.id));
const more = (n: number) => (n > 1 ? ` and ${n - 1} more` : '');

/** A short description of what a step did. `nameOf` names a card that isn't part of the step (for lines). */
export function describe(e: UndoEntry, nameOf: (id: string) => string): string {
  const { before: b, after: a } = e;
  const binIn = Object.keys(a.bin ?? {}).filter((id) => a.bin[id] && !b.bin?.[id]);
  const binOut = Object.keys(b.bin ?? {}).filter((id) => b.bin[id] && !a.bin?.[id]);
  const treeChanged = Object.keys(a.people).length + Object.keys(a.rels).length + Object.keys(a.templates).length > 0;
  if (binIn.length) {
    const first = a.bin[binIn[0]]!;
    return `Removed ${first.label.replace(/^\w/, (c) => c.toLowerCase())}${first.from ? ` from ${first.from}` : ''}${more(binIn.length)}`;
  }
  if (binOut.length) {
    const first = b.bin[binOut[0]]!;
    const what = `${first.label.replace(/^\w/, (c) => c.toLowerCase())}${more(binOut.length)}`;
    return treeChanged ? `Put back ${what} from the recycle bin` : `Deleted ${what} for good`;
  }

  const pIds = Object.keys(a.people);
  const newCards = pIds.filter((id) => a.people[id] && !b.people[id]);
  if (newCards.length) return newCards.length === 1 ? `Added card ${displayName(a.people[newCards[0]]!)}` : `Added ${newCards.length} cards`;
  const changed = pIds.filter((id) => a.people[id] && b.people[id]);
  const onlyMoved = changed.length > 0 && changed.every((id) => {
    const { position: _x, ...p0 } = b.people[id]!;
    const { position: _y, ...p1 } = a.people[id]!;
    void _x;
    void _y;
    return same(p0, p1);
  });
  if (onlyMoved) return changed.length === 1 ? `Moved ${displayName(a.people[changed[0]]!)}` : `Moved ${changed.length} cards`;

  const rIds = Object.keys(a.rels);
  const newRels = rIds.filter((id) => a.rels[id] && !b.rels[id]).map((id) => a.rels[id]!);
  if (newRels.length) {
    const r = newRels[0];
    const [x, y] = r.kind === 'parent' ? [r.parentId, r.childId] : [r.aId, r.bId];
    return `Connected ${nameOf(x)} and ${nameOf(y)}${more(newRels.length)}`;
  }
  if (changed.length === 1) {
    const p0 = b.people[changed[0]]!;
    const p1 = a.people[changed[0]]!;
    const who = displayName(p1);
    const sec = added(p0.sections, p1.sections)[0];
    if (sec) return `Added section ${q(sec.title) || ''} to ${who}`.replace('  ', ' ');
    const doc = added(p0.documents, p1.documents)[0];
    if (doc) return `Added ${q(doc.name || doc.fileName) || 'a document'} to ${who}`;
    if (added(p0.jobs, p1.jobs).length) return `Added a job to ${who}`;
    const field = p1.sections.find((s) => added(p0.sections.find((x) => x.id === s.id)?.fields, s.fields).length);
    if (field) return `Added a field to ${q(field.title) || 'a section'} on ${who}`;
    const edited = p1.sections.find((s) => !same(s, p0.sections.find((x) => x.id === s.id)));
    if (edited) return `Edited ${q(edited.title) || 'a section'} on ${who}`;
    if (!same(p0.documents, p1.documents)) return `Edited a document on ${who}`;
    if (!same(p0.jobs, p1.jobs)) return `Edited a job on ${who}`;
    return `Edited ${who}'s details`;
  }
  if (changed.length > 1) return `Changed ${changed.length} cards`;
  if (rIds.length) {
    const moved = rIds.every((id) => {
      const { route: _x, ...r0 } = b.rels[id] ?? ({} as Relationship);
      const { route: _y, ...r1 } = a.rels[id] ?? ({} as Relationship);
      void _x;
      void _y;
      return same(r0, r1);
    });
    return moved ? 'Moved a line' : 'Edited a connection';
  }
  const tIds = Object.keys(a.templates);
  if (tIds.length) {
    const t = a.templates[tIds[0]] ?? b.templates[tIds[0]];
    return `${b.templates[tIds[0]] ? 'Changed' : 'Saved'} template ${q(t?.title)}`.trim();
  }
  return 'Change';
}
