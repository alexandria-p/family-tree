import { supabase } from './supabase';
import type { StorageAdapter } from './storage';
import type { BinItem, ChatMessage, Person, Relationship, SectionTemplate, Tree } from './types';

/**
 * The shared tree in Supabase (tables and policies: supabase/migrations).
 *
 * One row per person / relationship / section template, with the object itself in `data`. Saving sends only
 * the rows that changed since the last save (or since they last arrived from a collaborator), so two people
 * editing different cards never overwrite each other. Files live in the private `tree-files` bucket at
 * `<tree id>/<file id>`.
 */

export type Role = 'owner' | 'editor' | 'viewer';
export interface CloudTree {
  id: string;
  name: string;
  role: Role;
}

export class CloudError extends Error {
  constructor(
    public kind: 'no-tree' | 'load',
    message: string,
  ) {
    super(message);
  }
}

const sb = () => {
  if (!supabase) throw new CloudError('load', 'The site is not connected to the database.');
  return supabase;
};

const fail = (what: string, e: { message: string } | null) => {
  if (e) throw new CloudError('load', `${what}: ${e.message}`);
};

/** The tree this person belongs to (if several: one they own, else the oldest membership). */
export async function findMyTree(userId: string): Promise<CloudTree> {
  const { data: memberships, error } = await sb().from('tree_members').select('tree_id, role, added_at').eq('user_id', userId);
  fail("Couldn't look up your family tree", error);
  if (!memberships?.length) throw new CloudError('no-tree', "You haven't been added to a family tree yet.");
  const rank = (r: string) => (r === 'owner' ? 0 : r === 'editor' ? 1 : 2);
  const m = [...memberships].sort((a, b) => rank(a.role) - rank(b.role) || String(a.added_at).localeCompare(String(b.added_at)))[0];
  const { data: tree, error: e2 } = await sb().from('trees').select('id, name').eq('id', m.tree_id).maybeSingle();
  fail("Couldn't open your family tree", e2);
  if (!tree) throw new CloudError('no-tree', "Your family tree couldn't be found.");
  return { id: tree.id, name: tree.name, role: m.role as Role };
}

const TABLES = { people: 'people', relationships: 'relationships', templates: 'section_templates', bin: 'bin_items' } as const;
const PAGE = 1000;

async function allRows<T>(table: string, treeId: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb().from(table).select('id, data').eq('tree_id', treeId).order('id').range(from, from + PAGE - 1);
    fail("Couldn't load the family tree", error);
    out.push(...(data ?? []).map((r) => r.data as T));
    if (!data || data.length < PAGE) return out;
  }
}

export async function loadTree(treeId: string): Promise<Tree> {
  const [people, relationships, templates, bin] = await Promise.all([
    allRows<Person>(TABLES.people, treeId),
    allRows<Relationship>(TABLES.relationships, treeId),
    allRows<SectionTemplate>(TABLES.templates, treeId),
    allRows<BinItem>(TABLES.bin, treeId),
  ]);
  return { version: 1, people: Object.fromEntries(people.map((p) => [p.id, p])), relationships, templates, bin };
}

// ---------- comparing and saving ----------

/** JSON with sorted keys and without `undefined`, so the same object always gives the same text (the database reorders keys). */
export function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x,
  );
}
export const same = (a: unknown, b: unknown) => a === b || canonical(a) === canonical(b);

interface Changes<T> {
  upsert: T[];
  remove: string[];
}
export interface TreeDiff {
  people: Changes<Person>;
  relationships: Changes<Relationship>;
  templates: Changes<SectionTemplate>;
  bin: Changes<BinItem>;
}

export function diffList<T extends { id: string }>(before: T[], after: T[]): Changes<T> {
  const old = new Map(before.map((x) => [x.id, x]));
  const now = new Set(after.map((x) => x.id));
  return {
    upsert: after.filter((x) => !same(old.get(x.id), x)),
    remove: before.filter((x) => !now.has(x.id)).map((x) => x.id),
  };
}

/** What changed between `base` (as last saved / received) and `next`. */
export function diffTrees(base: Tree, next: Tree): TreeDiff {
  return {
    people: diffList(Object.values(base.people), Object.values(next.people)),
    relationships: diffList(base.relationships, next.relationships),
    templates: diffList(base.templates ?? [], next.templates ?? []),
    bin: diffList(base.bin ?? [], next.bin ?? []),
  };
}

export const isEmptyDiff = (d: TreeDiff) =>
  !d.people.upsert.length && !d.people.remove.length && !d.relationships.upsert.length && !d.relationships.remove.length && !d.templates.upsert.length && !d.templates.remove.length && !d.bin.upsert.length && !d.bin.remove.length;

export function applyList<T extends { id: string }>(list: T[], c: Changes<T>): T[] {
  const up = new Map(c.upsert.map((x) => [x.id, x]));
  const gone = new Set(c.remove);
  const out = list.filter((x) => !gone.has(x.id)).map((x) => up.get(x.id) ?? x);
  const have = new Set(out.map((x) => x.id));
  return [...out, ...c.upsert.filter((x) => !have.has(x.id))];
}

/** `base` with a diff applied (used to move the saved baseline forward after a save). */
export function applyDiff(base: Tree, d: TreeDiff): Tree {
  const people = { ...base.people };
  d.people.remove.forEach((id) => delete people[id]);
  d.people.upsert.forEach((p) => (people[p.id] = p));
  return {
    ...base,
    people,
    relationships: applyList(base.relationships, d.relationships),
    templates: applyList(base.templates ?? [], d.templates),
    bin: applyList(base.bin ?? [], d.bin),
  };
}

const CHUNK = 200;

async function write<T extends { id: string }>(table: string, treeId: string, c: Changes<T>) {
  for (let i = 0; i < c.upsert.length; i += CHUNK) {
    const rows = c.upsert.slice(i, i + CHUNK).map((x) => ({ tree_id: treeId, id: x.id, data: x }));
    const { error } = await sb().from(table).upsert(rows, { onConflict: 'tree_id,id' });
    if (error) throw new Error(`Saving failed: ${error.message}`);
  }
  for (let i = 0; i < c.remove.length; i += CHUNK) {
    const { error } = await sb().from(table).delete().eq('tree_id', treeId).in('id', c.remove.slice(i, i + CHUNK));
    if (error) throw new Error(`Saving failed: ${error.message}`);
  }
}

export async function saveDiff(treeId: string, d: TreeDiff): Promise<void> {
  await write(TABLES.templates, treeId, d.templates);
  await write(TABLES.people, treeId, d.people);
  await write(TABLES.relationships, treeId, d.relationships);
  await write(TABLES.bin, treeId, d.bin);
}

// ---------- files ----------

const BUCKET = 'tree-files';
/** File types the bucket accepts (supabase/migrations/0001_init.sql); anything else is stored as a plain download. */
const BUCKET_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'image/bmp',
  'application/pdf', 'text/plain', 'text/csv', 'application/rtf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.oasis.opendocument.text', 'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'video/mp4', 'video/webm', 'video/quicktime',
  'application/octet-stream',
]);

/** Why an upload failed, as far as the storage service says. */
export type UploadErrorKind = 'too-big' | 'full' | 'other';

export class UploadError extends Error {
  constructor(
    public kind: UploadErrorKind,
    message: string,
  ) {
    super(message);
  }
}

function uploadErrorKind(e: { message?: string; statusCode?: string | number; status?: number }): UploadErrorKind {
  const msg = (e.message ?? '').toLowerCase();
  const code = String(e.statusCode ?? e.status ?? '');
  if (code === '413' || msg.includes('maximum allowed size') || msg.includes('too large')) return 'too-big';
  if (code === '402' || /quota|storage (limit|full|size)|exceed.*(storage|space)|insufficient/.test(msg)) return 'full';
  return 'other';
}

/** Photos and documents in the private bucket. The tree JSON only stores file ids. */
export function cloudFiles(treeId: string): Pick<StorageAdapter, 'putFile' | 'getFile' | 'deleteFile' | 'usage'> {
  const path = (id: string) => `${treeId}/${id}`;
  return {
    async putFile(id, blob) {
      const contentType = BUCKET_TYPES.has(blob.type) ? blob.type : 'application/octet-stream';
      const { error } = await sb().storage.from(BUCKET).upload(path(id), blob, { contentType, upsert: true });
      if (error) throw new UploadError(uploadErrorKind(error), `Uploading the file failed: ${error.message}`);
    },
    async getFile(id) {
      const { data, error } = await sb().storage.from(BUCKET).download(path(id));
      if (error) {
        console.warn('file download failed', error.message);
        return undefined;
      }
      return data;
    },
    async deleteFile(id) {
      const { error } = await sb().storage.from(BUCKET).remove([path(id)]);
      if (error) console.warn('file delete failed', error.message);
    },
    /** Whole bucket (that's what counts against the plan's storage quota); migration 0004. */
    async usage() {
      const { data, error } = await sb().rpc('storage_used');
      if (error || data == null) return null;
      return Number(data);
    },
  };
}

// ---------- chat (and comments on cards) ----------

export interface ChatAuthor {
  name: string;
  color: string;
  initials?: string;
}
type ChatRow = { id: string; author_id: string; created_at: string; data: Omit<ChatMessage, 'id' | 'authorId' | 'createdAt'> };
const fromRow = (r: ChatRow): ChatMessage => ({ ...r.data, id: r.id, authorId: r.author_id, createdAt: r.created_at });
/** The chat table arrives with a migration: until it has run, the chat is simply empty. */
const noTable = (e: { message: string; code?: string } | null) => !!e && (e.code === 'PGRST205' || /Could not find the table/.test(e.message));
const CHAT_COLS = 'id, author_id, created_at, data';
/** Chat messages load this many at a time (older ones as you scroll up); comments on cards all load. */
export const CHAT_PAGE = 100;
const COMMENTS_MAX = 2000;

export interface ChatLoad {
  messages: ChatMessage[];
  /** There are chat messages older than the ones loaded. */
  hasOlder: boolean;
  /** Everything up to this was read; chat messages (not comments) up to `chatRead`; plus the ids in `seen`. */
  lastRead: string | null;
  chatRead: string | null;
  seen: string[];
}

/** The latest chat messages and every comment on a card (oldest first), and what this person has read. */
export async function loadChat(treeId: string, userId: string): Promise<ChatLoad> {
  const [chat, comments, read] = await Promise.all([
    sb().from('chat_messages').select(CHAT_COLS).eq('tree_id', treeId).is('person_id', null).order('created_at', { ascending: false }).limit(CHAT_PAGE),
    sb().from('chat_messages').select(CHAT_COLS).eq('tree_id', treeId).not('person_id', 'is', null).order('created_at', { ascending: false }).limit(COMMENTS_MAX),
    sb().from('chat_reads').select('last_read_at, chat_read_at, seen').eq('tree_id', treeId).eq('user_id', userId).maybeSingle(),
  ]);
  if (noTable(chat.error)) return { messages: [], hasOlder: false, lastRead: null, chatRead: null, seen: [] };
  fail("Couldn't load the chat", chat.error ?? comments.error);
  const rows = [...((chat.data ?? []) as ChatRow[]), ...((comments.data ?? []) as ChatRow[])].map(fromRow);
  return {
    messages: rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
    hasOlder: (chat.data?.length ?? 0) === CHAT_PAGE,
    lastRead: (read.data?.last_read_at as string | undefined) ?? null,
    chatRead: (read.data?.chat_read_at as string | undefined) ?? null,
    seen: Array.isArray(read.data?.seen) ? (read.data.seen as string[]) : [],
  };
}

/** The chat messages just before `before` (oldest first), as you scroll up. */
export async function loadOlderChat(treeId: string, before: string): Promise<{ messages: ChatMessage[]; hasOlder: boolean }> {
  const { data, error } = await sb()
    .from('chat_messages')
    .select(CHAT_COLS)
    .eq('tree_id', treeId)
    .is('person_id', null)
    .lt('created_at', before)
    .order('created_at', { ascending: false })
    .limit(CHAT_PAGE);
  fail("Couldn't load earlier messages", error);
  return { messages: ((data ?? []) as ChatRow[]).map(fromRow).reverse(), hasOlder: (data?.length ?? 0) === CHAT_PAGE };
}

/** Names and colours of the people who wrote messages (from their profiles, so nobody can post as someone else). */
export async function loadChatAuthors(ids: string[]): Promise<Record<string, ChatAuthor>> {
  if (!ids.length) return {};
  const { data, error } = await sb().from('profiles').select('id, name, initials, color').in('id', ids);
  fail("Couldn't look up who wrote in the chat", error);
  return Object.fromEntries((data ?? []).map((p) => [p.id as string, { name: p.name as string, color: p.color as string, initials: (p.initials as string) || undefined }]));
}

export async function sendChatMessage(treeId: string, m: Pick<ChatMessage, 'id' | 'text' | 'personId'>): Promise<ChatMessage> {
  const data = { text: m.text, ...(m.personId ? { personId: m.personId } : {}) };
  const { data: row, error } = await sb().from('chat_messages').insert({ tree_id: treeId, id: m.id, data }).select(CHAT_COLS).single();
  fail("Couldn't send the message", error);
  return fromRow(row as ChatRow);
}

export async function editChatMessage(treeId: string, m: ChatMessage): Promise<ChatMessage> {
  const { id, authorId: _a, createdAt: _c, author: _au, ...data } = m;
  const { data: row, error } = await sb().from('chat_messages').update({ data }).eq('tree_id', treeId).eq('id', id).select(CHAT_COLS).single();
  fail("Couldn't change the message", error);
  return fromRow(row as ChatRow);
}

export async function deleteChatMessage(treeId: string, id: string): Promise<void> {
  const { error } = await sb().from('chat_messages').delete().eq('tree_id', treeId).eq('id', id);
  fail("Couldn't delete the message", error);
}

export async function setChatRead(treeId: string, userId: string, r: { lastRead: string | null; chatRead: string | null; seen: string[] }): Promise<void> {
  const row = { tree_id: treeId, user_id: userId, seen: r.seen, last_read_at: r.lastRead ?? new Date(0).toISOString(), chat_read_at: r.chatRead };
  const { error } = await sb().from('chat_reads').upsert(row, { onConflict: 'tree_id,user_id' });
  if (!noTable(error)) fail("Couldn't save that you've read the chat", error);
}

/** Everyone who uses this tree (to @mention them): account id → name and colour. */
export async function loadTreeUsers(treeId: string): Promise<Record<string, ChatAuthor>> {
  const { data, error } = await sb().from('tree_members').select('user_id').eq('tree_id', treeId);
  fail("Couldn't look up who uses the family tree", error);
  return loadChatAuthors((data ?? []).map((m) => m.user_id as string));
}
