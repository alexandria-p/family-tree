import { diffTrees, same as sameCanonical } from './cloud';
import { displayName, endReasonLabel, formatDate, uid, unionTitle } from './model';
import type { BinItem, FuzzyDate, Person, Relationship, SectionTemplate, Tree } from './types';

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
  /** Stays the same as the step grows (typing in one box); names its row in the change history. */
  id: string;
  /** Not written to the change history ("Undo only this": the step it undid leaves the history instead). */
  noLog?: boolean;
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
    id: uid(),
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
  return { id: a.id, before, after, at: b.at, keys, merge: b.merge ?? a.merge };
}

/** Equal as data (key order doesn't matter; missing = null). */
const same = (a: unknown, b: unknown) => sameCanonical(a ?? null, b ?? null);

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

// ---------- undoing one step on its own (History → "Undo only this") ----------

type Json = unknown;
const isObj = (x: Json): x is Record<string, Json> => !!x && typeof x === 'object' && !Array.isArray(x);
const isIdList = (x: Json): x is { id: string }[] => Array.isArray(x) && x.every((y) => isObj(y) && typeof y.id === 'string');

class Clash extends Error {}

/**
 * `cur` with what the step changed (`b` → `a`) put back to `b`, touching nothing else: lists of things with
 * ids (sections, fields, documents, jobs…) are matched by id, so later additions, edits and reordering
 * elsewhere are kept. Throws Clash if a part the step changed has been changed again since.
 */
function revertPart(cur: Json, b: Json, a: Json, where: string): Json {
  if (same(b, a)) return cur;
  if (same(cur, b)) return cur; // already as it was
  if (isObj(b) && isObj(a) && isObj(cur)) {
    const out: Record<string, Json> = { ...cur };
    for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) {
      const v = revertPart(cur[k], b[k], a[k], where);
      if (v === undefined) delete out[k];
      else out[k] = v;
    }
    return out;
  }
  if (isIdList(b) && isIdList(a) && isIdList(cur)) {
    const B = new Map(b.map((x) => [x.id, x]));
    const A = new Map(a.map((x) => [x.id, x]));
    let out: { id: string }[] = [];
    for (const x of cur) {
      if (A.has(x.id) && !B.has(x.id)) {
        // the step added it: take it away, if it hasn't been changed since
        if (!same(x, A.get(x.id))) throw new Clash(where);
        continue;
      }
      out.push(A.has(x.id) && B.has(x.id) ? (revertPart(x, B.get(x.id), A.get(x.id), where) as { id: string }) : x);
    }
    for (const x of b) {
      if (A.has(x.id) && !cur.some((y) => y.id === x.id)) throw new Clash(where); // changed by the step, removed since
      if (!A.has(x.id) && !out.some((y) => y.id === x.id)) {
        // the step removed it: put it back after the one it followed (or first)
        const prev = b.slice(0, b.indexOf(x)).reverse().find((y) => out.some((z) => z.id === y.id));
        const at = prev ? out.findIndex((z) => z.id === prev.id) + 1 : 0;
        out = [...out.slice(0, at), x, ...out.slice(at)];
      }
    }
    // the step only reordered: put the old order back if nothing has moved since
    const order = (l: { id: string }[]) => l.map((x) => x.id).filter((id) => A.has(id) && B.has(id)).join();
    if (order(a) !== order(b) && order(out) === order(a)) {
      const ids = b.map((x) => x.id).filter((id) => out.some((y) => y.id === id) && A.has(id));
      const byIdNow = new Map(out.map((x) => [x.id, x]));
      let i = 0;
      out = out.map((x) => (A.has(x.id) && B.has(x.id) ? byIdNow.get(ids[i++])! : x));
    }
    return out;
  }
  if (same(cur, a)) return b;
  throw new Clash(where);
}

/** The tree with only step `e` undone, or why it can't be. */
export function undoOnly(t: Tree, e: UndoEntry, nameOf: (id: string) => string): { tree: Tree } | { problem: string } {
  try {
    const people = { ...t.people };
    for (const id of Object.keys({ ...e.before.people, ...e.after.people })) {
      const v = revertPart(t.people[id], e.before.people[id] ?? undefined, e.after.people[id] ?? undefined, `${nameOf(id) || 'a card'}`);
      if (v === undefined) delete people[id];
      else people[id] = v as Person;
    }
    const list = <T extends { id: string }>(curList: T[], s: { before: Record<string, T | null>; after: Record<string, T | null> }, where: string) => {
      const pick = (m: Record<string, T | null>) => Object.values(m).filter((x): x is T => !!x);
      const touched = new Set([...Object.keys(s.before), ...Object.keys(s.after)]);
      const mine = curList.filter((x) => touched.has(x.id));
      const back = revertPart(mine, pick(s.before), pick(s.after), where) as T[];
      return [...curList.filter((x) => !touched.has(x.id)), ...back];
    };
    return {
      tree: {
        ...t,
        people,
        relationships: list(t.relationships, { before: e.before.rels, after: e.after.rels }, 'a connection'),
        templates: list(t.templates ?? [], { before: e.before.templates, after: e.after.templates }, 'a template'),
        bin: list(t.bin ?? [], { before: e.before.bin ?? {}, after: e.after.bin ?? {} }, 'the recycle bin'),
      },
    };
  } catch (err) {
    if (err instanceof Clash)
      return { problem: `Part of what it changed (on ${err.message}) has been changed again since, by you or someone else, so nothing was undone. Undo the later change first, or edit it by hand.` };
    throw err;
  }
}

// ---------- what a step changed, field by field (History → Details) ----------

export interface ChangeLine {
  /** Where, e.g. 'Edith Smith › "Army" › Regiment'. */
  where: string;
  before?: string;
  after?: string;
}

const PERSON_FIELDS: [keyof Person, string][] = [
  ['firstName', 'First name'],
  ['middleName', 'Middle name(s)'],
  ['knownAs', 'Known as'],
  ['surname', 'Surname'],
  ['maidenName', 'Maiden name'],
  ['gender', 'Gender'],
  ['birth', 'Birth date'],
  ['death', 'Death date'],
  ['deceased', 'Has died (date unknown)'],
];

const MAX = 120;
/** A value as people would read it ("" for empty). */
function show(v: unknown): string {
  if (v == null || v === '') return '';
  if (typeof v === 'object' && v && ('year' in v || 'month' in v || 'day' in v || Object.keys(v).length === 0)) return formatDate(v as FuzzyDate);
  if (typeof v === 'string') return v.length > MAX ? v.slice(0, MAX) + '…' : v;
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  return String(v);
}

function byIdMap<T extends { id: string }>(l: T[] | undefined) {
  return new Map((l ?? []).map((x) => [x.id, x]));
}

/** Added / removed / changed items of an id list, each reported through `each`. */
function eachById<T extends { id: string }>(b: T[] | undefined, a: T[] | undefined, each: (before: T | undefined, after: T | undefined) => void) {
  const B = byIdMap(b);
  const A = byIdMap(a);
  for (const id of new Set([...B.keys(), ...A.keys()])) if (!same(B.get(id), A.get(id))) each(B.get(id), A.get(id));
}

function personChanges(p0: Person | null, p1: Person | null, out: ChangeLine[]) {
  const who = displayName((p1 ?? p0)!);
  if (!p0) return void out.push({ where: 'Card', after: who });
  if (!p1) return void out.push({ where: 'Card', before: who });
  const add = (where: string, b: unknown, a: unknown) => {
    if (same(b, a)) return;
    const [x, y] = [show(b), show(a)];
    if (x !== y) out.push({ where: `${who} › ${where}`, before: x, after: y });
  };
  for (const [k, label] of PERSON_FIELDS) add(label, p0[k], p1[k]);
  if (!same(p0.position, p1.position)) out.push({ where: `${who} › Place on the board`, before: 'here', after: 'moved' });
  if (p0.profileDocId !== p1.profileDocId) out.push({ where: `${who} › Profile picture`, before: p0.profileDocId ? 'a picture' : '', after: p1.profileDocId ? 'a picture' : '' });
  eachById(p0.sections, p1.sections, (s0, s1) => {
    const t = q((s1 ?? s0)!.title) || 'Untitled section';
    if (!s0 || !s1) return void out.push({ where: `${who} › Section`, before: s0 ? t : '', after: s1 ? t : '' });
    if (s0.title !== s1.title) add('Section title', s0.title, s1.title);
    if (s0.text !== s1.text) add(`${t} › Text`, s0.text, s1.text);
    eachById(s0.fields, s1.fields, (f0, f1) => {
      const label = (f1 ?? f0)!.label || 'Untitled field';
      if (!f0 || !f1) return void out.push({ where: `${who} › ${t} › Field`, before: f0 ? label : '', after: f1 ? label : '' });
      if (f0.label !== f1.label) add(`${t} › Field name`, f0.label, f1.label);
      add(`${t} › ${label}`, f0.text ?? f0.date ?? (f0.docId ? 'a file' : ''), f1.text ?? f1.date ?? (f1.docId ? 'a file' : ''));
      if (f0.type !== f1.type) add(`${t} › ${label} (type)`, f0.type, f1.type);
    });
    const order = (l: { id: string }[]) => l.map((x) => x.id).join();
    if (s0.fields && s1.fields && byIdMap(s0.fields).size === byIdMap(s1.fields).size && order(s0.fields) !== order(s1.fields) && s0.fields.every((f) => s1.fields!.some((g) => g.id === f.id)))
      out.push({ where: `${who} › ${t}`, before: 'field order', after: 'fields reordered' });
  });
  if (p0.sections.length === p1.sections.length && p0.sections.map((s) => s.id).join() !== p1.sections.map((s) => s.id).join() && p0.sections.every((s) => p1.sections.some((x) => x.id === s.id)))
    out.push({ where: `${who} › Sections`, before: 'section order', after: 'sections reordered' });
  eachById(p0.documents, p1.documents, (d0, d1) => {
    const n = q((d1 ?? d0)!.name || (d1 ?? d0)!.fileName) || 'a document';
    if (!d0 || !d1) return void out.push({ where: `${who} › Document`, before: d0 ? n : '', after: d1 ? n : '' });
    add(`${n} › Name`, d0.name, d1.name);
    add(`${n} › Date`, d0.date, d1.date);
    add(`${n} › Description`, d0.note, d1.note);
    if (d0.fileId !== d1.fileId) add(`${n} › File`, d0.fileName || (d0.fileId ? 'a file' : ''), d1.fileName || (d1.fileId ? 'a file' : ''));
    if (!same(d0.sections, d1.sections)) add(`${n} › In sections`, (d0.sections ?? []).join(', '), (d1.sections ?? []).join(', '));
    if (d0.icon !== d1.icon) add(`${n} › Icon`, d0.icon, d1.icon);
  });
  eachById(p0.jobs, p1.jobs, (j0, j1) => {
    const n = q((j1 ?? j0)!.title) || 'a job';
    if (!j0 || !j1) return void out.push({ where: `${who} › Job`, before: j0 ? n : '', after: j1 ? n : '' });
    add('Job title', j0.title, j1.title);
    add(`${n} › From`, j0.start, j1.start);
    add(`${n} › To`, j0.end, j1.end);
    add(`${n} › Notes`, j0.notes, j1.notes);
    if (!same(j0.docIds ?? [], j1.docIds ?? [])) {
      const names = (j: typeof j0) => (j.docIds ?? []).map((id) => { const d = p1.documents.find((x) => x.id === id) ?? p0.documents.find((x) => x.id === id); return d?.name || d?.fileName || 'a document'; }).join(', ');
      add(`${n} › Documents`, names(j0), names(j1));
    }
  });
}

function relName(r: Relationship, nameOf: (id: string) => string) {
  return r.kind === 'parent' ? `${nameOf(r.parentId)} → ${nameOf(r.childId)} (parent)` : `${nameOf(r.aId)} & ${nameOf(r.bId)}`;
}

/** The cards a step touched (a connection counts for both people). */
export function cardsOf(e: UndoEntry): string[] {
  const ids = new Set([...Object.keys(e.before.people), ...Object.keys(e.after.people)]);
  for (const r of [...Object.values(e.before.rels), ...Object.values(e.after.rels)]) {
    if (!r) continue;
    if (r.kind === 'parent') ids.add(r.parentId).add(r.childId);
    else ids.add(r.aId).add(r.bId);
  }
  return [...ids];
}

/** Each field a step changed, with its value before and after. */
export function changeDetails(e: UndoEntry, nameOf: (id: string) => string): ChangeLine[] {
  const out: ChangeLine[] = [];
  for (const id of new Set([...Object.keys(e.before.people), ...Object.keys(e.after.people)])) personChanges(e.before.people[id] ?? null, e.after.people[id] ?? null, out);
  for (const id of new Set([...Object.keys(e.before.rels), ...Object.keys(e.after.rels)])) {
    const r0 = e.before.rels[id] ?? null;
    const r1 = e.after.rels[id] ?? null;
    const n = relName((r1 ?? r0)!, nameOf);
    if (!r0 || !r1) {
      out.push({ where: 'Connection', before: r0 ? n : '', after: r1 ? n : '' });
      continue;
    }
    if (!same(r0.route, r1.route)) out.push({ where: `${n} › Line`, before: 'here', after: 'moved' });
    if (r0.kind === 'union' && r1.kind === 'union') {
      const add = (where: string, b: string, a: string) => b !== a && out.push({ where: `${n} › ${where}`, before: b, after: a });
      add('Relationship', unionTitle(r0), unionTitle(r1));
      add(r1.unionKind === 'married' ? 'Married' : 'From', show(r0.start), show(r1.start));
      add('How it ended', endReasonLabel[r0.endReason] ?? '', endReasonLabel[r1.endReason] ?? '');
      add('Ended', show(r0.end), show(r1.end));
    }
  }
  for (const id of new Set([...Object.keys(e.before.templates), ...Object.keys(e.after.templates)])) {
    const t0 = e.before.templates[id] ?? null;
    const t1 = e.after.templates[id] ?? null;
    const n = q((t1 ?? t0)!.title) || 'Untitled template';
    if (!t0 || !t1) out.push({ where: 'Template', before: t0 ? n : '', after: t1 ? n : '' });
    else {
      if (t0.title !== t1.title) out.push({ where: 'Template title', before: t0.title, after: t1.title });
      const labels = (t: SectionTemplate) => t.fields.map((f) => f.label).join(', ');
      if (labels(t0) !== labels(t1)) out.push({ where: `Template ${n} › Fields`, before: labels(t0), after: labels(t1) });
    }
  }
  return out;
}
