// Shared helpers for the GitHub Actions jobs (backup, health check). Node 22, no dependencies.
import { appendFileSync } from 'node:fs';

export const BUCKET = 'tree-files';

export function env(name, { required = true, fallback } = {}) {
  const v = process.env[name] ?? (fallback ? process.env[fallback] : undefined);
  if (required && !v) throw new Error(`Missing ${name} (add it under Settings → Secrets and variables → Actions)`);
  return v;
}

/** Minimal Supabase client using the secret (service role) key. Works with new sb_secret_ keys and legacy JWT keys. */
export function supabase() {
  const url = env('SUPABASE_URL').replace(/\/+$/, '');
  const key = env('SUPABASE_SECRET_KEY', { fallback: 'SUPABASE_SERVICE_ROLE_KEY' });
  const headers = { apikey: key };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`; // legacy JWT key; sb_secret_ keys go in apikey only

  async function req(path, init = {}) {
    const res = await fetch(url + path, { ...init, headers: { ...headers, ...init.headers } });
    if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} → ${res.status} ${(await res.text()).slice(0, 300)}`);
    return res;
  }

  // A stable sort for paging, by each table's primary key (supabase/migrations/0001_init.sql).
  const ORDER = { trees: 'created_at,id', tree_members: 'tree_id,user_id', heartbeat: 'source', orphan_files: 'path', chat_reads: 'tree_id,user_id' };
  return {
    url,
    /** Every row of a table (paged), optionally filtered with a PostgREST query string. */
    async rows(table, query = '') {
      const out = [];
      for (let offset = 0; ; offset += 1000) {
        const sep = query ? '&' : '';
        const res = await req(`/rest/v1/${table}?${query}${sep}limit=1000&offset=${offset}&order=${ORDER[table] ?? 'id'}`);
        const page = await res.json();
        out.push(...page);
        if (page.length < 1000) return out;
      }
    },
    /** Call a database function (POST /rpc/<fn>) and return its result. */
    async rpc(fn, args = {}) {
      const res = await req(`/rest/v1/rpc/${fn}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
      return res.json();
    },
    async count(table, query = '') {
      const res = await req(`/rest/v1/${table}?select=*&limit=1${query ? '&' + query : ''}`, { headers: { Prefer: 'count=exact' } });
      return Number((res.headers.get('content-range') ?? '*/0').split('/')[1]);
    },
    async upsert(table, row) {
      await req(`/rest/v1/${table}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(row),
      });
    },
    /** Files in a folder of the bucket (one level). */
    async listFiles(prefix) {
      const out = [];
      for (let offset = 0; ; offset += 1000) {
        const res = await req(`/storage/v1/object/list/${BUCKET}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }),
        });
        const page = await res.json();
        out.push(...page.filter((f) => f.id)); // entries without an id are sub-folders
        if (page.length < 1000) return out;
      }
    },
    /** Delete rows matching a PostgREST filter (a filter is required, so a mistake can't empty a table). */
    async deleteRows(table, filter) {
      if (!filter) throw new Error('deleteRows needs a filter');
      await req(`/rest/v1/${table}?${filter}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
    },
    /** Delete files from the bucket by full path ("<tree id>/<file id>"). */
    async deleteFiles(paths) {
      for (let i = 0; i < paths.length; i += 100) {
        await req(`/storage/v1/object/${BUCKET}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefixes: paths.slice(i, i + 100) }),
        });
      }
    },
    /** Put a file in the bucket (replacing one at the same path). */
    async uploadFile(path, bytes, type) {
      await req(`/storage/v1/object/${BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`, {
        method: 'POST',
        headers: { 'Content-Type': type || 'application/octet-stream', 'x-upsert': 'true' },
        body: bytes,
      });
    },
    /** Send a message to everyone with the app open on a (private) Realtime channel, as the app's own messages. */
    async broadcast(topic, payload) {
      await req('/realtime/v1/api/broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ topic, event: 'm', payload, private: true }] }),
      });
    },
    /** Ids of every sign-in account (to restore only rows whose people still have an account). */
    async userIds() {
      const ids = new Set();
      for (let page = 1; ; page++) {
        const res = await req(`/auth/v1/admin/users?page=${page}&per_page=1000`);
        const { users = [] } = await res.json();
        users.forEach((u) => ids.add(u.id));
        if (users.length < 1000) return ids;
      }
    },
    /** Upsert many rows (in batches), by the table's primary key. */
    async upsertMany(table, rows, onConflict) {
      for (let i = 0; i < rows.length; i += 200) {
        await req(`/rest/v1/${table}${onConflict ? `?on_conflict=${onConflict}` : ''}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(rows.slice(i, i + 200)),
        });
      }
    },
    async download(path) {
      const res = await req(`/storage/v1/object/authenticated/${BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`);
      return { bytes: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') ?? 'application/octet-stream' };
    },
  };
}

/** Dropbox client (app-folder app, long-lived refresh token). Returns null if not configured. */
export async function dropbox() {
  const key = env('DROPBOX_APP_KEY', { required: false });
  const secret = env('DROPBOX_APP_SECRET', { required: false });
  const refresh = env('DROPBOX_REFRESH_TOKEN', { required: false });
  if (!key || !secret || !refresh) return null;
  const tok = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: key, client_secret: secret }),
  });
  if (!tok.ok) throw new Error(`Dropbox sign-in failed: ${tok.status} ${await tok.text()}`);
  const { access_token } = await tok.json();
  const auth = { Authorization: `Bearer ${access_token}` };
  const api = async (endpoint, body) => {
    const res = await fetch(`https://api.dropboxapi.com/2/${endpoint}`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Dropbox ${endpoint}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  const content = async (endpoint, arg, bytes) => {
    const res = await fetch(`https://content.dropboxapi.com/2/${endpoint}`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': JSON.stringify(arg) },
      body: bytes,
    });
    if (!res.ok) throw new Error(`Dropbox ${endpoint}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  return {
    /** Upload (chunked over 100 MB) into the app folder. */
    async upload(path, bytes) {
      const CHUNK = 100 * 1024 * 1024;
      if (bytes.length <= CHUNK) return content('files/upload', { path, mode: 'overwrite', mute: true }, bytes);
      const { session_id } = await content('files/upload_session/start', { close: false }, bytes.subarray(0, CHUNK));
      let offset = CHUNK;
      for (; offset + CHUNK < bytes.length; offset += CHUNK)
        await content('files/upload_session/append_v2', { cursor: { session_id, offset }, close: false }, bytes.subarray(offset, offset + CHUNK));
      return content(
        'files/upload_session/finish',
        { cursor: { session_id, offset }, commit: { path, mode: 'overwrite', mute: true } },
        bytes.subarray(offset),
      );
    },
    /**
     * Files in a folder of the app folder ('' = the top level). Sub-folders' files only with `recursive`.
     * Each has name, path_lower, size, server_modified and content_hash (Dropbox's fingerprint of the bytes).
     */
    async list(folder = '', { recursive = false } = {}) {
      let r;
      try {
        r = await api('files/list_folder', { path: folder, recursive });
      } catch (e) {
        if (folder && /not_found/.test(e.message)) return []; // folder not created yet
        throw e;
      }
      const out = [...r.entries];
      while (r.has_more) {
        r = await api('files/list_folder/continue', { cursor: r.cursor });
        out.push(...r.entries);
      }
      return out.filter((e) => e['.tag'] === 'file');
    },
    delete: (path) => api('files/delete_v2', { path }),
    /** A file's bytes (null if there's no such file, with `missingOk`). */
    async download(path, { missingOk = false } = {}) {
      const res = await fetch('https://content.dropboxapi.com/2/files/download', { method: 'POST', headers: { ...auth, 'Dropbox-API-Arg': JSON.stringify({ path }) } });
      if (!res.ok) {
        const text = await res.text();
        if (missingOk && res.status === 409 && /not_found/.test(text)) return null;
        throw new Error(`Dropbox files/download: ${res.status} ${text}`);
      }
      return Buffer.from(await res.arrayBuffer());
    },
  };
}

/** Markdown for the job's summary page in GitHub Actions (no family data — counts only). */
export function summary(md) {
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
}

export function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

export const BACKUP_PREFIX = 'family-tree-';
/** Plain gzipped JSON; `.age` is added when the optional BACKUP_AGE_RECIPIENT encryption key is set. */
export const BACKUP_SUFFIX = '.json.gz';
export const BACKUP_SUFFIXES = ['.json.gz', '.json.gz.age'];
export const isBackupName = (n) => n.startsWith(BACKUP_PREFIX) && BACKUP_SUFFIXES.some((s) => n.endsWith(s));

/** Backups to delete: keep the newest 14 daily backups, plus the newest backup of each of the last 12 months. */
export function backupsToPrune(names, now = new Date()) {
  const dated = names
    .map((n) => ({ n, d: n.slice(BACKUP_PREFIX.length, BACKUP_PREFIX.length + 10) }))
    .filter((x) => isBackupName(x.n) && /^\d{4}-\d{2}-\d{2}$/.test(x.d))
    .sort((a, b) => b.d.localeCompare(a.d));
  const keep = new Set(dated.slice(0, 14).map((x) => x.n));
  const months = new Set();
  const oldest = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)).toISOString().slice(0, 7);
  for (const x of dated) {
    const m = x.d.slice(0, 7);
    if (m >= oldest && !months.has(m)) {
      months.add(m);
      keep.add(x.n);
    }
  }
  return dated.filter((x) => !keep.has(x.n)).map((x) => x.n);
}
