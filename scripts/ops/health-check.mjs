#!/usr/bin/env node
/**
 * Daily health check (run by .github/workflows/health-check.yml). Fails the job — so GitHub emails you — if:
 *  - the site isn't up, or its HTTPS certificate expires within 14 days;
 *  - Supabase can't be reached;
 *  - a tree's people/relationship/file counts dropped sharply since the last check (accidental mass deletion);
 *  - the nightly backup hasn't succeeded in the last 26 hours (its heartbeat is stale), or
 *    the newest Dropbox backup is missing/old/suspiciously small;
 *  - anything answers a signed-out visitor: sign-ups or anonymous sign-ins on, a table, function, file or
 *    GraphQL listing reachable with only the public key;
 *  - the database or the file storage is 80% full or more (of the plan's limits: Free plan 500 MB database,
 *    1 GB files; set the DB_QUOTA_MB / STORAGE_QUOTA_MB variables for another plan).
 * Then writes its own heartbeat (a second daily database write keeps the free Supabase project awake).
 * Logs only counts — never family data.
 */
import tls from 'node:tls';
import { dropbox, isBackupName, env, summary, supabase } from './lib.mjs';
import { MANIFEST } from './files-sync.mjs';

const problems = [];
const lines = [];
const ok = (msg) => lines.push(`- ✅ ${msg}`);
const bad = (msg) => {
  problems.push(msg);
  lines.push(`- ❌ ${msg}`);
};
const warn = (msg) => lines.push(`- ⚠️ ${msg}`);
const HOURS = 3600 * 1000;

// ---- 1. site up + certificate
const site = env('SITE_URL', { required: false });
if (site) {
  try {
    const res = await fetch(site, { redirect: 'follow' });
    const html = await res.text();
    if (res.ok && html.includes('id="root"')) ok(`Site is up (${res.status})`);
    else bad(`Site returned ${res.status}${res.ok ? ' but not the app page' : ''}`);
    const { hostname } = new URL(site);
    const days = await new Promise((resolve, reject) => {
      const s = tls.connect(443, hostname, { servername: hostname }, () => {
        const exp = new Date(s.getPeerCertificate().valid_to);
        s.end();
        resolve((exp - Date.now()) / (24 * HOURS));
      });
      s.on('error', reject);
    });
    if (days > 14) ok(`HTTPS certificate valid for ${Math.floor(days)} more days`);
    else bad(`HTTPS certificate expires in ${Math.floor(days)} days`);
    // Passwords only travel encrypted: the plain http:// address must send people to https://.
    if (!site.startsWith('https://')) bad('SITE_URL should be the https:// address');
    const plain = await fetch(site.replace(/^https:/, 'http:'), { redirect: 'manual' });
    const to = plain.headers.get('location') ?? '';
    if (plain.status >= 300 && plain.status < 400 && to.startsWith('https://')) ok('http:// redirects to https:// (passwords travel encrypted)');
    else bad(`The http:// address doesn't redirect to https:// (${plain.status}) — tick "Enforce HTTPS" in Settings → Pages`);
  } catch (e) {
    bad(`Site check failed: ${e.message}`);
  }
} else warn('SITE_URL not set — skipped the site check (add it under Settings → Secrets and variables → Actions → Variables)');

// ---- 2. data exists and hasn't dropped
let db;
let counts = {};
let previous = {};
const storedFiles = []; // "<tree>/<file>" and when it was uploaded, to check Dropbox has a copy
try {
  db = supabase();
  const beats = Object.fromEntries((await db.rows('heartbeat')).map((h) => [h.source, h]));
  previous = beats['health-check']?.details?.counts ?? {};
  const trees = await db.rows('trees');
  for (const t of trees) {
    const q = `tree_id=eq.${t.id}`;
    counts[t.id] = {
      people: await db.count('people', q),
      relationships: await db.count('relationships', q),
      files: 0,
    };
    for (const f of await db.listFiles(t.id)) {
      counts[t.id].files++;
      storedFiles.push({ key: `${t.id}/${f.name}`, at: new Date(f.created_at ?? f.updated_at ?? 0) });
    }
  }
  ok(`Supabase reachable; ${trees.length} tree(s)`);
  if (!trees.length) warn('No trees yet — nothing to compare (fine while you are setting up)');
  trees.forEach((t, i) => {
    const now = counts[t.id];
    const was = previous[t.id];
    const label = `Tree ${i + 1}`;
    const desc = `${now.people} people, ${now.relationships} relationships, ${now.files} files`;
    if (!was) return ok(`${label}: ${desc} (first check)`);
    const dropped = ['people', 'relationships', 'files'].filter((k) => was[k] >= 5 ? now[k] < was[k] * 0.8 : was[k] > 0 && now[k] === 0);
    if (dropped.length) bad(`${label}: ${dropped.map((k) => `${k} fell from ${was[k]} to ${now[k]}`).join(', ')} since the last check`);
    else ok(`${label}: ${desc}`);
  });
  for (const id of Object.keys(previous)) if (!counts[id]) bad('A tree that existed at the last check is gone');

  // ---- 3. backups
  const nb = beats['nightly-backup'];
  if (!nb) bad('No backup has run yet — run the "Nightly backup" workflow once (Actions tab → Run workflow)');
  else {
    const age = (Date.now() - new Date(nb.last_run)) / HOURS;
    if (age <= 26) ok(`Last backup ${age.toFixed(1)} h ago → ${nb.details?.destination ?? '?'} (${nb.details?.file ?? ''})`);
    else bad(`Last successful backup was ${Math.floor(age)} hours ago (the backup workflow may be failing or disabled)`);
  }
} catch (e) {
  bad(`Supabase check failed: ${e.message}`);
}

try {
  const dbx = await dropbox();
  if (dbx) {
    const files = (await dbx.list()).filter((f) => isBackupName(f.name));
    files.sort((a, b) => b.server_modified.localeCompare(a.server_modified));
    const latest = files[0];
    // photos and documents are kept once each in the files/ folder (files-sync.mjs), listed in manifest.json
    const raw = await dbx.download(MANIFEST, { missingOk: true });
    const manifest = raw ? JSON.parse(raw.toString('utf8')) : null;
    const filesSince = manifest?.createdAt ? new Date(manifest.createdAt) : null;
    if (!latest) bad('No backups found in Dropbox');
    else {
      const age = (Date.now() - new Date(latest.server_modified)) / HOURS;
      const prev = files[1];
      if (age > 26) bad(`Newest Dropbox backup is ${Math.floor(age)} hours old`);
      else if (latest.size < 200) bad(`Newest Dropbox backup is only ${latest.size} bytes`);
      // (backups made before files moved to the files folder held every file too, so were much bigger)
      else if (prev && latest.size < prev.size * 0.5 && !(filesSince && new Date(prev.server_modified) < filesSince)) bad(`Newest Dropbox backup is less than half the size of the one before (${latest.size} vs ${prev.size} bytes)`);
      else ok(`Dropbox: ${files.length} backups, newest ${age.toFixed(1)} h old (${(latest.size / 1048576).toFixed(1)} MB)`);
    }
    if (manifest) {
      // every file uploaded over a day ago should have its copy by now (the backup runs nightly)
      const due = storedFiles.filter((f) => Date.now() - f.at > 26 * HOURS);
      const missing = due.filter((f) => !manifest.files?.[f.key] || manifest.files[f.key].removedAt);
      if (missing.length) bad(`${missing.length} of ${due.length} photos/documents uploaded over a day ago have no copy in Dropbox's files folder yet`);
      else ok(`Dropbox files folder: all ${storedFiles.length} photos/documents have a copy${storedFiles.length > due.length ? ` (${storedFiles.length - due.length} uploaded today are copied tonight)` : ''}`);
    } else if (storedFiles.length && latest) warn("Dropbox has no files folder yet: it's made by the next nightly backup");
  } else warn('Dropbox not set up — backups are kept as GitHub artifacts for 14 days only');
} catch (e) {
  bad(`Dropbox check failed: ${e.message}`);
}

// ---- 4. locked to signed-out visitors: try what anyone on the internet could try, with only the public
// (publishable) key that every visitor's browser has. Each must be refused or come back empty.
const pubKey = env('SUPABASE_PUBLISHABLE_KEY', { required: false });
const url = env('SUPABASE_URL', { required: false })?.replace(/\/+$/, '');
if (pubKey && url) {
  const asVisitor = async (path, init = {}) => {
    const res = await fetch(url + path, { ...init, headers: { apikey: pubKey, 'Content-Type': 'application/json', ...init.headers } });
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* not JSON */
    }
    return { ok: res.ok, status: res.status, body };
  };
  const leaked = (r) => r.ok && (Array.isArray(r.body) ? r.body.length > 0 : r.body != null);
  const open = [];
  try {
    const s = await asVisitor('/auth/v1/settings');
    if (!s.ok) open.push(`could not read the sign-in settings (${s.status})`);
    else {
      if (s.body.disable_signup !== true) open.push('anyone can make an account — turn off "Allow new users to sign up" (Authentication → Sign In / Providers)');
      if (s.body.external?.anonymous_users === true) open.push('anonymous sign-ins are on — turn off "Allow anonymous sign-ins" (Authentication → Sign In / Providers)');
    }
    for (const t of ['trees', 'tree_members', 'people', 'relationships', 'section_templates', 'profiles', 'heartbeat', 'orphan_files', 'bin_items', 'chat_messages', 'chat_reads', 'change_log']) {
      const r = await asVisitor(`/rest/v1/${t}?select=*&limit=1`);
      if (leaked(r)) open.push(`the ${t} table can be read without signing in`);
      else if (r.ok) warn(`Signed-out visitors may query the ${t} table (it returned nothing, but should refuse)`);
    }
    for (const f of ['storage_used', 'tree_role', 'is_tree_member', 'tree_id_from_path']) {
      const r = await asVisitor(`/rest/v1/rpc/${f}`, { method: 'POST', body: '{}' });
      if (r.ok) open.push(`the ${f} function can be called without signing in`);
    }
    const list = await asVisitor(`/storage/v1/object/list/tree-files`, { method: 'POST', body: JSON.stringify({ prefix: '', limit: 1 }) });
    if (leaked(list)) open.push('the file list can be read without signing in');
    const someFile = db && Object.keys(counts).length ? (await db.listFiles(Object.keys(counts)[0]))[0] : null;
    if (someFile) {
      const path = `${Object.keys(counts)[0]}/${someFile.name}`;
      for (const kind of ['public', 'authenticated']) {
        const r = await fetch(`${url}/storage/v1/object/${kind}/tree-files/${path}`, { headers: { apikey: pubKey } });
        if (r.ok) open.push(`files can be downloaded without signing in (${kind} link)`);
      }
    }
    const gql = await asVisitor('/graphql/v1', { method: 'POST', body: JSON.stringify({ query: '{ __schema { queryType { fields { name } } } }' }) });
    const fields = gql.ok ? (gql.body?.data?.__schema?.queryType?.fields ?? []).map((x) => x.name) : [];
    if (fields.some((n) => /Collection$/.test(n))) open.push(`tables are listed in GraphQL without signing in (${fields.filter((n) => /Collection$/.test(n)).join(', ')})`);
    if (open.length) open.forEach((o) => bad(`Not locked: ${o}`));
    else ok('Signed-out visitors are refused: sign-ups off, no tables, functions, files or GraphQL without signing in');
  } catch (e) {
    bad(`Lock check failed: ${e.message}`);
  }
} else warn('SUPABASE_PUBLISHABLE_KEY not set for the health check — skipped the signed-out lock check');

// ---- 4b. room left: the database and the file storage, against the plan's limits (email before they're full)
if (db) {
  const MB = 1048576;
  const mb = (b) => (b >= 1024 * MB ? `${(b / (1024 * MB)).toFixed(2)} GB` : `${(b / MB).toFixed(1)} MB`);
  const WARN_AT = 0.8;
  const limits = [
    ['Database', 'database_used', (Number(process.env.DB_QUOTA_MB) || 500) * MB, 'cards, connections, chat and history'],
    ['File storage', 'storage_used', (Number(process.env.STORAGE_QUOTA_MB) || 1024) * MB, 'photos and documents'],
  ];
  for (const [name, fn, quota, what] of limits) {
    try {
      const used = await db.rpc(fn);
      if (used == null) {
        warn(`${name}: size not available`);
        continue;
      }
      const pct = Math.round((used / quota) * 100);
      const desc = `${name}: ${mb(used)} of ${mb(quota)} used (${pct}%)`;
      if (used >= quota * WARN_AT)
        bad(`${desc} — ${used >= quota ? 'full' : 'nearly full'}. It holds the ${what}; free some up or move to a bigger Supabase plan (then set ${name === 'Database' ? 'DB_QUOTA_MB' : 'STORAGE_QUOTA_MB'}).`);
      else ok(desc);
    } catch (e) {
      if (/PGRST202|Could not find the function/.test(e.message)) warn(`${name}: not checked yet (database migration 0010 hasn't been applied)`);
      else bad(`${name}: couldn't check how full it is (${e.message.slice(0, 160)})`);
    }
  }
}

// ---- 5. heartbeat (keeps Supabase awake; stores counts for tomorrow's comparison)
if (db) {
  try {
    await db.upsert('heartbeat', { source: 'health-check', last_run: new Date().toISOString(), details: { ok: !problems.length, problems: problems.length, counts } });
  } catch (e) {
    bad(`Could not write the heartbeat: ${e.message}`);
  }
}

summary([`### ${problems.length ? '❌ Health check found problems' : '✅ All good'}`, '', ...lines].join('\n'));
if (problems.length) process.exit(1);
