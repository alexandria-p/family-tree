#!/usr/bin/env node
/**
 * Turn a backup into files the app can Import (Advanced → Import), one per tree.
 *
 *   node scripts/ops/backup-extract.mjs family-tree-2026-12-06.json.gz   # writes restore/<tree name>.json
 *                                                                        # (and <tree name>-chat.json)
 *   node scripts/ops/backup-extract.mjs family-tree-2026-12-06.json.gz ~/Downloads/files
 *       Newer backups keep photos and documents in Dropbox's "files" folder instead of inside the backup:
 *       download that folder (Dropbox → Apps → <app> → files → Download) and give its path, so the Import
 *       files include them. (Encrypted .age files there need decrypting first, like the backup.)
 *
 * (Encrypted .json.gz.age backups — only if BACKUP_AGE_RECIPIENT was set — need
 *  `age --decrypt -i my-backup-key.txt <file>.age > backup.json.gz` first.)
 * Runs on your own computer; the output contains everything, so delete it when you're done.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const file = process.argv[2];
const filesDir = process.argv[3]; // optional: the downloaded Dropbox "files" folder
if (!file) {
  console.error('Usage: node scripts/ops/backup-extract.mjs <backup .json.gz or .json>');
  process.exit(1);
}
let raw = readFileSync(file);
if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
const backup = JSON.parse(raw.toString('utf8'));
if (backup.format !== 'family-tree-backup') throw new Error('Not a family tree backup file');

mkdirSync('restore', { recursive: true });
for (const t of backup.trees) {
  const safe = (t.name || 'tree').replace(/[^\w\- ]+/g, '').trim() || 'tree';
  const path = `restore/${safe}-${t.id.slice(0, 8)}.json`;
  // files listed in the backup (kept in Dropbox's files folder): put them in, from the downloaded folder
  let missing = 0;
  for (const [name, ref] of Object.entries(t.fileRefs ?? {})) {
    const local = filesDir && join(filesDir, ref.path.replace(/^\/files\//, ''));
    if (!local || !existsSync(local) || ref.path.endsWith('.age')) {
      missing++;
      continue;
    }
    t.export.files[name] = `data:${ref.type || 'application/octet-stream'};base64,${readFileSync(local).toString('base64')}`;
  }
  if (missing) console.warn(`${missing} file(s) not added: ${filesDir ? 'not found (or still encrypted) in ' + filesDir : 'give the downloaded Dropbox "files" folder as a second argument'}`);
  writeFileSync(path, JSON.stringify(t.export));
  console.log(`${path}: ${Object.keys(t.export.tree.people).length} people, ${Object.keys(t.export.files).length} files`);
  // the chat and card comments: kept for reference (Import doesn't bring them back), with authors' names
  if (t.chat?.length) {
    const names = Object.fromEntries((backup.profiles ?? []).map((p) => [p.id, p.name]));
    const chatPath = `restore/${safe}-${t.id.slice(0, 8)}-chat.json`;
    writeFileSync(chatPath, JSON.stringify(t.chat.map((m) => ({ ...m, author: names[m.authorId] ?? m.authorId })), null, 2));
    console.log(`${chatPath}: ${t.chat.length} chat messages and comments`);
  }
}
console.log(`Backup from ${backup.createdAt}. Import a file in the app with Advanced → Import.`);
