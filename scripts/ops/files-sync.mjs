/**
 * Uploaded files (photos and documents) are kept once each in Dropbox, in the app folder's `files/` folder
 * (files/<tree id>/<file id>.<ext>), instead of inside every backup. The backup lists them (`fileRefs`), and
 * restoring fetches them from there.
 *
 * Each night (and before each deploy or restore) every file in storage is compared with `files/manifest.json`:
 *  - new since last time → copied to Dropbox (so a file is in Dropbox the first night after it's uploaded);
 *  - storage reports the same size and tag as last time, and Dropbox still has the copy we made → left alone
 *    (not even downloaded);
 *  - otherwise it's downloaded and its fingerprint (SHA-256 of its bytes) compared: only a file whose contents
 *    really changed is uploaded again, replacing the old copy (never a second copy of the same file).
 * A file that's gone from storage is kept in Dropbox for KEEP_REMOVED_DAYS (longer than the oldest backup is
 * kept, so every backup can still be restored with its files), then deleted.
 * With BACKUP_AGE_RECIPIENT set, each file is encrypted (<name>.age), like the backups.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const FILES_FOLDER = '/files';
export const MANIFEST = `${FILES_FOLDER}/manifest.json`;
/** 12 monthly backups are kept (lib.mjs backupsToPrune), so a little over a year. */
export const KEEP_REMOVED_DAYS = 400;

const EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif',
  'image/avif': 'avif', 'image/bmp': 'bmp', 'image/tiff': 'tif', 'image/svg+xml': 'svg', 'application/pdf': 'pdf',
  'text/plain': 'txt', 'text/csv': 'csv', 'application/msword': 'doc', 'application/rtf': 'rtf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'application/vnd.ms-excel': 'xls',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'video/mp4': 'mp4', 'video/quicktime': 'mov',
};
/** The file's name in Dropbox: its id, plus an extension so Dropbox can show it. */
export const dropboxPath = (key, type, encrypted) => {
  const ext = EXT[(type || '').split(';')[0].trim().toLowerCase()];
  return `${FILES_FOLDER}/${key}${ext ? `.${ext}` : ''}${encrypted ? '.age' : ''}`;
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * Bring Dropbox's copies up to date with storage. `trees`: [{ id }]. Returns, per tree, the files it has
 * ({ name: { path, type, size, sha256 } }, for the backup) and counts for the summary.
 */
export async function syncFiles({ db, dbx, trees, recipient, now = new Date(), log = console }) {
  const raw = await dbx.download(MANIFEST, { missingOk: true });
  const manifest = raw ? JSON.parse(raw.toString('utf8')) : { version: 1, createdAt: now.toISOString(), files: {} };
  manifest.files ??= {};
  // what Dropbox has now, so a copy that was deleted or changed there by hand is put back
  const inDropbox = new Map((await dbx.list(FILES_FOLDER, { recursive: true })).map((e) => [e.path_lower, e]));
  const stats = { files: 0, bytes: 0, added: 0, replaced: 0, unchanged: 0, failed: 0, removedNoted: 0, removedDeleted: 0 };
  const refs = {};
  const seen = new Set();
  const encrypted = !!recipient;

  for (const t of trees) {
    refs[t.id] = {};
    for (const f of await db.listFiles(t.id)) {
      const key = `${t.id}/${f.name}`;
      seen.add(key);
      const size = f.metadata?.size;
      const etag = f.metadata?.eTag ?? null;
      const m = manifest.files[key];
      const copy = m && inDropbox.get(m.path.toLowerCase());
      const present = !!copy && (!m.dropboxHash || copy.content_hash === m.dropboxHash);
      try {
        if (m && present && m.encrypted === encrypted && size != null && m.size === size && m.etag === etag) {
          stats.unchanged++;
        } else {
          const { bytes, type } = await db.download(key);
          const fingerprint = sha256(bytes);
          if (m && present && m.encrypted === encrypted && m.sha256 === fingerprint) {
            Object.assign(m, { size: bytes.length, etag });
            stats.unchanged++;
          } else {
            const path = dropboxPath(key, type, encrypted);
            const body = encrypted ? execFileSync('age', ['--encrypt', '--recipient', recipient], { input: bytes, maxBuffer: 2 ** 31 }) : bytes;
            const res = await dbx.upload(path, body); // overwrites: one copy per file
            if (m && m.path !== path) await dbx.delete(m.path).catch(() => {}); // e.g. now encrypted: drop the old copy
            m ? stats.replaced++ : stats.added++;
            manifest.files[key] = { path, type, size: bytes.length, etag, sha256: fingerprint, encrypted, dropboxHash: res?.content_hash ?? null, savedAt: now.toISOString() };
          }
        }
        const e = manifest.files[key];
        delete e.removedAt; // back in storage (e.g. a restore)
        refs[t.id][f.name] = { path: e.path, type: e.type, size: e.size, sha256: e.sha256 };
        stats.files++;
        stats.bytes += e.size ?? 0;
      } catch (err) {
        stats.failed++;
        log.warn(`could not copy a file to Dropbox (${String(err.message).slice(0, 160)})`);
      }
    }
  }

  // gone from storage: keep the copy while a kept backup may need it, then delete it
  for (const [key, e] of Object.entries(manifest.files)) {
    if (seen.has(key)) continue;
    if (!e.removedAt) {
      e.removedAt = now.toISOString();
      stats.removedNoted++;
    } else if (now - new Date(e.removedAt) > KEEP_REMOVED_DAYS * 24 * 3600 * 1000) {
      await dbx.delete(e.path).catch(() => {});
      delete manifest.files[key];
      stats.removedDeleted++;
    }
  }

  manifest.updatedAt = now.toISOString();
  await dbx.upload(MANIFEST, Buffer.from(JSON.stringify(manifest, null, 1)));
  return { refs, stats, manifest };
}

/** A file listed in a backup (`fileRefs`), from Dropbox: decrypted if needed. */
export async function fetchFile(dbx, ref, decrypt) {
  const bytes = await dbx.download(ref.path);
  return ref.path.endsWith('.age') ? decrypt(bytes) : bytes;
}
