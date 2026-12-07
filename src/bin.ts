import { displayName, docFileIds, otherSide, uid, unionTitle } from './model';
import type { BinItem, CustomSection, DocItem, Job, Person, Relationship, SectionField, SectionTemplate, Tree } from './types';

/**
 * Recycle bin. Every change someone makes themselves is compared with how the tree was before it; anything
 * it removed (a card, a section, a field, a document, a job, a connection, a template) is kept in
 * `tree.bin` — shared and saved like the rest of the tree — so anyone in the tree can put it back.
 * Items are kept for BIN_DAYS (the nightly backup deletes older ones); a removed document's file is kept
 * as long as its item is in the bin.
 */
export const BIN_DAYS = 30;

const byId = <T extends { id: string }>(list: T[] | undefined) => new Map((list ?? []).map((x) => [x.id, x]));
const quoted = (s: string | undefined, fallback: string) => (s?.trim() ? `"${s.trim()}"` : fallback);
const touches = (r: Relationship, id: string) => (r.kind === 'parent' ? r.parentId === id || r.childId === id : r.aId === id || r.bId === id);
const ends = (r: Relationship) => (r.kind === 'parent' ? [r.parentId, r.childId] : [r.aId, r.bId]);

export const docLabel = (d: DocItem) => `${d.fileId ? 'File' : 'Document'} ${quoted(d.name || d.fileName, '(untitled)')}`;

/** What `prev` → `next` (one of our own changes) removed, as recycle bin items. */
export function binItemsFor(prev: Tree, next: Tree, by: string | undefined): BinItem[] {
  const at = new Date().toISOString();
  const out: BinItem[] = [];
  const add = (x: Omit<BinItem, 'id' | 'deletedAt' | 'deletedBy'>) => out.push({ id: uid(), deletedAt: at, deletedBy: by, ...x });
  const name = (id: string) => displayName(prev.people[id] ?? next.people[id]);

  for (const p0 of Object.values(prev.people)) {
    const p1 = next.people[p0.id];
    if (!p1) {
      add({ kind: 'card', label: `Card ${quoted(displayName(p0), '(no name)')}`, personId: p0.id, item: p0, rels: prev.relationships.filter((r) => touches(r, p0.id)) });
      continue;
    }
    if (p0 === p1) continue;
    const from = displayName(p1);
    const secs1 = byId(p1.sections);
    p0.sections.forEach((s, index) => {
      const s1 = secs1.get(s.id);
      if (!s1) return add({ kind: 'section', label: `Section ${quoted(s.title, '(untitled)')}`, from, personId: p0.id, index, item: s });
      const f1 = byId(s1.fields);
      (s.fields ?? []).forEach((f, fi) => {
        if (!f1.has(f.id))
          add({ kind: 'field', label: `Field ${quoted(f.label, '(no label)')} in ${quoted(s1.title, 'a section')}`, from, personId: p0.id, sectionId: s.id, index: fi, item: f });
      });
    });
    const docs1 = byId(p1.documents);
    p0.documents.forEach((d, index) => {
      if (!docs1.has(d.id)) add({ kind: 'document', label: docLabel(d), from, personId: p0.id, index, item: d, wasProfile: p0.profileDocId === d.id || undefined });
    });
    const jobs1 = byId(p1.jobs);
    p0.jobs.forEach((j, index) => {
      if (!jobs1.has(j.id)) add({ kind: 'job', label: `Job ${quoted(j.title, '(untitled)')}`, from, personId: p0.id, index, item: j });
    });
  }

  const rels1 = byId(next.relationships);
  for (const r of prev.relationships) {
    if (rels1.has(r.id) || ends(r).some((id) => !next.people[id])) continue; // gone with a card: kept with the card
    const label =
      r.kind === 'parent'
        ? `Connection: ${name(r.parentId)} parent of ${name(r.childId)}`
        : `Connection: ${unionTitle(r)} — ${name(r.aId)} & ${name(otherSide(r, r.aId))}`;
    add({ kind: 'relationship', label, item: r });
  }

  const t1 = byId(next.templates);
  (prev.templates ?? []).forEach((t, index) => {
    if (t1.has(t.id)) return;
    // sections on cards that were linked to it (deleting a template unlinks them; putting it back relinks them)
    const links = Object.values(prev.people).flatMap((p) =>
      p.sections
        .filter((s) => s.templateId === t.id && next.people[p.id]?.sections.some((x) => x.id === s.id && x.templateId !== t.id))
        .map((s) => ({
          personId: p.id,
          sectionId: s.id,
          fields: (s.fields ?? []).filter((f) => f.templateFieldId).map((f): [string, string] => [f.id, f.templateFieldId!]),
        })),
    );
    add({ kind: 'template', label: `Template ${quoted(t.title, '(untitled)')}`, index, item: t, links: links.length ? links : undefined });
  });
  return out;
}

const insertAt = <T,>(list: T[], index: number | undefined, x: T) => {
  const out = [...list];
  out.splice(Math.min(index ?? out.length, out.length), 0, x);
  return out;
};

/**
 * A document whose file has since been taken over by another card (when a card is deleted, documents other
 * cards use move to one of them) comes back as a link to that card's copy, so the file isn't shown twice.
 */
function relinkTakenOver(t: Tree, personId: string, d: DocItem): DocItem {
  if (d.link || !d.fileId) return d;
  for (const p of Object.values(t.people)) {
    if (p.id === personId) continue;
    const own = p.documents.find((x) => !x.link && x.fileId === d.fileId);
    if (own) return { ...d, link: { personId: p.id, docId: own.id } };
  }
  return d;
}

/** The tree with `item` put back where it was and taken out of the bin, or why it can't be. */
export function restoreFromBin(t: Tree, item: BinItem): { tree: Tree } | { problem: string } {
  const bin = (t.bin ?? []).filter((b) => b.id !== item.id);
  const person = item.personId ? t.people[item.personId] : undefined;
  const onCard = (fn: (p: Person) => Person): { tree: Tree } | { problem: string } =>
    person
      ? { tree: { ...t, bin, people: { ...t.people, [person.id]: fn(structuredClone(person)) } } }
      : { problem: `The card it was on (${item.from ?? 'unknown'}) has been deleted. Put the card back first, then this.` };
  const already = { problem: "It's already back in the family tree." };

  switch (item.kind) {
    case 'card': {
      const p = structuredClone(item.item as Person);
      if (t.people[p.id]) return already;
      p.documents = p.documents.map((d) => relinkTakenOver(t, p.id, d));
      const people = { ...t.people, [p.id]: p };
      const have = new Set(t.relationships.map((r) => r.id));
      const rels = (item.rels ?? []).filter((r) => !have.has(r.id) && ends(r).every((id) => people[id]));
      return { tree: { ...t, bin, people, relationships: [...t.relationships, ...rels] } };
    }
    case 'section': {
      const s = item.item as CustomSection;
      if (person?.sections.some((x) => x.id === s.id)) return already;
      return onCard((p) => ({ ...p, sections: insertAt(p.sections, item.index, s) }));
    }
    case 'field': {
      const f = item.item as SectionField;
      const sec = person?.sections.find((s) => s.id === item.sectionId);
      if (person && !sec) return { problem: 'The section it was in has been removed. Put the section back first, then this.' };
      if (sec?.fields?.some((x) => x.id === f.id)) return already;
      return onCard((p) => ({
        ...p,
        sections: p.sections.map((s) => (s.id === item.sectionId ? { ...s, fields: insertAt(s.fields ?? [], item.index, f) } : s)),
      }));
    }
    case 'document': {
      const d = item.item as DocItem;
      if (person?.documents.some((x) => x.id === d.id)) return already;
      return onCard((p) => ({
        ...p,
        documents: insertAt(p.documents, item.index, relinkTakenOver(t, p.id, d)),
        profileDocId: p.profileDocId ?? (item.wasProfile ? d.id : undefined),
      }));
    }
    case 'job': {
      const j = item.item as Job;
      if (person?.jobs.some((x) => x.id === j.id)) return already;
      return onCard((p) => ({ ...p, jobs: insertAt(p.jobs, item.index, j) }));
    }
    case 'relationship': {
      const r = item.item as Relationship;
      if (t.relationships.some((x) => x.id === r.id)) return already;
      if (ends(r).some((id) => !t.people[id])) return { problem: 'One of the two cards has been deleted. Put the card back first, then this.' };
      return { tree: { ...t, bin, relationships: [...t.relationships, r] } };
    }
    case 'template': {
      const x = item.item as SectionTemplate;
      if ((t.templates ?? []).some((y) => y.id === x.id)) return already;
      // relink the card sections that used it, where they're still there and not linked to another template
      const people = { ...t.people };
      for (const l of item.links ?? []) {
        const p = people[l.personId];
        const sec = p?.sections.find((s) => s.id === l.sectionId);
        if (!p || !sec || sec.templateId) continue;
        const map = new Map(l.fields);
        people[p.id] = {
          ...p,
          sections: p.sections.map((s) =>
            s.id !== l.sectionId
              ? s
              : { ...s, templateId: x.id, fields: (s.fields ?? []).map((f) => (map.has(f.id) && !f.templateFieldId ? { ...f, templateFieldId: map.get(f.id) } : f)) },
          ),
        };
      }
      return { tree: { ...t, bin, people, templates: insertAt(t.templates ?? [], item.index, x) } };
    }
  }
}

/** Files kept for things in the bin (a deleted card's documents, a removed document). */
export function binFileIds(bin: BinItem[] | undefined): string[] {
  return (bin ?? []).flatMap((b) =>
    b.kind === 'card' ? (b.item as Person).documents.flatMap(docFileIds) : b.kind === 'document' ? docFileIds(b.item as DocItem) : [],
  );
}

/** Still within the BIN_DAYS it's kept for. */
export const inBinPeriod = (b: BinItem, now = Date.now()) => now - Date.parse(b.deletedAt) < BIN_DAYS * 24 * 3600 * 1000;

export const BIN_ICONS: Record<BinItem['kind'], string> = {
  card: '🪪',
  section: '📑',
  field: '✏️',
  document: '📄',
  job: '💼',
  relationship: '🔗',
  template: '📋',
};
