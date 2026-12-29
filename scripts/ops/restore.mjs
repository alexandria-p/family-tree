#!/usr/bin/env node
/**
 * Put the app back to how it was in a backup: every tree in it, with its cards, lines, section templates, recycle
 * bin, members, files, chat and card comments (and who had read what), change history, plus people's names, colours and
 * preferences. Run from GitHub: Actions → "Restore from backup" (it backs up the current state first).
 *
 *   RESTORE_FROM   "latest" (the newest nightly backup), a backup's file name (as the preview lists them), or a
 *                  path to a backup file on this computer
 *   RESTORE_MODE   "preview" (default: only says what would change) or "restore"
 *   RESTORE_CONFIRM  must be "RESTORE" to restore
 *   BACKUP_AGE_IDENTITY  the private key, only for encrypted (.age) backups
 *   + SUPABASE_URL, SUPABASE_SECRET_KEY, and DROPBOX_* to fetch from Dropbox
 *
 * Files: older backups carry them inside; newer ones list them (fileRefs) and each is fetched from Dropbox's
 * files/ folder (files-sync.mjs), decrypted with BACKUP_AGE_IDENTITY if it was encrypted. Only files missing
 * from storage are put back.
 *
 * Restoring replaces each backed-up tree's contents: rows that aren't in the backup are removed, rows that are
 * are put back as they were. Trees that aren't in the backup, and files in storage, are left alone (a file not
 * used any more is cleaned up by the nightly backup as usual). People whose sign-in account no longer exists
 * can't be made members again; their chat messages are skipped and reported. Open apps are told to reload.
 *
 * Logs only counts — never family data.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { env, dropbox, isBackupName, summary, supabase } from './lib.mjs';
import { fetchFile } from './files-sync.mjs';

const from = (process.env.RESTORE_FROM || 'latest').trim();
const restoring = (process.env.RESTORE_MODE || 'preview').trim().toLowerCase().startsWith('restore');
if (restoring && process.env.RESTORE_CONFIRM?.trim() !== 'RESTORE') {
  summary('### ❌ Not restored\n\nTo restore, type **RESTORE** in the "confirm" box. Nothing was changed.');
  process.exit(1);
}
const db = supabase();
let filesDbx = null; // Dropbox, for files listed in the backup (fileRefs)
let missingFiles = 0;
const lines = [];
const say = (s) => lines.push(s);

// ---- 1. find and read the backup
const FOLDERS = ['', '/pre-deploy', '/pre-restore'];
async function fetchBackup() {
  if (existsSync(from)) return { name: from.split('/').pop(), bytes: readFileSync(from) };
  const dbx = await dropbox();
  if (!dbx) return fromArtifacts();
  const all = [];
  for (const f of FOLDERS) for (const e of await dbx.list(f)) if (isBackupName(e.name)) all.push({ ...e, folder: f });
  all.sort((a, b) => (b.server_modified ?? '').localeCompare(a.server_modified ?? ''));
  // the list helps choose one (newest first)
  say('<details><summary>Backups in Dropbox (newest first)</summary>\n');
  say('| Backup | Kind | Size |\n|---|---|---|');
  for (const e of all.slice(0, 40)) say(`| \`${e.name}\` | ${e.folder ? e.folder.slice(1) : 'nightly'} | ${(e.size / 1048576).toFixed(1)} MB |`);
  say('\n</details>\n');
  const pick = from === 'latest' ? all.find((e) => !e.folder) : all.find((e) => e.name === from);
  if (!pick) throw new Error(from === 'latest' ? 'No nightly backups in Dropbox yet' : `No backup called "${from}" in Dropbox (see the list above)`);
  return { name: pick.name, bytes: await dbx.download(`${pick.folder}/${pick.name}`) };
}

/** Without Dropbox, backups are kept as GitHub artifacts (14 days): fetch one from there. */
async function fromArtifacts() {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) throw new Error(`"${from}" isn't a file here, and Dropbox isn't set up to fetch backups from`);
  const gh = (path, init) => fetch(`https://api.github.com/repos/${repo}/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
  const res = await gh('actions/artifacts?per_page=100');
  if (!res.ok) throw new Error(`Couldn't list the backups kept on GitHub: ${res.status}`);
  const all = (await res.json()).artifacts.filter((a) => !a.expired && isBackupName(a.name)).sort((a, b) => b.created_at.localeCompare(a.created_at));
  say('<details><summary>Backups kept on GitHub (newest first)</summary>\n');
  say('| Backup | Kind | Size |\n|---|---|---|');
  for (const a of all.slice(0, 40)) say(`| \`${a.name}\` | ${/\d{6}-[0-9a-f]{7}/.test(a.name) ? 'pre-deploy / pre-restore' : 'nightly'} | ${(a.size_in_bytes / 1048576).toFixed(1)} MB |`);
  say('\n</details>\n');
  const pick = from === 'latest' ? all.find((a) => /^family-tree-\d{4}-\d{2}-\d{2}\./.test(a.name)) : all.find((a) => a.name === from);
  if (!pick) throw new Error(from === 'latest' ? 'No nightly backups kept on GitHub' : `No backup called "${from}" on GitHub (see the list above)`);
  const zip = await gh(`actions/artifacts/${pick.id}/zip`, { redirect: 'follow' });
  if (!zip.ok) throw new Error(`Couldn't download the backup from GitHub: ${zip.status}`);
  const dir = mkdtempSync(join(tmpdir(), 'restore-'));
  try {
    writeFileSync(join(dir, 'a.zip'), Buffer.from(await zip.arrayBuffer()));
    execFileSync('unzip', ['-q', join(dir, 'a.zip'), '-d', join(dir, 'x')]);
    return { name: pick.name, bytes: readFileSync(join(dir, 'x', pick.name)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Decrypt an .age backup or file with the BACKUP_AGE_IDENTITY secret. */
function decrypt(bytes) {
  const key = env('BACKUP_AGE_IDENTITY', { required: false });
  if (!key) throw new Error('This backup is encrypted: add your private key as the BACKUP_AGE_IDENTITY secret (it starts with AGE-SECRET-KEY-)');
  const dir = mkdtempSync(join(tmpdir(), 'restore-'));
  try {
    writeFileSync(join(dir, 'key'), key.trim() + '\n', { mode: 0o600 });
    return execFileSync('age', ['--decrypt', '-i', join(dir, 'key')], { input: bytes, maxBuffer: 2 ** 31 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function open({ name, bytes }) {
  let raw = bytes;
  if (name.endsWith('.age')) raw = decrypt(raw);
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
  const backup = JSON.parse(raw.toString('utf8'));
  if (backup.format !== 'family-tree-backup' || !Array.isArray(backup.trees)) throw new Error('That file is not a family tree backup');
  return backup;
}

const file = await fetchBackup();
const backup = open(file);
const when = new Date(backup.createdAt);

// ---- 2. compare with what's there now (and restore, if asked)
// Whose account is whose now. Usually the same ids; after a rebuilt project (accounts created again by
// seed-users, so new ids) people are matched by their name, when exactly one account has it.
const accounts = await db.userIds();
const norm = (n) => (n ?? '').trim().toLowerCase();
const nowByName = new Map();
for (const p of await db.rows('profiles')) if (accounts.has(p.id)) nowByName.set(norm(p.name), nowByName.has(norm(p.name)) ? null : p.id);
const userMap = new Map();
let matchedByName = 0;
for (const p of backup.profiles ?? []) {
  if (accounts.has(p.id)) userMap.set(p.id, p.id);
  else if (nowByName.get(norm(p.name)) && ![...userMap.values()].includes(nowByName.get(norm(p.name)))) {
    userMap.set(p.id, nowByName.get(norm(p.name)));
    matchedByName++;
  }
}
const has = (id) => userMap.has(id);
const user = (id) => userMap.get(id);
const ids = (rows) => new Set(rows.map((r) => r.id));
const table = [];
const warnings = [];

for (const [i, t] of backup.trees.entries()) {
  const label = `Tree ${i + 1}`;
  const q = `tree_id=eq.${t.id}`;
  const x = t.export.tree;
  const want = {
    people: Object.entries(x.people).map(([id, data]) => ({ tree_id: t.id, id, data })),
    relationships: x.relationships.map((data) => ({ tree_id: t.id, id: data.id, data })),
    section_templates: (x.templates ?? []).map((data) => ({ tree_id: t.id, id: data.id, data })),
    bin_items: (x.bin ?? []).map((data) => ({ tree_id: t.id, id: data.id, data })),
    chat_messages: (t.chat ?? [])
      .filter((m) => has(m.authorId))
      .map(({ id, authorId, createdAt, author: _a, ...data }) => ({ tree_id: t.id, id, author_id: user(authorId), created_at: createdAt, data })),
    change_log: (t.changeLog ?? [])
      .filter((r) => has(r.authorId))
      .map(({ id, authorId, cardIds, createdAt, updatedAt, ...data }) => ({ tree_id: t.id, id, author_id: user(authorId), card_ids: cardIds ?? [], created_at: createdAt, updated_at: updatedAt, data })),
  };
  const skippedChat = (t.chat ?? []).length - want.chat_messages.length;
  const members = (t.members ?? []).filter((m) => has(m.userId)).map((m) => ({ tree_id: t.id, user_id: user(m.userId), role: m.role }));
  const reads = (t.chatReads ?? [])
    .filter((r) => has(r.userId))
    .map((r) => ({ tree_id: t.id, user_id: user(r.userId), last_read_at: r.lastReadAt, ...(r.chatReadAt ? { chat_read_at: r.chatReadAt } : {}), seen: r.seen ?? [] }));
  if (members.length < (t.members ?? []).length) warnings.push(`${label}: ${(t.members ?? []).length - members.length} member(s) no longer have a sign-in account, so can't be added back`);
  if (skippedChat) warnings.push(`${label}: ${skippedChat} chat message(s) by people who no longer have an account were skipped`);
  if (!members.some((m) => m.role === 'owner')) warnings.push(`${label}: none of its owners in the backup still has an account — its current members are kept`);

  // what's there now
  const exists = (await db.rows('trees', `id=eq.${t.id}`)).length > 0;
  const now = {};
  for (const tb of Object.keys(want)) now[tb] = exists ? await db.rows(tb, q).catch(() => []) : [];
  const nowMembers = exists ? await db.rows('tree_members', q) : [];
  const stored = new Set(exists ? (await db.listFiles(t.id)).map((f) => f.name) : []);
  // files: inside older backups; newer ones list them (fileRefs) and they're fetched from Dropbox's files/ folder
  const filesToPut = [...new Set([...Object.keys(t.export.files ?? {}), ...Object.keys(t.fileRefs ?? {})])].filter((f) => !stored.has(f));

  const row = { label, exists };
  for (const tb of Object.keys(want)) {
    const keep = ids(want[tb]);
    const before = new Map(now[tb].map((r) => [r.id, r]));
    const same = (a, b) => JSON.stringify(a.data) === JSON.stringify(b.data) && (tb !== 'chat_messages' || a.author_id === b.author_id);
    row[tb] = {
      backup: want[tb].length,
      now: now[tb].length,
      removed: now[tb].filter((r) => !keep.has(r.id)).length,
      added: want[tb].filter((r) => !before.has(r.id)).length,
      changed: want[tb].filter((r) => before.has(r.id) && !same(before.get(r.id), r)).length,
    };
  }
  row.members = { backup: members.length, now: nowMembers.length };
  row.files = filesToPut.length;
  table.push(row);
  if (!restoring) continue;

  // the tree itself (back, if it was deleted), then its members (before anything that needs them)
  await db.upsertMany('trees', [{ id: t.id, name: t.name, created_at: t.createdAt }]);
  if (members.some((m) => m.role === 'owner')) {
    await db.upsertMany('tree_members', members, 'tree_id,user_id');
    const keep = new Set(members.map((m) => m.user_id));
    // others first, owners last (the database won't let a tree lose its last owner)
    const gone = nowMembers.filter((m) => !keep.has(m.user_id)).sort((a, b) => (a.role === 'owner') - (b.role === 'owner'));
    for (const m of gone) await db.deleteRows('tree_members', `tree_id=eq.${t.id}&user_id=eq.${m.user_id}`).catch((e) => warnings.push(`${label}: kept a member who isn't in the backup (${e.message.slice(0, 80)})`));
  }
  // files the backup's cards use (already-stored ones are the same file: ids never change)
  for (const f of filesToPut) {
    const d = t.export.files?.[f];
    if (d) {
      const comma = d.indexOf(',');
      await db.uploadFile(`${t.id}/${f}`, Buffer.from(d.slice(comma + 1), 'base64'), d.slice(5, d.indexOf(';')));
      continue;
    }
    const ref = t.fileRefs[f];
    try {
      filesDbx ??= await dropbox();
      if (!filesDbx) throw new Error('Dropbox is not set up (DROPBOX_* secrets)');
      await db.uploadFile(`${t.id}/${f}`, await fetchFile(filesDbx, ref, decrypt), ref.type || 'application/octet-stream');
    } catch (e) {
      missingFiles++;
      console.warn(`could not put a file back from Dropbox (${String(e.message).slice(0, 160)})`);
    }
  }
  // every row as it was, then remove the ones the backup doesn't have
  for (const [tb, rows] of Object.entries(want)) {
    await db.upsertMany(tb, rows, 'tree_id,id');
    const keep = ids(rows);
    const extra = now[tb].filter((r) => !keep.has(r.id)).map((r) => r.id);
    for (let k = 0; k < extra.length; k += 50) {
      const list = extra.slice(k, k + 50).map((id) => `"${String(id).replace(/"/g, '')}"`).join(',');
      await db.deleteRows(tb, `${q}&id=in.(${encodeURIComponent(list)})`);
    }
  }
  await db.deleteRows('chat_reads', q).catch(() => {});
  if (reads.length) await db.upsertMany('chat_reads', reads, 'tree_id,user_id');
}

// people's names, colours and preferences (only those who still have an account)
const profiles = (backup.profiles ?? []).filter((p) => has(p.id)).map(({ id, name, initials, color, settings }) => ({ id: user(id), name, initials, color, settings: settings ?? {} }));
if (restoring && profiles.length) await db.upsertMany('profiles', profiles, 'id');

// ---- 3. tell open apps to reload (otherwise they'd keep showing, and could save, what was there before)
if (restoring) {
  for (const t of backup.trees) {
    try {
      await db.broadcast(`tree:${t.id}`, { kind: 'restored', from: { id: 'restore' }, backupFrom: backup.createdAt });
    } catch (e) {
      warnings.push(`Couldn't tell open apps to reload (${e.message.slice(0, 80)}): ask everyone to reload the page`);
    }
  }
  await db.upsert('heartbeat', { source: 'restore', last_run: new Date().toISOString(), details: { file: file.name, trees: backup.trees.length } });
}

// ---- 4. report (counts only)
if (missingFiles) {
  warnings.push(`${missingFiles} file(s) couldn't be fetched from Dropbox's files folder — their cards are back, but those photos/documents are missing`);
  process.exitCode = 1;
}
const others = (await db.rows('trees')).filter((t) => !backup.trees.some((b) => b.id === t.id)).length;
const fmt = (c) => {
  const what = [c.added && `${c.added} back`, c.changed && `${c.changed} changed back`, c.removed && `${c.removed} removed`].filter(Boolean);
  return what.length ? `${c.now} → **${c.backup}** (${what.join(', ')})` : `${c.backup} (no change)`;
};
summary(
  [
    restoring ? `### ✅ Restored from \`${file.name}\`` : `### 🔍 Preview of restoring \`${file.name}\` — nothing was changed`,
    '',
    `Backup made ${when.toUTCString()}. ${restoring ? 'The app is now as it was then; anyone with it open was asked to reload.' : 'To restore it, run this again with "Restore" and type RESTORE.'}`,
    '',
    '| | Cards | Lines | Templates | Recycle bin | Chat & comments | Members | Files to put back |',
    '|---|---|---|---|---|---|---|---|',
    ...table.map(
      (r) =>
        `| ${r.label}${r.exists ? '' : ' (deleted now — comes back)'} | ${fmt(r.people)} | ${fmt(r.relationships)} | ${fmt(r.section_templates)} | ${fmt(r.bin_items)} | ${fmt(r.chat_messages)} | ${r.members.now} → ${r.members.backup} | ${r.files} |`,
    ),
    '',
    matchedByName ? `${matchedByName === 1 ? '1 person has' : `${matchedByName} people have`} a different sign-in account now (e.g. a rebuilt project): matched by name.` : null,
    `"now → **after**": how many there are now and after restoring; "back": missing now, put back; "changed back": different now, put back as they were; "removed": not in the backup. Profiles (names, colours, preferences) put back: ${profiles.length}.`,
    others ? `${others} tree(s) not in this backup are left as they are.` : null,
    ...warnings.map((w) => `- ⚠️ ${w}`),
    '',
    ...lines,
  ]
    .filter((l) => l !== null)
    .join('\n'),
);
