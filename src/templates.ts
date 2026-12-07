import { formatDate, hasDate, uid } from './model';
import { findDate } from './ocr';
import type { CustomSection, FieldType, SectionField, SectionTemplate, TemplateField, Tree } from './types';

/**
 * Section templates: a board-wide snapshot of a section's title and fields (labels + input types, no values).
 *
 * - "Save as template" snapshots a section and links it (section.templateId, field.templateFieldId).
 *   Editing the section afterwards does not change the template.
 * - "Update template" replaces the template with the section's current title/fields, then either
 *   only affects sections added from now on ('new') or also syncs every other linked section ('all').
 * - Syncing ('all'): renamed titles/labels are renamed everywhere, new fields are added, removed fields
 *   are removed only where they are empty (a filled-in field stays on that card, unlinked), and fields are
 *   put in the template's order (a card's own extra fields stay where they are).
 */

export type ApplyMode = 'all' | 'new';

export const templatesOf = (t: Tree): SectionTemplate[] => t.templates ?? [];
export const findTemplate = (t: Tree, id: string | undefined) => (id ? templatesOf(t).find((x) => x.id === id) : undefined);

/** A field has something entered in it. */
export function fieldInUse(f: SectionField): boolean {
  return !!(f.text?.trim() || hasDate(f.date) || f.docId);
}

/** Every section on the board linked to a template. */
export function templateUses(t: Tree, templateId: string): { personId: string; section: CustomSection }[] {
  const out: { personId: string; section: CustomSection }[] = [];
  for (const p of Object.values(t.people)) for (const s of p.sections) if (s.templateId === templateId) out.push({ personId: p.id, section: s });
  return out;
}

/** New section (with empty fields) from a template. */
export function sectionFromTemplate(tpl: SectionTemplate): CustomSection {
  return {
    id: uid(),
    title: tpl.title,
    text: '',
    templateId: tpl.id,
    fields: tpl.fields.map((f) => ({ id: uid(), label: f.label, type: f.type, templateFieldId: f.id })),
  };
}

/** Template fields from a section's current fields, keeping ids of fields already in `prev`; links the section's fields. */
function snapshotFields(section: CustomSection, prev?: SectionTemplate): TemplateField[] {
  const known = new Set(prev?.fields.map((f) => f.id));
  return (section.fields ?? []).map((f) => {
    if (!f.templateFieldId || !known.has(f.templateFieldId)) f.templateFieldId = uid();
    known.delete(f.templateFieldId); // a template field id can only be used once
    return { id: f.templateFieldId, label: f.label.trim(), type: f.type };
  });
}

/** Save a section (in the draft tree) as a new template, linking the section to it. */
export function saveAsTemplate(t: Tree, personId: string, sectionId: string): SectionTemplate | undefined {
  const s = t.people[personId]?.sections.find((x) => x.id === sectionId);
  if (!s) return;
  (s.fields ?? []).forEach((f) => delete f.templateFieldId);
  const tpl: SectionTemplate = { id: uid(), title: s.title.trim(), fields: snapshotFields(s), updatedAt: new Date().toISOString() };
  s.templateId = tpl.id;
  t.templates = [...templatesOf(t), tpl];
  return tpl;
}

/** The template a section would produce if it were used to update its template now. */
export function proposedFromSection(t: Tree, section: CustomSection): SectionTemplate | undefined {
  const prev = findTemplate(t, section.templateId);
  if (!prev) return;
  const copy = structuredClone(section);
  return { ...prev, title: copy.title.trim(), fields: snapshotFields(copy, prev) };
}

/** Update a template from a section in the draft tree. */
export function updateTemplateFromSection(t: Tree, personId: string, sectionId: string, mode: ApplyMode) {
  const s = t.people[personId]?.sections.find((x) => x.id === sectionId);
  const prev = findTemplate(t, s?.templateId);
  if (!s || !prev) return;
  commitTemplate(t, { ...prev, title: s.title.trim(), fields: snapshotFields(s, prev) }, mode, sectionId);
}

/** Store a changed template in the draft tree and, for 'all', sync every linked section except `exceptSectionId`. */
export function commitTemplate(t: Tree, tpl: SectionTemplate, mode: ApplyMode, exceptSectionId?: string) {
  const next = { ...tpl, title: tpl.title.trim(), fields: tpl.fields.map((f) => ({ ...f, label: f.label.trim() })), updatedAt: new Date().toISOString() };
  t.templates = templatesOf(t).map((x) => (x.id === tpl.id ? next : x));
  if (mode !== 'all') return;
  for (const p of Object.values(t.people))
    for (const s of p.sections) if (s.templateId === tpl.id && s.id !== exceptSectionId) syncSection(s, next);
}

const sameFamily = (a: FieldType, b: FieldType) =>
  a === b || (['text', 'paragraph'].includes(a) && ['text', 'paragraph'].includes(b)) || (['photo', 'attachment'].includes(a) && ['photo', 'attachment'].includes(b));

/** Bring one linked section in line with its template (see the rules at the top of this file). */
export function syncSection(s: CustomSection, tpl: SectionTemplate) {
  s.title = tpl.title;
  const fields = s.fields ?? [];
  const byTpl = new Map<string, SectionField>();
  for (const f of fields) if (f.templateFieldId && !byTpl.has(f.templateFieldId)) byTpl.set(f.templateFieldId, f); // the first, if copied
  const linked: SectionField[] = tpl.fields.map((tf) => {
    const f = byTpl.get(tf.id);
    if (!f) return { id: uid(), label: tf.label, type: tf.type, templateFieldId: tf.id };
    f.label = tf.label;
    // Only change the input type if nothing is lost by doing so.
    if (!fieldInUse(f) || sameFamily(f.type, tf.type)) f.type = tf.type;
    return f;
  });
  // Fields keep their place among this card's own fields: the template's fields fill the places its fields
  // had here, in the template's order (so a reorder applies), and new ones follow the last of them.
  const keep = new Set(tpl.fields.map((x) => x.id));
  const queue = [...linked];
  const out: SectionField[] = [];
  let lastSlot = -1;
  for (const f of fields) {
    if (f.templateFieldId && keep.has(f.templateFieldId) && byTpl.get(f.templateFieldId) !== f) delete f.templateFieldId; // a second copy → this card's own
    if (f.templateFieldId && keep.has(f.templateFieldId)) {
      out.push(queue.shift()!);
      lastSlot = out.length;
    } else if (!f.templateFieldId) out.push(f); // this card's own field
    else if (fieldInUse(f)) {
      delete f.templateFieldId; // removed from the template but filled in here → keep as this card's own field
      out.push(f);
    } // removed from the template and empty here → removed
  }
  out.splice(lastSlot < 0 ? 0 : lastSlot, 0, ...queue);
  s.fields = out;
}

export interface TemplateDiff {
  title?: [string, string];
  added: string[];
  removed: { label: string; keptOn: number }[];
  renamed: [string, string][];
  retyped: string[];
  /** The fields kept from before are in a different order. */
  reordered: boolean;
  /** Field labels in the new order. */
  order: string[];
}

/** What changes between a template and a proposed new version (for the update dialog). */
export function diffTemplate(t: Tree, prev: SectionTemplate, next: SectionTemplate, exceptSectionId?: string): TemplateDiff {
  const old = new Map(prev.fields.map((f) => [f.id, f]));
  const nw = new Set(next.fields.map((f) => f.id));
  const uses = templateUses(t, prev.id).filter((u) => u.section.id !== exceptSectionId);
  return {
    title: prev.title !== next.title ? [prev.title, next.title] : undefined,
    added: next.fields.filter((f) => !old.has(f.id)).map((f) => f.label || 'Untitled field'),
    removed: prev.fields
      .filter((f) => !nw.has(f.id))
      .map((f) => ({
        label: f.label || 'Untitled field',
        keptOn: uses.filter((u) => (u.section.fields ?? []).some((x) => x.templateFieldId === f.id && fieldInUse(x))).length,
      })),
    renamed: next.fields.filter((f) => old.has(f.id) && old.get(f.id)!.label !== f.label).map((f) => [old.get(f.id)!.label, f.label]),
    retyped: next.fields.filter((f) => old.has(f.id) && old.get(f.id)!.type !== f.type).map((f) => f.label),
    reordered:
      prev.fields.filter((f) => nw.has(f.id)).map((f) => f.id).join() !== next.fields.filter((f) => old.has(f.id)).map((f) => f.id).join(),
    order: next.fields.map((f) => f.label || 'Untitled field'),
  };
}

export const isEmptyDiff = (d: TemplateDiff) => !d.title && !d.added.length && !d.removed.length && !d.renamed.length && !d.retyped.length && !d.reordered;

/** Remove a template; sections made from it keep their fields and just stop being linked. */
export function deleteTemplate(t: Tree, id: string) {
  t.templates = templatesOf(t).filter((x) => x.id !== id);
  for (const p of Object.values(t.people))
    for (const s of p.sections)
      if (s.templateId === id) {
        delete s.templateId;
        (s.fields ?? []).forEach((f) => delete f.templateFieldId);
      }
}

const textual = (t: FieldType) => t === 'text' || t === 'paragraph';
const holdsDoc = (t: FieldType) => t === 'photo' || t === 'attachment';
const quote = (s: string) => `“${s.length > 60 ? s.slice(0, 57).trimEnd() + '…' : s}”`;
const MONTH_WORD = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?/gi;
const DATE_FILLER = /\b(c|ca|circa|abt|about|approx|approximately|est|estimated|of|the|around)\b\.?/gi;

export interface Retype {
  /** What happens to what's entered, for the person to read ('' when nothing is entered or it stays as it is). */
  note: string;
  /** Something entered would be removed. */
  lossy: boolean;
  /** Change the field's type and convert what's entered. */
  apply: (f: SectionField) => void;
}

/**
 * Changing a field's input type: what's entered is converted where it can be (text ↔ date, short text ↔
 * paragraph, photo ↔ attachment); anything that can't be shown in the new type is removed (and `lossy` says so,
 * so the caller asks first). A document taken out of a field stays under Documents.
 */
export function retypeField(f: SectionField, to: FieldType, docName = 'The document'): Retype {
  const setType = (x: SectionField) => void (x.type = to);
  const text = f.text?.trim() ?? '';
  const from = f.type;
  if (from === to || (textual(from) && textual(to)) || (holdsDoc(from) && holdsDoc(to)))
    return { note: '', lossy: false, apply: setType };
  if (textual(from) && text) {
    if (to === 'date') {
      const d = findDate(text);
      if (d) {
        const rest = text.replace(/\d+(st|nd|rd|th)?/g, '').replace(MONTH_WORD, '').replace(DATE_FILLER, '').replace(/[\s.,/\\-]+/g, '');
        return {
          note: `${quote(text)} becomes the date ${formatDate(d)}.${rest ? ' The rest of the text is removed.' : ''}`,
          lossy: !!rest,
          apply: (x) => {
            setType(x);
            x.date = d;
            delete x.text;
          },
        };
      }
      return { note: `${quote(text)} isn't a date, so it will be removed.`, lossy: true, apply: (x) => (setType(x), void delete x.text) };
    }
    return { note: `${quote(text)} will be removed: this type holds a photo or file, not text.`, lossy: true, apply: (x) => (setType(x), void delete x.text) };
  }
  if (from === 'date' && hasDate(f.date)) {
    if (textual(to))
      return {
        note: `The date ${formatDate(f.date)} is kept, as text.`,
        lossy: false,
        apply: (x) => {
          setType(x);
          x.text = formatDate(x.date);
          delete x.date;
        },
      };
    return { note: `The date ${formatDate(f.date)} will be removed.`, lossy: true, apply: (x) => (setType(x), void delete x.date) };
  }
  if (holdsDoc(from) && f.docId)
    return { note: `${quote(docName)} is taken out of this field. It stays under Documents.`, lossy: true, apply: (x) => (setType(x), void delete x.docId) };
  return { note: '', lossy: false, apply: setType };
}
