#!/usr/bin/env node
/**
 * Nightly backup (run by .github/workflows/backup.yml).
 *
 * 1. Reads every tree from Supabase (people, relationships, templates, members, profiles) and downloads
 *    every file from the private bucket.
 * 2. Builds one JSON file. Each tree inside it is in the app's own Export format, so it can be restored
 *    with the app's Import (see scripts/ops/backup-extract.mjs).
 * 3. gzips it (family-tree-YYYY-MM-DD.json.gz). Optional: if BACKUP_AGE_RECIPIENT (an age public key) is
 *    set, it is also encrypted with `age` (.json.gz.age), so a leaked backup is unreadable without the key.
 * 4. Uploads to Dropbox (app folder) if DROPBOX_* secrets are set, then prunes old backups
 *    (14 daily + 12 monthly). Without Dropbox it saves to ./backup-out for the workflow to keep as an
 *    GitHub artifact.
 *    BACKUP_KIND=pre-deploy (run by deploy.yml before the site is updated) saves to the `pre-deploy`
 *    sub-folder instead, named with the time and commit, and keeps the newest 30 there.
 * 5. Writes a heartbeat row (a real database write each night keeps the free Supabase project awake).
 *
 * Logs only counts and sizes — never family data.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { BACKUP_PREFIX, BACKUP_SUFFIX, backupsToPrune, isBackupName, dropbox, output, summary, supabase } from './lib.mjs';

const started = new Date();
const preDeploy = process.env.BACKUP_KIND === 'pre-deploy';
const PRE_DEPLOY_FOLDER = '/pre-deploy';
const PRE_DEPLOY_KEEP = 30;
const db = supabase();
const recipient = (process.env.BACKUP_AGE_RECIPIENT || '').trim(); // optional
if (recipient && !/^age1[0-9a-z]{20,}$/.test(recipient)) throw new Error('BACKUP_AGE_RECIPIENT should be an age public key (starts with age1…)');

// ---- 1. read everything
const trees = await db.rows('trees');
const profiles = await db.rows('profiles');
const out = { format: 'family-tree-backup', version: 1, createdAt: started.toISOString(), profiles, trees: [] };
const totals = { trees: trees.length, people: 0, relationships: 0, templates: 0, files: 0, fileBytes: 0, missingFiles: 0 };

for (const t of trees) {
  const q = `tree_id=eq.${t.id}`;
  const [people, rels, tpls, members] = await Promise.all([
    db.rows('people', q),
    db.rows('relationships', q),
    db.rows('section_templates', q),
    db.rows('tree_members', q),
  ]);
  const files = {};
  for (const f of await db.listFiles(t.id)) {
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
  totals.people += people.length;
  totals.relationships += rels.length;
  totals.templates += tpls.length;
  out.trees.push({
    id: t.id,
    name: t.name,
    createdAt: t.created_at,
    members: members.map((m) => ({ userId: m.user_id, role: m.role })),
    // Same shape as the app's Export file (src/storage.ts exportTree) → restorable with Import.
    export: {
      format: 'family-tree-export',
      exportedAt: started.toISOString(),
      tree: {
        version: 1,
        people: Object.fromEntries(people.map((p) => [p.id, p.data])),
        relationships: rels.map((r) => r.data),
        templates: tpls.map((x) => x.data),
      },
      files,
    },
  });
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
const dbx = await dropbox();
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

// ---- 5. heartbeat
const details = { file: name, bytes: body.length, encrypted: !!recipient, destination, ...totals, seconds: Math.round((Date.now() - started) / 1000) };
await db.upsert('heartbeat', { source: preDeploy ? 'pre-deploy-backup' : 'nightly-backup', last_run: new Date().toISOString(), details });

const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
summary(
  [
    `### ✅ ${preDeploy ? 'Pre-deploy backup' : 'Backup'} ${name}`,
    '',
    `| | |`,
    `|---|---|`,
    `| Saved to | ${destination === 'dropbox' ? `Dropbox (app folder${preDeploy ? ', pre-deploy' : ''})` : 'GitHub artifact (set up Dropbox to keep backups longer)'} |`,
    `| Trees | ${totals.trees} |`,
    `| People | ${totals.people} |`,
    `| Relationships | ${totals.relationships} |`,
    `| Templates | ${totals.templates} |`,
    `| Files | ${totals.files} (${mb(totals.fileBytes)})${totals.missingFiles ? ` — ⚠️ ${totals.missingFiles} could not be downloaded` : ''} |`,
    `| Backup size | ${mb(body.length)}${recipient ? ' (encrypted)' : ''} |`,
    pruned.length ? `| Old backups removed | ${pruned.length} |` : '',
  ]
    .filter(Boolean)
    .join('\n'),
);
if (totals.missingFiles) process.exitCode = 1; // backup saved, but flag it so you get an email
