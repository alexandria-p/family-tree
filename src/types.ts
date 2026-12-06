export type Gender = 'female' | 'male' | 'other' | 'unknown';

/** A date that may be partial (year only, month + year) and may be estimated. */
export interface FuzzyDate {
  year?: number;
  month?: number; // 1-12
  day?: number;
  estimated?: boolean;
}

export interface Job {
  id: string;
  title: string;
  start: FuzzyDate;
  end: FuzzyDate;
}

export interface DocItem {
  id: string;
  name: string;
  date: FuzzyDate;
  /** Section title used to group documents; '' = ungrouped. */
  section: string;
  fileId?: string;
  fileName?: string;
  mime?: string;
  /** Emoji shown for this document when it has no image preview (chosen by the user). */
  icon?: string;
  addedAt: string;
}

export type FieldType = 'text' | 'paragraph' | 'date' | 'photo' | 'attachment';

/** A user-defined field inside a custom section, e.g. "Regiment" (text) or "Discharge papers" (attachment). */
export interface SectionField {
  id: string;
  label: string;
  type: FieldType;
  /** text / paragraph */
  text?: string;
  /** date */
  date?: FuzzyDate;
  /** photo / attachment: id of a DocItem in this person's documents (shown under Documents) */
  docId?: string;
  /** The template field this came from, if the section uses a template. */
  templateFieldId?: string;
}

export interface CustomSection {
  id: string;
  title: string;
  /** Free text for the section. */
  text: string;
  /** Added fields. Optional for data saved before fields existed. */
  fields?: SectionField[];
  /** The board template this section was created from / saved as, if any. */
  templateId?: string;
}

export interface TemplateField {
  id: string;
  label: string;
  type: FieldType;
}

/** A board-wide snapshot of a section's title and fields (no values), used for "+ Add section". */
export interface SectionTemplate {
  id: string;
  title: string;
  fields: TemplateField[];
  updatedAt: string;
}

export interface Person {
  id: string;
  firstName: string;
  /** Middle name(s). Optional for data saved before this field existed. */
  middleName?: string;
  /** Nickname or preferred name ("Bob"), shown in quotes after the first name. Optional for older data. */
  knownAs?: string;
  surname: string;
  maidenName: string;
  gender: Gender;
  birth: FuzzyDate;
  death: FuzzyDate;
  position: { x: number; y: number };
  /** id of a DocItem (image) used as the card's profile picture */
  profileDocId?: string;
  documents: DocItem[];
  sections: CustomSection[];
  jobs: Job[];
}

/**
 * Manual adjustments to how a line is drawn (canvas units, relative to the automatic route,
 * so lines still follow their cards when cards move).
 */
export interface EdgeRoute {
  /** Couple line: vertical shift of the horizontal line between partners. */
  dy?: number;
  /** Line(s) down to children: vertical shift of the horizontal "bus". */
  busDy?: number;
  /** Line(s) down to children: horizontal shift of the vertical drop from the parent(s). */
  dropDx?: number;
  /** Per child: horizontal shift of the vertical line into the child card. */
  endDx?: number;
}

export interface ParentLink {
  id: string;
  kind: 'parent';
  parentId: string;
  childId: string;
  route?: EdgeRoute;
}

export type UnionKind = 'married' | 'unmarried' | 'partner';
export type PartnerSubtype = '' | 'long-term' | 'outside-marriage' | 'co-parent';
export type EndReason = '' | 'divorced' | 'separated' | 'widowed' | 'unknown';

export interface Union {
  id: string;
  kind: 'union';
  aId: string;
  bId: string;
  unionKind: UnionKind;
  partnerSubtype: PartnerSubtype;
  /** Marriage date for married couples, otherwise relationship start. */
  start: FuzzyDate;
  /** Divorce / separation / death date. */
  end: FuzzyDate;
  endReason: EndReason;
  route?: EdgeRoute;
}

export type Relationship = ParentLink | Union;

export interface Tree {
  version: 1;
  people: Record<string, Person>;
  relationships: Relationship[];
  /** Section templates. Optional for data saved before templates existed. */
  templates?: SectionTemplate[];
}
