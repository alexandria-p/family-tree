import type {
  DocItem,
  FieldType,
  FuzzyDate,
  Gender,
  ParentLink,
  Person,
  Relationship,
  Tree,
  Union,
  UnionKind,
  PartnerSubtype,
  EndReason,
} from './types';

export const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);

export const emptyTree = (): Tree => ({ version: 1, people: {}, relationships: [] });

export function newPerson(position = { x: 0, y: 0 }, fields: Partial<Person> = {}): Person {
  return {
    id: uid(),
    firstName: '',
    middleName: '',
    knownAs: '',
    surname: '',
    maidenName: '',
    gender: 'unknown',
    birth: {},
    death: {},
    position,
    documents: [],
    sections: [],
    jobs: [],
    ...fields,
  };
}

// ---------- display helpers ----------

export function displayName(p: Person | undefined): string {
  if (!p) return 'Unknown';
  const nick = p.knownAs?.trim();
  // the nickname in quotes after the first name, unless it's the same as the first name: Robert “Bob” Smith
  const known = nick && nick.toLowerCase() !== p.firstName.trim().toLowerCase() ? `“${nick}”` : '';
  const n = [p.firstName, known, p.middleName, p.surname].map((x) => x?.trim()).filter(Boolean).join(' ');
  return n || 'Unnamed person';
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function hasDate(d: FuzzyDate | undefined): boolean {
  return !!d && (d.year != null || d.month != null || d.day != null);
}

export function formatDate(d: FuzzyDate | undefined): string {
  if (!d || !hasDate(d)) return '';
  const parts: string[] = [];
  if (d.day) parts.push(String(d.day));
  if (d.month) parts.push(MONTHS[d.month - 1]);
  parts.push(d.year != null ? String(d.year) : '????');
  return (d.estimated ? 'c. ' : '') + parts.join(' ');
}

export function lifespan(p: Person): string {
  const b = formatDate(p.birth);
  const d = formatDate(p.death);
  if (!b && !d) return p.deceased ? 'Deceased' : '';
  if (b && !d && p.deceased) return `${b} – ?`;
  if (b && d) return `${b} – ${d}`;
  return b ? `b. ${b}` : `d. ${d}`;
}

/** Sortable number for a fuzzy date (unknown sorts last). */
export function dateKey(d: FuzzyDate | undefined): number {
  if (!d || d.year == null) return Number.MAX_SAFE_INTEGER;
  return d.year * 10000 + (d.month ?? 0) * 100 + (d.day ?? 0);
}

export const genderLabel: Record<Gender, string> = {
  female: 'Female',
  male: 'Male',
  other: 'Other',
  unknown: 'Unknown',
};

export const unionKindLabel: Record<UnionKind, string> = {
  married: 'Married',
  unmarried: 'Unmarried couple / de facto',
  partner: 'Partner',
};

export const partnerSubtypeLabel: Record<PartnerSubtype, string> = {
  '': 'Partner (unspecified)',
  'long-term': 'Long-term partner',
  'outside-marriage': 'Relationship outside marriage',
  'co-parent': 'Co-parent (linked by a shared child)',
};

export const endReasonLabel: Record<EndReason, string> = {
  '': 'Ongoing / not ended',
  divorced: 'Divorced',
  separated: 'Separated',
  widowed: 'Ended by death (widowed)',
  unknown: 'Ended (reason unknown)',
};

export function unionTitle(u: Union): string {
  if (u.unionKind === 'partner') return partnerSubtypeLabel[u.partnerSubtype];
  return unionKindLabel[u.unionKind];
}

/** When a couple married / got together and how it ended, e.g. "Married 12 Jun 1950 · Divorced 1962" ('' if nothing is known). */
export function unionDates(u: Union): string {
  return [
    formatDate(u.start) && `${u.unionKind === 'married' ? 'Married' : 'From'} ${formatDate(u.start)}`,
    u.endReason && formatDate(u.end) && `${endReasonLabel[u.endReason].replace(/ \(.*\)/, '')} ${formatDate(u.end)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Short label shown on the line between two people. */
export function unionEdgeLabel(u: Union): string {
  const bits: string[] = [];
  const start = formatDate(u.start);
  if (u.unionKind === 'married') bits.push(start ? `m. ${start}` : 'm.');
  else if (start) bits.push(`from ${start}`);
  if (u.endReason === 'divorced') bits.push(`div. ${formatDate(u.end)}`.trim());
  else if (u.endReason === 'separated') bits.push(`sep. ${formatDate(u.end)}`.trim());
  else if (u.endReason === 'widowed') bits.push('widowed');
  else if (u.endReason === 'unknown') bits.push('ended');
  return bits.join(' · ');
}

// ---------- relationship queries ----------

const unique = (ids: string[]) => Array.from(new Set(ids));

export function parentLinks(t: Tree): ParentLink[] {
  return t.relationships.filter((r): r is ParentLink => r.kind === 'parent');
}
export function unions(t: Tree): Union[] {
  return t.relationships.filter((r): r is Union => r.kind === 'union');
}

export function parentsOf(t: Tree, id: string): string[] {
  return unique(parentLinks(t).filter((r) => r.childId === id).map((r) => r.parentId)).filter((x) => t.people[x]);
}
export function childrenOf(t: Tree, id: string): string[] {
  return unique(parentLinks(t).filter((r) => r.parentId === id).map((r) => r.childId)).filter((x) => t.people[x]);
}

export function siblingsOf(t: Tree, id: string): { full: string[]; half: string[] } {
  const myParents = parentsOf(t, id);
  const candidates = unique(myParents.flatMap((p) => childrenOf(t, p))).filter((c) => c !== id);
  const full: string[] = [];
  const half: string[] = [];
  for (const c of candidates) {
    const shared = parentsOf(t, c).filter((p) => myParents.includes(p)).length;
    if (shared >= 2) full.push(c);
    else half.push(c);
  }
  return { full, half };
}

export function unionsOf(t: Tree, id: string): Union[] {
  return unions(t).filter((u) => u.aId === id || u.bId === id);
}
export const otherSide = (u: Union, id: string) => (u.aId === id ? u.bId : u.aId);

export interface FamilyGroup {
  label: string;
  people: { id: string; role: string }[];
}

function byGender(t: Tree, id: string, f: string, m: string, n: string): string {
  const g = t.people[id]?.gender;
  return g === 'female' ? f : g === 'male' ? m : n;
}

/** Immediate family derived from parent/child links, unions and gender. */
export function immediateFamily(t: Tree, id: string): FamilyGroup[] {
  const parents = parentsOf(t, id);
  const children = childrenOf(t, id);
  const { full, half } = siblingsOf(t, id);
  const allSibs = [...full, ...half];
  const partners = unionsOf(t, id);
  const grandparents = unique(parents.flatMap((p) => parentsOf(t, p)));
  const auntsUncles = unique(
    parents.flatMap((p) => {
      const s = siblingsOf(t, p);
      return [...s.full, ...s.half];
    }),
  ).filter((x) => !parents.includes(x));
  const niblings = unique(allSibs.flatMap((s) => childrenOf(t, s)));
  const grandchildren = unique(children.flatMap((c) => childrenOf(t, c)));

  const groups: FamilyGroup[] = [
    { label: 'Parents', people: parents.map((p) => ({ id: p, role: byGender(t, p, 'Mother', 'Father', 'Parent') })) },
    {
      label: 'Spouses & partners',
      people: partners.map((u) => ({
        id: otherSide(u, id),
        role:
          unionTitle(u) +
          (u.endReason ? ` (${endReasonLabel[u.endReason].replace(/ \(.*\)/, '').toLowerCase()})` : ''),
      })),
    },
    {
      label: 'Siblings',
      people: [
        ...full.map((s) => ({ id: s, role: byGender(t, s, 'Sister', 'Brother', 'Sibling') })),
        ...half.map((s) => ({ id: s, role: byGender(t, s, 'Half-sister', 'Half-brother', 'Half-sibling') })),
      ],
    },
    { label: 'Children', people: children.map((c) => ({ id: c, role: byGender(t, c, 'Daughter', 'Son', 'Child') })) },
    {
      label: 'Grandparents',
      people: grandparents.map((g) => ({ id: g, role: byGender(t, g, 'Grandmother', 'Grandfather', 'Grandparent') })),
    },
    {
      label: 'Aunts & uncles',
      people: auntsUncles.map((a) => ({ id: a, role: byGender(t, a, 'Aunt', 'Uncle', "Parent's sibling") })),
    },
    {
      label: 'Nieces & nephews',
      people: niblings.map((n) => ({ id: n, role: byGender(t, n, 'Niece', 'Nephew', "Sibling's child") })),
    },
    {
      label: 'Grandchildren',
      people: grandchildren.map((g) => ({ id: g, role: byGender(t, g, 'Granddaughter', 'Grandson', 'Grandchild') })),
    },
  ];
  return groups.filter((g) => g.people.length > 0);
}

// ---------- board-wide dropdown lists ----------

const sortedUnique = (xs: string[]) =>
  Array.from(new Set(xs.map((x) => x.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));

export function allJobTitles(t: Tree): string[] {
  return sortedUnique(Object.values(t.people).flatMap((p) => p.jobs.map((j) => j.title)));
}

/** The sections a document is in (newer `sections`, or the older single `section`). */
export function docSections(d: DocItem): string[] {
  const list = d.sections ?? [d.section];
  return [...new Set(list.map((x) => x.trim()).filter(Boolean))];
}

/** Put a document in exactly these sections (keeps the older `section` field in step). */
export function setDocSections(d: DocItem, list: string[]) {
  const clean = [...new Set(list.map((x) => x.trim()).filter(Boolean))];
  d.sections = clean;
  d.section = clean[0] ?? '';
}

/** A section on a card was renamed: documents in it follow, unless another section still has the old title. */
export function renameDocSection(p: Person, from: string, to: string) {
  const old = from.trim(), next = to.trim();
  if (!old || !next || old === next || p.sections.some((s) => s.title.trim() === old)) return;
  for (const d of p.documents) if (docSections(d).includes(old)) setDocSections(d, docSections(d).map((x) => (x === old ? next : x)));
}

/** A section was removed from a card: documents leave it (unless another section has the same title). */
export function dropDocSection(p: Person, title: string) {
  const t = title.trim();
  if (!t || p.sections.some((s) => s.title.trim() === t)) return;
  for (const d of p.documents) if (docSections(d).includes(t)) setDocSections(d, docSections(d).filter((x) => x !== t));
}

// ---------- documents shared between cards ----------

/** A document as shown on a card: a link is filled in from the original on the other card. */
export type ShownDoc = DocItem & {
  /** the card the original is on (only for links) */
  from?: { personId: string; name: string };
  /** a link whose original has been removed */
  broken?: boolean;
};

export function resolveDoc(t: Tree, d: DocItem): ShownDoc {
  if (!d.link) return d;
  const owner = t.people[d.link.personId];
  const orig = owner?.documents.find((x) => x.id === d.link!.docId && !x.link);
  if (!owner || !orig) return { ...d, broken: true };
  return {
    ...orig,
    id: d.id,
    section: d.section,
    sections: d.sections,
    addedAt: d.addedAt,
    link: d.link,
    from: { personId: owner.id, name: displayName(owner) },
  };
}

/** The file to show in the app: the smaller display copy if there is one. */
export const viewFileId = (d: { fileId?: string; thumbId?: string }) => d.thumbId ?? d.fileId;

/** Every stored file of a document (original and display copy): all of them go when it's deleted. */
export const docFileIds = (d: { fileId?: string; thumbId?: string }): string[] => [d.fileId, d.thumbId].filter((x): x is string => !!x);

/** Every document on a card, links filled in. */
export const personDocs = (t: Tree, p: Person): ShownDoc[] => p.documents.map((d) => resolveDoc(t, d));

/** Other cards that use this card's document (through a link). */
export function docLinkedFrom(t: Tree, ownerId: string, docId: string): { personId: string; linkId: string; name: string }[] {
  return Object.values(t.people).flatMap((p) =>
    p.id === ownerId
      ? []
      : p.documents
          .filter((d) => d.link?.personId === ownerId && d.link.docId === docId)
          .map((d) => ({ personId: p.id, linkId: d.id, name: displayName(p) })),
  );
}

/**
 * Use another card's document on this card. Links always point at the original (never at another link), and a
 * card links to the same document only once. Returns the id of this card's entry.
 */
export function linkDoc(t: Tree, target: Person, ownerId: string, docId: string, sections: string[] = []): string | null {
  let owner = t.people[ownerId];
  let orig = owner?.documents.find((d) => d.id === docId);
  if (orig?.link) {
    owner = t.people[orig.link.personId];
    orig = owner?.documents.find((d) => d.id === orig!.link!.docId);
  }
  if (!owner || !orig || orig.link) return null;
  if (owner.id === target.id) return orig.id; // it's this card's own document
  const have = target.documents.find((d) => d.link?.personId === owner.id && d.link.docId === orig.id);
  if (have) {
    setDocSections(have, [...docSections(have), ...sections]);
    return have.id;
  }
  const link: DocItem = { id: uid(), name: orig.name, date: {}, section: '', addedAt: new Date().toISOString(), link: { personId: owner.id, docId: orig.id } };
  setDocSections(link, sections);
  target.documents.push(link);
  return link.id;
}

/** Take documents (by id) off a card, emptying the fields and profile picture that used them. */
export function dropDocs(p: Person, ids: Set<string>) {
  p.documents = p.documents.filter((d) => !ids.has(d.id));
  if (p.profileDocId && ids.has(p.profileDocId)) p.profileDocId = undefined;
  for (const s of p.sections) for (const f of s.fields ?? []) if (f.docId && ids.has(f.docId)) f.docId = undefined;
}

/**
 * A card is about to be deleted: any of its documents used on other cards moves to the first of those cards
 * (keeping the file), and the other links point there instead. Returns the changed cards and the files to keep.
 */
export function adoptLinkedDocs(t: Tree, goneId: string): { changed: Record<string, Person>; keepFiles: Set<string> } {
  const changed: Record<string, Person> = {};
  const keepFiles = new Set<string>();
  const get = (id: string) => (changed[id] ??= structuredClone(t.people[id]));
  for (const orig of t.people[goneId]?.documents ?? []) {
    if (orig.link) continue;
    const users = docLinkedFrom(t, goneId, orig.id);
    if (!users.length) continue;
    const [heir, ...rest] = users;
    const h = get(heir.personId);
    const entry = h.documents.find((d) => d.id === heir.linkId)!;
    const { link: _l, ...own } = { ...orig, id: entry.id, sections: entry.sections, section: entry.section, addedAt: entry.addedAt };
    void _l;
    h.documents = h.documents.map((d) => (d.id === entry.id ? own : d));
    for (const r of rest) {
      const d = get(r.personId).documents.find((x) => x.id === r.linkId);
      if (d) d.link = { personId: h.id, docId: entry.id };
    }
    for (const f of docFileIds(orig)) keepFiles.add(f);
  }
  return { changed, keepFiles };
}

/** Section titles used anywhere on the board (document groups + custom sections). */
export function allSectionTitles(t: Tree): string[] {
  return sortedUnique(
    Object.values(t.people).flatMap((p) => [...p.documents.flatMap(docSections), ...p.sections.map((s) => s.title)]),
  );
}

export const isImage = (mime?: string) => !!mime && mime.startsWith('image/');

/** Icons a user can pick for a document (shown when there's no image preview). */
export const DOC_ICONS: { icon: string; label: string }[] = [
  { icon: '📄', label: 'Document' },
  { icon: '🗒️', label: 'Note' },
  { icon: '📜', label: 'Certificate / old record' },
  { icon: '📰', label: 'Newspaper clipping' },
  { icon: '✉️', label: 'Letter' },
  { icon: '📕', label: 'Book / diary' },
  { icon: '🗺️', label: 'Map' },
  { icon: '🏅', label: 'Medal / award' },
  { icon: '🎖️', label: 'Military' },
  { icon: '💍', label: 'Marriage' },
  { icon: '👶', label: 'Birth / baptism' },
  { icon: '🕊️', label: 'Death / funeral' },
  { icon: '⛪', label: 'Church record' },
  { icon: '🏠', label: 'Property / address' },
  { icon: '🚢', label: 'Travel / immigration' },
  { icon: '📷', label: 'Photo' },
  { icon: '🎞️', label: 'Video' },
  { icon: '🎵', label: 'Audio' },
];

/** The icon for a document: the user's choice, else one based on the file type. */
export function docIcon(d: { icon?: string; mime?: string; fileId?: string }): string {
  if (d.icon) return d.icon;
  if (!d.fileId) return '🗒️';
  if (d.mime?.startsWith('audio/')) return '🎵';
  if (d.mime?.startsWith('video/')) return '🎞️';
  if (d.mime?.startsWith('image/')) return '📷';
  return '📄';
}

export const fieldTypeLabel: Record<FieldType, string> = {
  text: 'Short text',
  paragraph: 'Paragraph',
  date: 'Date',
  photo: 'Photo',
  attachment: 'Attachment (file)',
};

/** Field labels used in any custom section on the board, for the "add field" suggestions. */
export function allFieldLabels(t: Tree): string[] {
  return sortedUnique(Object.values(t.people).flatMap((p) => p.sections.flatMap((s) => (s.fields ?? []).map((f) => f.label))));
}

/** Each section field on a person's card that uses an attachment (one document can be used in several). */
export function attachmentFieldUses(p: Person, docId: string): { fieldId: string; label: string }[] {
  return p.sections.flatMap((s) =>
    (s.fields ?? [])
      .filter((f) => f.docId === docId)
      .map((f) => ({ fieldId: f.id, label: `${s.title || 'Untitled section'} › ${f.label || 'Untitled field'}` })),
  );
}

/** Where an attachment is used on a person's card (section › field). */
export function attachmentUses(p: Person, docId: string): string[] {
  const uses: string[] = [];
  if (p.profileDocId === docId) uses.push('Profile picture');
  for (const s of p.sections)
    for (const f of s.fields ?? []) if (f.docId === docId) uses.push(`${s.title || 'Untitled section'} › ${f.label || 'Untitled field'}`);
  return uses;
}

// ---------- placing cards ----------

/** Card size on the board and the usual spacing between related cards (the example tree uses the same). */
export const CARD_W = 230;
export const CARD_H = 92;
export const GAP_X = 380;
export const GAP_Y = 250;

type Pos = { x: number; y: number };

/** True if a card at `pos` would overlap one of the others (with some breathing room). */
export function overlaps(pos: Pos, others: Pos[]): boolean {
  return others.some((o) => Math.abs(o.x - pos.x) < CARD_W + 40 && Math.abs(o.y - pos.y) < CARD_H + 60);
}

/** The nearest free spot to `start`, trying positions along a row (`row`) or out to the sides first. */
export function freeSpot(start: Pos, others: Pos[], prefer: 'row' | 'right' | 'left' = 'row'): Pos {
  const tries: Pos[] = [start];
  for (let i = 1; i < 30; i++) {
    if (prefer === 'right') tries.push({ x: start.x + i * GAP_X, y: start.y });
    else if (prefer === 'left') tries.push({ x: start.x - i * GAP_X, y: start.y });
    else tries.push({ x: start.x + i * GAP_X, y: start.y }, { x: start.x - i * GAP_X, y: start.y });
  }
  return tries.find((p) => !overlaps(p, others)) ?? { x: start.x, y: start.y + GAP_Y };
}

/**
 * Where to put `movingId` now that it's connected to `anchorId`:
 *  - husband / wife / partner: beside them (right, else left);
 *  - child: below the parent (between both parents if there are two), next to any brothers and sisters;
 *  - parent: above the child, beside the other parent if there is one.
 */
export function placeRelative(t: Tree, movingId: string, anchorId: string, how: 'partner' | 'child' | 'parent'): Pos {
  const anchor = t.people[anchorId];
  const others = Object.values(t.people)
    .filter((p) => p.id !== movingId)
    .map((p) => p.position);
  if (!anchor) return t.people[movingId]?.position ?? { x: 0, y: 0 };
  const a = anchor.position;
  if (how === 'partner') {
    const right = freeSpot({ x: a.x + GAP_X, y: a.y }, others, 'right');
    const left = freeSpot({ x: a.x - GAP_X, y: a.y }, others, 'left');
    return Math.abs(right.x - a.x) <= Math.abs(left.x - a.x) ? right : left;
  }
  if (how === 'child') {
    // the parent's other half (their partner), so the child sits under the couple
    const partner = unionsOf(t, anchorId)
      .map((u) => t.people[otherSide(u, anchorId)])
      .find((p) => p && p.id !== movingId);
    const cx = partner ? (a.x + partner.position.x) / 2 : a.x;
    const siblings = childrenOf(t, anchorId)
      .filter((id) => id !== movingId)
      .map((id) => t.people[id]?.position)
      .filter(Boolean) as Pos[];
    if (siblings.length) {
      // next to the rightmost brother or sister, on their row
      const last = siblings.reduce((m, p) => (p.x > m.x ? p : m));
      return freeSpot({ x: last.x + GAP_X, y: last.y }, others, 'right');
    }
    return freeSpot({ x: cx, y: Math.max(a.y, partner?.position.y ?? a.y) + GAP_Y }, others);
  }
  // parent: beside the other parent if there is one, else above the child
  const otherParent = parentsOf(t, anchorId)
    .filter((id) => id !== movingId)
    .map((id) => t.people[id]?.position)
    .find(Boolean);
  if (otherParent) return freeSpot({ x: otherParent.x + GAP_X, y: otherParent.y }, others);
  return freeSpot({ x: a.x, y: a.y - GAP_Y }, others);
}

/** How a new relationship joins two people, from the point of view of placing `movingId` next to the other. */
export function placementFor(r: Relationship, movingId: string): { anchorId: string; how: 'partner' | 'child' | 'parent' } {
  if (r.kind === 'union') return { anchorId: r.aId === movingId ? r.bId : r.aId, how: 'partner' };
  return r.childId === movingId ? { anchorId: r.parentId, how: 'child' } : { anchorId: r.childId, how: 'parent' };
}

/**
 * The free spot nearest `start` with room around it for a small family: the cells given as offsets in card-spacing
 * steps (e.g. [1, 0] = a partner to the right, [0, -1] = a parent above) must be empty too.
 */
export function freeArea(start: Pos, others: Pos[], cells: [number, number][]): Pos {
  const fits = (p: Pos) => [[0, 0] as [number, number], ...cells].every(([cx, cy]) => !overlaps({ x: p.x + cx * GAP_X, y: p.y + cy * GAP_Y }, others));
  for (let ring = 0; ring < 12; ring++)
    for (let gy = -ring; gy <= ring; gy++)
      for (let gx = -ring; gx <= ring; gx++) {
        if (Math.max(Math.abs(gx), Math.abs(gy)) !== ring) continue;
        const p = { x: start.x + gx * GAP_X, y: start.y + gy * GAP_Y };
        if (fits(p)) return p;
      }
  return start;
}
