-- Lock-down: the database answers nothing to signed-out visitors, and signed-in people can only do what
-- the app needs.
--
-- 1. Trees are only ever made by scripts/ops/seed-users.mjs (secret key), so signed-in users no longer
--    get to create trees of their own (which would have let any account start using the file storage).
drop policy if exists "signed-in users create trees" on public.trees;
revoke insert on public.trees from authenticated;

-- 2. Signed-out visitors (anon) can't call any function in the public schema. Postgres lets everyone
--    call a new function unless told otherwise; the earlier migrations already did this for the
--    functions that read data, and this covers the rest (path helpers, triggers).
revoke execute on all functions in schema public from public, anon;
grant execute on function public.tree_role, public.is_tree_member, public.can_edit_tree, public.is_tree_owner,
  public.shares_a_tree_with, public.tree_id_from_path, public.tree_id_from_topic, public.storage_used
  to authenticated, service_role;

-- 3. Anything added by later migrations starts locked: no table, sequence or function is reachable by
--    signed-out visitors unless a migration grants it on purpose.
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke execute on functions from anon;
alter default privileges revoke execute on functions from public; -- Postgres' "everyone may call it" default
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

-- 4. Files no tree refers to any more (removed cards, replaced photos, undone uploads). The nightly
--    backup notes each one here the first night it sees it, and deletes it on a later night if it is
--    still unused, after it has been backed up. Only the secret key (GitHub Actions) can use this table.
create table if not exists public.orphan_files (
  path text primary key,
  first_seen timestamptz not null default now()
);
alter table public.orphan_files enable row level security;
revoke all on public.orphan_files from public, anon, authenticated;
grant all on public.orphan_files to service_role;
