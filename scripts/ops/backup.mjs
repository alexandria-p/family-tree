#!/usr/bin/env node
/**
 * Nightly backup (run by .github/workflows/backup.yml).
 *
 * 1. Reads every tree from Supabase (people, relationships, templates, recycle bin, members, profiles). Files
 *    (photos and documents) are copied once each to Dropbox's files/ folder, only when new or changed
 *    (files-sync.mjs); the backup lists them. Without Dropbox they go inside the backup.
 * 2. Builds one JSON file. Each tree inside it is in the app's own Export format, so it can be restored
 *    with the app's Import (see scripts/ops/backup-extract.mjs).
 * 3. gzips it (family-tree-YYYY-MM-DD.json.gz). Optional: if BACKUP_AGE_RECIPIENT (an age public key) is
 *    set, it is also encrypted with `age` (.json.gz.age), so a leaked backup is unreadable without the key.
 * 4. Uploads to Dropbox (app folder) if DROPBOX_* secrets are set, then prunes old backups
 *    (14 daily + 12 monthly). Without Dropbox it saves to ./backup-out for the workflow to keep as an
 *    GitHub artifact.
 *    BACKUP_KIND=pre-deploy (run by deploy.yml before the site is updated) saves to the `pre-deploy`
 *    sub-folder instead, named with the time and commit, and keeps the newest 30 there.
 * 5. Nightly only: deletes recycle bin items older than 30 days, then files nothing uses any more (removed or replaced documents, undone uploads).
 *    A file is only deleted once it has been unused for two nightly backups in a row (so it is in at least
 *    one backup) — the first night it is noted in the orphan_files table. It never deletes more than half
 *    of a tree's files in one night, and nothing from a tree with no people (that would look like an accident).
 * 6. Writes a heartbeat row (a real database write each night keeps the free Supabase project awake).
 *
 * Logs only counts and sizes — never family data.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { BACKUP_PREFIX, BACKUP_SUFFIX, backupsToPrune, isBackupName, dropbox, output, summary, supabase } from './lib.mjs';
import { FILES_FOLDER, syncFiles } from './files-sync.mjs';

const started = new Date();
// 'pre-deploy' (before each deploy) or 'pre-restore' (before a restore from a backup): a copy of how things are,
// in its own Dropbox folder, the last 30 kept, no clean-up. Otherwise the nightly backup.
const KIND = ['pre-deploy', 'pre-restore'].includes(process.env.BACKUP_KIND) ? process.env.BACKUP_KIND : null;
const preDeploy = !!KIND;
const PRE_DEPLOY_FOLDER = `/${KIND}`;
const PRE_DEPLOY_KEEP = 30;
const db = supabase();
const recipient = (process.env.BACKUP_AGE_RECIPIENT || '').trim(); // optional
if (recipient && !/^age1[0-9a-z]{20,}$/.test(recipient)) throw new Error('BACKUP_AGE_RECIPIENT should be an age public key (starts with age1…)');

// Dropbox (if set up): files are kept there once each (files-sync.mjs) instead of inside every backup
const dbx = await dropbox();

// ---- 1. read everything
const trees = await db.rows('trees');
const profiles = await db.rows('profiles');
const out = { format: 'family-tree-backup', version: 1, createdAt: started.toISOString(), profiles, trees: [] };
const totals = { trees: trees.length, people: 0, relationships: 0, templates: 0, chat: 0, files: 0, fileBytes: 0, missingFiles: 0 };
const fileSizes = new Map(); // "<tree>/<file>" → bytes, as storage lists them
const fileUse = []; // per tree: files in this backup, and every string the tree's data contains

/** Every string anywhere in a value (file ids are stored as strings in documents; scanning all of them means a
 *  file is never mistaken for unused just because a future version keeps its id somewhere new). */
function strings(v, into = new Set()) {
  if (typeof v === 'string') into.add(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, into));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, into));
  return into;
}

for (const t of trees) {
  const q = `tree_id=eq.${t.id}`;
  // Tables that arrive with a migration: the backup before that migration runs must still work,
  // so a missing table counts as empty.
  const orEmpty = (e) => {
    if (/PGRST205|Could not find the table/.test(String(e?.message))) return [];
    throw e;
  };
  const [people, rels, tpls, bin, members, chat, chatReads, changeLog] = await Promise.all([
    db.rows('people', q),
    db.rows('relationships', q),
    db.rows('section_templates', q),
    db.rows('bin_items', q).catch(orEmpty),
    db.rows('tree_members', q),
    db.rows('chat_messages', q).catch(orEmpty),
    db.rows('chat_reads', q).catch(orEmpty),
    db.rows('change_log', q).catch(orEmpty),
  ]);
  const files = {};
  const listed = await db.listFiles(t.id);
  for (const f of listed) fileSizes.set(`${t.id}/${f.name}`, f.metadata?.size ?? 0);
  // without Dropbox (backup kept as a GitHub artifact) the files go inside the backup, as before
  for (const f of dbx ? [] : listed) {
    try {
      const { bytes, type } = await db.download(`${t.id}/${f.name}`);
      files[f.name] = `data:${type};base64,${bytes.toString('base64')}`;
      totals.files++;
      totals.fileBytes += bytes.length;
    } catch (e) {
      totals.missingFiles++;
      console.warn(`could not download a file (${e.message.slice(0, 120)})`);
    }
  }
  fileUse.push({ tree: t.id, people: people.length, files: listed.map((f) => f.name), used: strings([people, rels, tpls, bin].map((rows) => rows.map((r) => r.data))) });
  totals.people += people.length;
  totals.relationships += rels.length;
  totals.templates += tpls.length;
  totals.chat += chat.length;
  out.trees.push({
    id: t.id,
    name: t.name,
    createdAt: t.created_at,
    members: members.map((m) => ({ userId: m.user_id, role: m.role })),
    // The chat and card comments (not part of the tree itself, so not in the Import file below)
    chat: chat.map((m) => ({ id: m.id, authorId: m.author_id, createdAt: m.created_at, ...m.data })),
    // what each person had read (for the unread counts)
    chatReads: chatReads.map((r) => ({ userId: r.user_id, lastReadAt: r.last_read_at, chatReadAt: r.chat_read_at ?? null, seen: r.seen ?? [] })),
    // the change history (who changed what, when; migration 0009)
    changeLog: changeLog.map((r) => ({ id: r.id, authorId: r.author_id, cardIds: r.card_ids ?? [], createdAt: r.created_at, updatedAt: r.updated_at, ...r.data })),
    // Same shape as the app's Export file (src/storage.ts exportTree) → restorable with Import.
    export: {
      format: 'family-tree-export',
      exportedAt: started.toISOString(),
      tree: {
        version: 1,
        people: Object.fromEntries(people.map((p) => [p.id, p.data])),
        relationships: rels.map((r) => r.data),
        templates: tpls.map((x) => x.data),
        bin: bin.map((x) => x.data),
      },
      files,
    },
  });
}

// ---- 1b. files: copied to Dropbox's files/ folder (new or changed ones only); the backup lists them
let fileSync = null;
if (dbx) {
  fileSync = await syncFiles({ db, dbx, trees, recipient, now: started });
  for (const t of out.trees) t.fileRefs = fileSync.refs[t.id] ?? {};
  out.filesFolder = FILES_FOLDER;
  totals.files = fileSync.stats.files;
  totals.fileBytes = fileSync.stats.bytes;
  totals.missingFiles = fileSync.stats.failed;
}

// ---- 2-3. compress (+ encrypt if a key is set)
const json = Buffer.from(JSON.stringify(out));
const gz = gzipSync(json, { level: 9 });
const body = recipient ? execFileSync('age', ['--encrypt', '--recipient', recipient], { input: gz, maxBuffer: 2 ** 31 }) : gz;
const stamp = preDeploy
  ? `${started.toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '')}-${(process.env.GITHUB_SHA || 'local').slice(0, 7)}`
  : started.toISOString().slice(0, 10);
const name = `${BACKUP_PREFIX}${stamp}${BACKUP_SUFFIX}${recipient ? '.age' : ''}`;

// ---- 4. upload
let destination;
let pruned = [];
if (dbx) {
  const folder = preDeploy ? PRE_DEPLOY_FOLDER : '';
  await dbx.upload(`${folder}/${name}`, body);
  destination = 'dropbox';
  const existing = (await dbx.list(folder)).map((e) => e.name);
  pruned = preDeploy
    ? existing.filter(isBackupName).sort().reverse().slice(PRE_DEPLOY_KEEP) // names sort by time
    : backupsToPrune(existing, started);
  for (const n of pruned) await dbx.delete(`${folder}/${n}`);
} else {
  mkdirSync('backup-out', { recursive: true });
  writeFileSync(`backup-out/${name}`, body);
  destination = 'artifact';
  console.warn('Dropbox is not set up yet (DROPBOX_* secrets) — keeping this backup as a GitHub artifact instead.');
}
output('destination', destination);
output('file', name);

// ---- 5a. recycle bin: items removed over BIN_DAYS ago are deleted for good (nightly only, after the backup)
const BIN_DAYS = 30; // as src/bin.ts
const cleanup = { noted: 0, deleted: 0, deletedBytes: 0, skipped: [] };
const binPurged = { n: 0 };
if (!preDeploy) {
  try {
    const cutoff = new Date(started - BIN_DAYS * 24 * 3600 * 1000).toISOString();
    for (const t of out.trees) {
      const old = (t.export.tree.bin ?? []).filter((b) => b.deletedAt && b.deletedAt < cutoff).map((b) => b.id);
      for (let i = 0; i < old.length; i += 50) {
        const list = old.slice(i, i + 50).map((id) => `"${id.replace(/"/g, '')}"`).join(',');
        await db.deleteRows('bin_items', `tree_id=eq.${t.id}&id=in.(${encodeURIComponent(list)})`);
      }
      binPurged.n += old.length;
      // their files are no longer kept for them (the clean-up below deletes them on a later night if nothing uses them)
      const fu = fileUse.find((u) => u.tree === t.id);
      if (fu && old.length) fu.used = strings([Object.values(t.export.tree.people), t.export.tree.relationships, t.export.tree.templates, t.export.tree.bin.filter((b) => !old.includes(b.id))]);
    }
  } catch (e) {
    cleanup.skipped.push(`Emptying old recycle bin items failed: ${e.message.slice(0, 200)}`);
    process.exitCode = 1;
  }
}

// ---- 5b. unused files (nightly only, and only now that this backup is safely saved)
const ORPHAN_MIN_AGE = 20 * 3600 * 1000; // seen unused on an earlier night (backups run ~24 h apart)
if (!preDeploy) {
  try {
    const known = new Map((await db.rows('orphan_files')).map((r) => [r.path, new Date(r.first_seen)]));
    const unusedNow = new Set();
    const toDelete = [];
    for (const [i, u] of fileUse.entries()) {
      const unused = u.files.filter((f) => !u.used.has(f));
      if (!unused.length) continue;
      if (!u.people) {
        cleanup.skipped.push(`Tree ${i + 1} has no people — left its ${unused.length} file(s) alone`);
        continue;
      }
      if (unused.length > 2 && unused.length > u.files.length / 2) {
        cleanup.skipped.push(`Tree ${i + 1}: ${unused.length} of ${u.files.length} files look unused — too many to be normal, so none were deleted. Check the tree looks right.`);
        process.exitCode = 1; // backup saved; this just makes sure you hear about it
        continue;
      }
      for (const f of unused) {
        const path = `${u.tree}/${f}`;
        unusedNow.add(path);
        const since = known.get(path);
        // with Dropbox, only once its copy is safely in the files folder (a failed copy is retried tomorrow)
        const copied = !fileSync || !!fileSync.refs[u.tree]?.[f];
        if (since && started - since >= ORPHAN_MIN_AGE && copied) toDelete.push(path);
        else if (!since) {
          await db.upsert('orphan_files', { path, first_seen: started.toISOString() });
          cleanup.noted++;
        }
      }
    }
    const sizes = fileSizes;
    if (toDelete.length) {
      await db.deleteFiles(toDelete);
      cleanup.deleted = toDelete.length;
      cleanup.deletedBytes = toDelete.reduce((n, p) => n + (sizes.get(p) ?? 0), 0);
    }
    // Forget files that are gone or in use again (e.g. an undo put the document back).
    const forget = [...known.keys()].filter((p) => !unusedNow.has(p) || toDelete.includes(p));
    for (let i = 0; i < forget.length; i += 50) {
      const list = forget.slice(i, i + 50).map((p) => `"${p.replace(/"/g, '')}"`).join(',');
      await db.deleteRows('orphan_files', `path=in.(${encodeURIComponent(list)})`);
    }
  } catch (e) {
    cleanup.skipped.push(`Clean-up of unused files failed: ${e.message.slice(0, 200)}`);
    process.exitCode = 1;
  }
}

// ---- 6. heartbeat
const details = { file: name, bytes: body.length, encrypted: !!recipient, destination, ...totals, filesAdded: fileSync?.stats.added ?? 0, filesReplaced: fileSync?.stats.replaced ?? 0, unusedDeleted: cleanup.deleted, unusedNoted: cleanup.noted, seconds: Math.round((Date.now() - started) / 1000) };
await db.upsert('heartbeat', { source: KIND ? `${KIND}-backup` : 'nightly-backup', last_run: new Date().toISOString(), details });

const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
summary(
  [
    `### ✅ ${KIND === 'pre-deploy' ? 'Pre-deploy backup' : KIND === 'pre-restore' ? 'Backup before restoring' : 'Backup'} ${name}`,
    '',
    `| | |`,
    `|---|---|`,
    `| Saved to | ${destination === 'dropbox' ? `Dropbox (app folder${KIND ? `, ${KIND}` : ''})` : 'GitHub artifact (set up Dropbox to keep backups longer)'} |`,
    `| Trees | ${totals.trees} |`,
    `| People | ${totals.people} |`,
    `| Relationships | ${totals.relationships} |`,
    `| Templates | ${totals.templates} |`,
    `| Chat messages & comments | ${totals.chat} |`,
    fileSync
      ? `| Files | ${totals.files} (${mb(totals.fileBytes)}) in Dropbox's files folder: ${fileSync.stats.added} new, ${fileSync.stats.replaced} changed, ${fileSync.stats.unchanged} already there${totals.missingFiles ? ` — ⚠️ ${totals.missingFiles} could not be copied` : ''} |`
      : `| Files | ${totals.files} (${mb(totals.fileBytes)}) inside the backup${totals.missingFiles ? ` — ⚠️ ${totals.missingFiles} could not be downloaded` : ''} |`,
    fileSync?.stats.removedNoted ? `| Files no longer used | ${fileSync.stats.removedNoted} (their Dropbox copies are kept over a year, for older backups) |` : '',
    fileSync?.stats.removedDeleted ? `| Old file copies deleted from Dropbox | ${fileSync.stats.removedDeleted} (no kept backup needs them) |` : '',
    `| Backup size | ${mb(body.length)}${recipient ? ' (encrypted)' : ''} |`,
    pruned.length ? `| Old backups removed | ${pruned.length} |` : '',
    cleanup.deleted ? `| Unused files deleted | ${cleanup.deleted} (${mb(cleanup.deletedBytes)}) — they are in earlier backups |` : '',
    binPurged.n ? `| Recycle bin items over ${BIN_DAYS} days old deleted | ${binPurged.n} (they are in this backup) |` : '',
    cleanup.noted ? `| Unused files noticed | ${cleanup.noted} (deleted tomorrow night if still unused) |` : '',
    ...cleanup.skipped.map((m) => `| ⚠️ | ${m} |`),
  ]
    .filter(Boolean)
    .join('\n'),
);
if (totals.missingFiles) process.exitCode = 1; // backup saved, but flag it so you get an email
