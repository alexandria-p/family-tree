import type { CustomSection, DocItem, Job, Person, SectionField } from './types';

/**
 * Three-way merge of one card, so two people changing different parts of the same card at the same time
 * both keep their change.
 *
 * `base` is the card as both sides last agreed on it (the database copy we know of), `mine` is ours (with
 * changes not yet saved), `theirs` is the copy that just arrived from a collaborator (or the database).
 * Each part of the card is compared separately: the card's own fields (names, dates, gender, position…),
 * and each section, section field, job and document by its id. A part changed on one side only takes that
 * side's change. If both sides changed the same part differently, ours is kept: the incoming copy may be
 * an older echo of what we just typed, and a real clash (two people typing in the same box at once) can't
 * be merged anyway.
 *
 * Dates and the card's position are single values (a date isn't merged day by day). A section, field, job
 * or document removed on one side stays removed unless the other side changed it meanwhile (then it's
 * kept, so nobody's work disappears). Lists of ids (a job's documents, a document's sections) merge as sets.
 */

type Merge<T> = (base: T | undefined, mine: T, theirs: T) => T;

/** JSON with object keys in a fixed order, to compare values regardless of key order. */
function key(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x,
  );
}
export const same = (a: unknown, b: unknown) => a === b || key(a) === key(b);

/** A single value: whichever side changed it; ours if both did. */
const atom = <T,>(b: T | undefined, m: T, t: T): T => (same(m, t) || !same(b, m) ? m : t);

/** An object whose listed keys are merged with their own rule; every other key is a single value. */
function record<T extends object>(rules: { [K in keyof T]?: Merge<T[K]> }): Merge<T> {
  return (b, m, t) => {
    if (same(m, t) || same(b, t)) return m;
    if (same(b, m)) return t;
    const out: Record<string, unknown> = {};
    const keys = new Set([...Object.keys(m), ...Object.keys(t)]) as Set<keyof T & string>;
    for (const k of keys) {
      const rule = (rules[k] ?? atom) as Merge<unknown>;
      const v = rule(b?.[k], m[k], t[k]);
      if (v !== undefined) out[k] = v;
    }
    return out as T;
  };
}

/** Where `ids` appears in the same order in both lists (ignoring ids only one of them has). */
function sameOrder(a: string[], b: string[]): boolean {
  const inB = new Set(b);
  const inA = new Set(a);
  const x = a.filter((id) => inB.has(id));
  const y = b.filter((id) => inA.has(id));
  return x.join('\n') === y.join('\n');
}

/** A list of items with ids (sections, fields, jobs, documents): merged item by item. */
function idList<T extends { id: string }>(item: Merge<T>): Merge<T[] | undefined> {
  return (b0, m0, t0) => {
    if (m0 === undefined && t0 === undefined) return undefined;
    const b = b0 ?? [];
    const m = m0 ?? [];
    const t = t0 ?? [];
    if (same(m, t) || same(b, t)) return m0 ?? t0;
    if (same(b, m)) return t0 ?? m0;
    const B = new Map(b.map((x) => [x.id, x]));
    const M = new Map(m.map((x) => [x.id, x]));
    const T = new Map(t.map((x) => [x.id, x]));
    const pick = (id: string): T | null => {
      const bi = B.get(id);
      const mi = M.get(id);
      const ti = T.get(id);
      if (mi && ti) return item(bi, mi, ti);
      const only = mi ?? ti!;
      if (!bi) return only; // added on one side
      return same(bi, only) ? null : only; // removed on the other side: gone, unless this side changed it
    };
    // Order: ours, unless only they reordered; items only the other side has go after the item before them there.
    const ids = (xs: T[]) => xs.map((x) => x.id);
    const theyReordered = !sameOrder(ids(b), ids(t));
    const weReordered = !sameOrder(ids(b), ids(m));
    const [main, other] = theyReordered && !weReordered ? [t, m] : [m, t];
    const order = ids(main);
    ids(other).forEach((id, i) => {
      if (order.includes(id)) return;
      const before = ids(other).slice(0, i).reverse().find((x) => order.includes(x));
      order.splice(before ? order.indexOf(before) + 1 : 0, 0, id);
    });
    return order.map(pick).filter((x): x is T => x !== null);
  };
}

/** A list of ids treated as a set: what each side added or took away. */
const idSet: Merge<string[] | undefined> = (b0, m0, t0) => {
  if (m0 === undefined && t0 === undefined) return undefined;
  const b = b0 ?? [];
  const m = m0 ?? [];
  const t = t0 ?? [];
  if (same(m, t) || same(b, t)) return m0 ?? t0;
  if (same(b, m)) return t0 ?? m0;
  const theyRemoved = new Set(b.filter((x) => !t.includes(x)));
  const weRemoved = new Set(b.filter((x) => !m.includes(x)));
  return [...m.filter((x) => !theyRemoved.has(x)), ...t.filter((x) => !m.includes(x) && !weRemoved.has(x))];
};

const mergeField = record<SectionField>({});
const mergeSection = record<CustomSection>({ fields: idList(mergeField) as Merge<SectionField[] | undefined> });
const mergeJob = record<Job>({ docIds: idSet });
const mergeDoc = record<DocItem>({ sections: idSet });

const mergeCard = record<Person>({
  sections: idList(mergeSection) as Merge<CustomSection[]>,
  jobs: idList(mergeJob) as Merge<Job[]>,
  documents: idList(mergeDoc) as Merge<DocItem[]>,
});

/**
 * Our copy of a card after a copy of it arrives (live from a collaborator, or from the database after being
 * offline). With no changes of ours since `base`, that's simply theirs; otherwise both sides' changes merged.
 */
export function mergeCardIn(base: Person | undefined, mine: Person | undefined, theirs: Person): Person {
  if (!mine || !base || same(base, mine)) return theirs;
  return mergeCard(base, mine, theirs);
}
