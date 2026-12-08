#!/usr/bin/env node
/**
 * Create the people in the SEED_USERS secret as Supabase users (run by .github/workflows/seed-users.yml).
 *
 *   node scripts/ops/seed-users.mjs                    create missing users, profiles, the tree and memberships
 *   node scripts/ops/seed-users.mjs --reset <username> set that person's password back to SEED_PASSWORD
 *   node scripts/ops/seed-users.mjs --show-tutorial <username>[,<username>…]
 *                                                     show them the tutorial again the next time they open the site
 *
 * SEED_USERS is JSON shaped like supabase/seed-users.example.json (kept in a GitHub secret so no family names are
 * in the repo; a local supabase/seed-users.json is used if the variable isn't set — it's gitignored).
 * Everyone signs in with the SEED_PASSWORD secret. If the list has "mustChangePassword": true, they must
 * choose their own password at first sign-in (user_metadata.must_change_password). Existing users are left alone (their password is never overwritten
 * except with --reset). Safe to run again. Logs names/usernames only — never passwords.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { env, summary } from './lib.mjs';

const MIN_PASSWORD = 12; // keep in step with src/supabase.ts
const localFile = new URL('../../supabase/seed-users.json', import.meta.url);
const raw = process.env.SEED_USERS?.trim() || (existsSync(localFile) ? readFileSync(localFile, 'utf8') : '');
if (!raw) throw new Error('Add the SEED_USERS GitHub secret (JSON shaped like supabase/seed-users.example.json)');
let cfg;
try {
  cfg = JSON.parse(raw);
} catch {
  throw new Error('SEED_USERS is not valid JSON — compare it with supabase/seed-users.example.json'); // no details: it holds names
}
if (!Array.isArray(cfg.users) || !cfg.users.length) throw new Error('SEED_USERS needs a "users" list');
const domain = process.env.LOGIN_EMAIL_DOMAIN || 'family-tree.invalid'; // keep in step with src/supabase.ts
const password = env('SEED_PASSWORD');
const mustChange = cfg.mustChangePassword === true;
if (password.length < MIN_PASSWORD) throw new Error(`SEED_PASSWORD must be at least ${MIN_PASSWORD} characters`);

const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_SECRET_KEY', { fallback: 'SUPABASE_SERVICE_ROLE_KEY' }), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const usernameFrom = (name) =>
  name.trim().toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '.').replace(/[^a-z0-9._-]/g, '');
const initialsOf = (name) => {
  const p = name.trim().split(/\s+/);
  return (p[0][0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
};
const people = cfg.users.map((u) => {
  const username = u.username || usernameFrom(u.name);
  return { ...u, username, email: (u.email || `${username}@${domain}`).toLowerCase() };
});

async function allUsers() {
  const out = [];
  for (let page = 1; ; page++) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    out.push(...data.users);
    if (data.users.length < 1000) return out;
  }
}
const check = ({ error }, what) => {
  if (error) throw new Error(`${what}: ${error.message}`);
};

const existing = new Map((await allUsers()).map((u) => [u.email?.toLowerCase(), u]));
const lines = [];

// --reset <username>
const resetIdx = process.argv.indexOf('--reset');
if (resetIdx > -1) {
  const who = (process.argv[resetIdx + 1] || '').trim();
  const p = people.find((x) => x.username === usernameFrom(who) || x.email === who.toLowerCase());
  const user = existing.get(p?.email ?? `${usernameFrom(who)}@${domain}`);
  if (!user) throw new Error(`No user "${who}". Usernames: ${people.map((x) => x.username).join(', ')}`);
  check(
    await sb.auth.admin.updateUserById(user.id, {
      password,
      user_metadata: { ...user.user_metadata, must_change_password: mustChange },
    }),
    'reset password',
  );
  summary(`### 🔑 Password reset for ${user.user_metadata?.name ?? who}\nThey can sign in with the SEED_PASSWORD password${mustChange ? ' and will be asked to choose a new one' : ''}.`);
  process.exit(0);
}

// --show-tutorial <username>[,<username>…]: their profile says "not seen yet" (profiles.settings.tutorialSeen)
const tutIdx = process.argv.indexOf('--show-tutorial');
if (tutIdx > -1) {
  const names = (process.argv[tutIdx + 1] || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!names.length) throw new Error('Give one or more usernames, separated by commas');
  const done = [];
  for (const who of names) {
    const p = people.find((x) => x.username === usernameFrom(who) || x.email === who.toLowerCase());
    const user = existing.get(p?.email ?? `${usernameFrom(who)}@${domain}`);
    if (!user) throw new Error(`No user "${who}". Usernames: ${people.map((x) => x.username).join(', ')}`);
    const { data, error } = await sb.from('profiles').select('settings').eq('id', user.id).maybeSingle();
    if (error) throw new Error(`read profile: ${error.message}`);
    if (!data) {
      done.push(`${user.user_metadata?.name ?? who} (no profile yet: they'll see it anyway)`);
      continue;
    }
    check(await sb.from('profiles').update({ settings: { ...(data.settings ?? {}), tutorialSeen: false } }).eq('id', user.id), 'update profile');
    done.push(user.user_metadata?.name ?? who);
  }
  summary(`### 🎓 Tutorial shown again
The next time they open the site: ${done.join(', ')}.`);
  process.exit(0);
}

// create users + profiles
const ids = {};
for (const p of people) {
  let user = existing.get(p.email);
  if (user) lines.push(`| ${p.name} | \`${p.username}\` | already existed (password unchanged) |`);
  else {
    const { data, error } = await sb.auth.admin.createUser({
      email: p.email,
      password,
      email_confirm: true, // no confirmation email (placeholder addresses can't receive mail)
      user_metadata: { name: p.name, username: p.username, must_change_password: mustChange },
    });
    if (error) throw new Error(`create ${p.username}: ${error.message}${/email/i.test(error.message) ? ' — try setting a real "email" for this person in SEED_USERS' : ''}`);
    user = data.user;
    lines.push(`| ${p.name} | \`${p.username}\` | created${mustChange ? ' — must choose a new password at first sign-in' : ''} |`);
  }
  ids[p.username] = user.id;
  check(
    await sb.from('profiles').upsert({ id: user.id, name: p.name, initials: initialsOf(p.name), color: p.color || '#1c7ed6' }, { onConflict: 'id', ignoreDuplicates: true }),
    `profile for ${p.username}`,
  );
}

// the shared tree + memberships
const owner = people.find((p) => p.role === 'owner');
if (!owner) throw new Error('SEED_USERS needs one person with "role": "owner"');
const found = await sb.from('trees').select('id').eq('name', cfg.treeName).limit(1);
check(found, 'find tree');
let treeId = found.data[0]?.id;
if (!treeId) {
  const made = await sb.from('trees').insert({ name: cfg.treeName, created_by: ids[owner.username] }).select('id').single();
  check(made, 'create tree');
  treeId = made.data.id; // the database adds the creator as owner
}
check(
  await sb.from('tree_members').upsert(
    people.map((p) => ({ tree_id: treeId, user_id: ids[p.username], role: p.role })),
    { onConflict: 'tree_id,user_id', ignoreDuplicates: true }, // never change roles someone set later
  ),
  'memberships',
);

summary(
  [
    `### 👪 Users for "${cfg.treeName}"`,
    '',
    '| Name | Username (to sign in) | |',
    '|---|---|---|',
    ...lines,
    '',
    `Sign in with the name or username and the SEED_PASSWORD password${mustChange ? ' (each person then chooses their own)' : ''}.`,
  ].join('\n'),
);
