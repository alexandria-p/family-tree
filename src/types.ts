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
  /** Optional free text about the job (shown once "+ Add notes" is used). */
  notes?: string;
  /** Documents on this card (ids in person.documents, or links to someone else's) that belong to this job. */
  docIds?: string[];
}

export interface DocItem {
  id: string;
  name: string;
  date: FuzzyDate;
  /**
   * Older single-section field, kept in step with `sections[0]` for compatibility.
   * Read sections through docSections() in model.ts.
   */
  section: string;
  /** Titles of this card's sections the document is in (it's listed under each in Documents). */
  sections?: string[];
  /** Optional free-text description, e.g. where the original is or what it shows. */
  note?: string;
  /**
   * Set when this is another person's document shown on this card (e.g. a marriage certificate kept on the
   * husband's card and used on the wife's). Name, date, description, icon and file come from the original;
   * only `sections` (and fields pointing at this id) belong to this card. `name` keeps the name at the time of
   * linking, for when the original has gone.
   */
  link?: { personId: string; docId: string };
  /** The file as uploaded (photos: full size, hidden location details removed). Used for preview and download. */
  fileId?: string;
  /**
   * Photos only: a smaller copy shown in the app (card picture, thumbnails). Missing when the original is
   * already small, or for documents uploaded before copies were kept: then the original is shown.
   */
  thumbId?: string;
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
  /** Has died, but the date isn't known ("Has died (date unknown)"). A death date also means they have died. */
  deceased?: boolean;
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
  /** Recycle bin: things removed from the tree, kept 30 days so they can be put back. Optional for older data. */
  bin?: BinItem[];
}

export type BinKind = 'card' | 'section' | 'field' | 'document' | 'job' | 'relationship' | 'template';

/** Something removed from the tree, as it was, with where it was (so it can go back in the same place). */
export interface BinItem {
  id: string;
  kind: BinKind;
  /** What it was, e.g. 'Section "Army service"'. */
  label: string;
  /** Whose card it was on (or the card itself), by name at the time. */
  from?: string;
  deletedAt: string;
  /** Who removed it (their profile name). */
  deletedBy?: string;
  /** The card it was on (or the card itself, for kind 'card'). */
  personId?: string;
  /** field: the section it was in. */
  sectionId?: string;
  /** Its position in its list (sections, fields, documents, jobs, templates). */
  index?: number;
  /** The removed thing itself: Person, CustomSection, SectionField, DocItem, Job, Relationship or SectionTemplate. */
  item: unknown;
  /** card: the lines it had (put back where both cards still exist). document: whether it was the card's picture. */
  rels?: Relationship[];
  wasProfile?: boolean;
  /** template: the card sections that used it (and their fields' links to its fields), relinked when it's put back. */
  links?: { personId: string; sectionId: string; fields: [string, string][] }[];
}

/** A chat message, or a comment on a card (`personId` set). Not part of the tree: stored and sent on its own. */
export interface ChatMessage {
  id: string;
  /** Signed-in account id (set by the database); in the local demo, the tab's own id. */
  authorId: string;
  /** When it was sent (set by the database). */
  createdAt: string;
  text: string;
  /** A comment on this card. */
  personId?: string;
  editedAt?: string;
  /** Name/colour when it was sent: used when the author's profile can't be looked up (local demo). */
  author?: { name: string; color: string; initials?: string };
}
