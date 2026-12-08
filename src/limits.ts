/**
 * How long text may be, and how big a file. The database only limits whole rows (a card must stay under
 * 1 MB, a relationship or template under 100 KB) and live updates to other people are capped at 256 KB
 * per message on Supabase's free plan, so each box gets its own generous limit to keep any card well
 * inside those. Profile name (80) and initials (3) match the database's own checks.
 */
export const LIMIT = {
  /** first, middle, surname, maiden name, nickname */
  name: 100,
  /** job title, section title, field label, document name, template title */
  title: 150,
  /** a one-line text field in a section */
  text: 500,
  /** a document's description */
  note: 2000,
  /** a section's free text or a paragraph field (about four printed pages) */
  paragraph: 10000,
  /** a chat message or comment */
  chat: 2000,
  /** profile name: the database allows 80 */
  profileName: 80,
  /** email address (the most an address can be) */
  email: 254,
  /** password: Supabase only uses the first 72 characters */
  password: 72,
} as const;

/** Show the count once this share of the limit is used. */
export const WARN_AT = 0.8;

/** The storage bucket rejects anything bigger (migration 0004; the most Supabase's free plan allows per file). */
export const MAX_FILE_MB = 50;
export const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;

/** Live updates to collaborators are capped at 256 KB per message; warn well before a card gets there. */
export const CARD_WARN_BYTES = 150 * 1024;

export const cardBytes = (o: unknown) => new Blob([JSON.stringify(o)]).size;

export const clampText = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);

export const fileTooBig = (f: Blob) => f.size > MAX_FILE_BYTES;

export const sizeLabel = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * File storage allowed by the Supabase plan (Free: 1 GB). Set VITE_STORAGE_QUOTA_MB when building if the
 * plan changes (e.g. Pro: 102400).
 */
export const STORAGE_QUOTA_BYTES = (Number(import.meta.env.VITE_STORAGE_QUOTA_MB) || 1024) * 1024 * 1024;
/** Show "storage nearly full" from this share of the quota. */
export const STORAGE_WARN_AT = 0.8;

/**
 * Database size allowed by the Supabase plan (Free: 500 MB). Set VITE_DB_QUOTA_MB when building if the plan
 * changes (e.g. Pro: 8192).
 */
export const DB_QUOTA_BYTES = (Number(import.meta.env.VITE_DB_QUOTA_MB) || 500) * 1024 * 1024;
