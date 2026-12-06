-- Family tree: initial schema.
--
-- Everything is protected by Row Level Security (RLS). The browser only ever has the publishable (anon) key,
-- so these policies ARE the security: a signed-in user can only read trees they're a member of, and only
-- owners/editors can change them. GitHub Actions (backups, health checks) use the secret key, which
-- bypasses RLS and never leaves GitHub's encrypted secrets.
--
-- Data layout mirrors src/types.ts: one row per person / relationship / section template, with the
-- object itself in `data` (jsonb). Row-per-entity keeps concurrent edits by different people from
-- overwriting each other and maps directly onto Supabase Realtime change events.
-- Files live in the private storage bucket `tree-files` at `<tree_id>/<file_id>`.

-- ---------------------------------------------------------------- tables

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null default '' check (char_length(name) <= 80),
  initials text not null default '' check (char_length(initials) <= 3),
  color text not null default '#1c7ed6' check (color ~ '^#[0-9a-fA-F]{6}$'),
  updated_at timestamptz not null default now()
);

create table public.trees (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Family tree' check (char_length(name) <= 120),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

create table public.tree_members (
  tree_id uuid not null references public.trees (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'editor', 'viewer')),
  added_at timestamptz not null default now(),
  primary key (tree_id, user_id)
);
create index tree_members_user_idx on public.tree_members (user_id);

-- One row per entity; `id` is the app's own id (text), `data` is the object from src/types.ts.
create table public.people (
  tree_id uuid not null references public.trees (id) on delete cascade,
  id text not null check (char_length(id) <= 64),
  data jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 1000000),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (tree_id, id)
);

create table public.relationships (
  tree_id uuid not null references public.trees (id) on delete cascade,
  id text not null check (char_length(id) <= 64),
  data jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 100000),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (tree_id, id)
);

create table public.section_templates (
  tree_id uuid not null references public.trees (id) on delete cascade,
  id text not null check (char_length(id) <= 64),
  data jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 100000),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (tree_id, id)
);

-- Written by the nightly backup and the daily health check (GitHub Actions). No family data.
-- Keeps the free Supabase project from pausing and records when each job last succeeded.
create table public.heartbeat (
  source text primary key,
  last_run timestamptz not null default now(),
  details jsonb not null default '{}'::jsonb
);

-- ---------------------------------------------------------------- helpers (used by policies)

-- security definer so policies can check membership without recursing through tree_members' own RLS.
create function public.tree_role(t uuid) returns text
language sql stable security definer set search_path = '' as $$
  select role from public.tree_members where tree_id = t and user_id = (select auth.uid())
$$;

create function public.is_tree_member(t uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.tree_role(t) is not null
$$;

create function public.can_edit_tree(t uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.tree_role(t) in ('owner', 'editor'), false)
$$;

create function public.is_tree_owner(t uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.tree_role(t) = 'owner', false)
$$;

-- Tree id from a storage path "<tree_id>/<file_id>" (null if it isn't one).
create function public.tree_id_from_path(path text) returns uuid
language sql immutable set search_path = '' as $$
  select case when split_part(path, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then split_part(path, '/', 1)::uuid end
$$;

-- People who share a tree with the current user (for reading their profile: name, initials, colour).
create function public.shares_a_tree_with(other uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tree_members a join public.tree_members b on a.tree_id = b.tree_id
    where a.user_id = (select auth.uid()) and b.user_id = other
  )
$$;

revoke execute on function public.tree_role, public.is_tree_member, public.can_edit_tree, public.is_tree_owner,
  public.shares_a_tree_with from public, anon;
grant execute on function public.tree_role, public.is_tree_member, public.can_edit_tree, public.is_tree_owner,
  public.shares_a_tree_with, public.tree_id_from_path to authenticated, service_role;

-- ---------------------------------------------------------------- triggers

-- Whoever creates a tree becomes its owner.
create function public.add_tree_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.created_by is not null then
    insert into public.tree_members (tree_id, user_id, role) values (new.id, new.created_by, 'owner')
    on conflict do nothing;
  end if;
  return new;
end $$;
create trigger trees_add_owner after insert on public.trees for each row execute function public.add_tree_owner();

-- Keep updated_at / updated_by honest (clients can't fake them).
create function public.touch_row() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
create trigger people_touch before insert or update on public.people for each row execute function public.touch_row();
create trigger relationships_touch before insert or update on public.relationships for each row execute function public.touch_row();
create trigger section_templates_touch before insert or update on public.section_templates for each row execute function public.touch_row();

create function public.touch_profile() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
create trigger profiles_touch before update on public.profiles for each row execute function public.touch_profile();

-- The last owner can't be removed or demoted (a tree must always have an owner).
create function public.keep_an_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner')
     and exists (select 1 from public.trees where id = old.tree_id)
     and not exists (select 1 from public.tree_members
                     where tree_id = old.tree_id and role = 'owner' and user_id <> old.user_id) then
    raise exception 'A tree must keep at least one owner';
  end if;
  return coalesce(new, old);
end $$;
create trigger tree_members_keep_owner before update or delete on public.tree_members
  for each row execute function public.keep_an_owner();

-- ---------------------------------------------------------------- row level security

alter table public.profiles enable row level security;
alter table public.trees enable row level security;
alter table public.tree_members enable row level security;
alter table public.people enable row level security;
alter table public.relationships enable row level security;
alter table public.section_templates enable row level security;
alter table public.heartbeat enable row level security; -- no policies: only the secret key can use it

-- Explicit table access (works whether or not "Grant API access to new tables automatically" is on in
-- Supabase — recommended off). Signed-out users (anon) get nothing; signed-in users get only what the
-- policies below allow; the secret key (service_role: backups, health checks) gets everything.
revoke all on public.profiles, public.trees, public.tree_members, public.people, public.relationships,
  public.section_templates, public.heartbeat from anon, authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.trees, public.tree_members, public.people, public.relationships,
  public.section_templates to authenticated;
grant all on public.profiles, public.trees, public.tree_members, public.people, public.relationships,
  public.section_templates, public.heartbeat to service_role;

-- profiles
create policy "read own or tree-mates' profiles" on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.shares_a_tree_with(id));
create policy "create own profile" on public.profiles for insert to authenticated
  with check (id = (select auth.uid()));
create policy "update own profile" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- trees
create policy "members read trees" on public.trees for select to authenticated
  using (public.is_tree_member(id) or created_by = (select auth.uid()));
create policy "signed-in users create trees" on public.trees for insert to authenticated
  with check (created_by = (select auth.uid()));
create policy "owners rename trees" on public.trees for update to authenticated
  using (public.is_tree_owner(id)) with check (public.is_tree_owner(id));
create policy "owners delete trees" on public.trees for delete to authenticated
  using (public.is_tree_owner(id));

-- tree_members (only owners manage membership)
create policy "members see who else is in the tree" on public.tree_members for select to authenticated
  using (public.is_tree_member(tree_id));
create policy "owners add members" on public.tree_members for insert to authenticated
  with check (public.is_tree_owner(tree_id));
create policy "owners change roles" on public.tree_members for update to authenticated
  using (public.is_tree_owner(tree_id)) with check (public.is_tree_owner(tree_id));
create policy "owners remove members, members leave" on public.tree_members for delete to authenticated
  using (public.is_tree_owner(tree_id) or user_id = (select auth.uid()));

-- people / relationships / section_templates: members read, owners+editors write
create policy "members read" on public.people for select to authenticated using (public.is_tree_member(tree_id));
create policy "editors add" on public.people for insert to authenticated with check (public.can_edit_tree(tree_id));
create policy "editors change" on public.people for update to authenticated
  using (public.can_edit_tree(tree_id)) with check (public.can_edit_tree(tree_id));
create policy "editors remove" on public.people for delete to authenticated using (public.can_edit_tree(tree_id));

create policy "members read" on public.relationships for select to authenticated using (public.is_tree_member(tree_id));
create policy "editors add" on public.relationships for insert to authenticated with check (public.can_edit_tree(tree_id));
create policy "editors change" on public.relationships for update to authenticated
  using (public.can_edit_tree(tree_id)) with check (public.can_edit_tree(tree_id));
create policy "editors remove" on public.relationships for delete to authenticated using (public.can_edit_tree(tree_id));

create policy "members read" on public.section_templates for select to authenticated using (public.is_tree_member(tree_id));
create policy "editors add" on public.section_templates for insert to authenticated with check (public.can_edit_tree(tree_id));
create policy "editors change" on public.section_templates for update to authenticated
  using (public.can_edit_tree(tree_id)) with check (public.can_edit_tree(tree_id));
create policy "editors remove" on public.section_templates for delete to authenticated using (public.can_edit_tree(tree_id));

-- ---------------------------------------------------------------- file storage

-- Private bucket: files are only reachable through short-lived signed URLs or an authorised request.
-- Same file types the app accepts (src/components/DetailPanel.tsx); 20 MB per file.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tree-files', 'tree-files', false, 20971520, array[
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'image/bmp',
  'application/pdf', 'text/plain', 'text/csv', 'application/rtf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.oasis.opendocument.text', 'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'video/mp4', 'video/webm', 'video/quicktime',
  'application/octet-stream'
])
on conflict (id) do nothing;

create policy "members read tree files" on storage.objects for select to authenticated
  using (bucket_id = 'tree-files' and public.is_tree_member(public.tree_id_from_path(name)));
create policy "editors upload tree files" on storage.objects for insert to authenticated
  with check (bucket_id = 'tree-files' and public.can_edit_tree(public.tree_id_from_path(name)));
create policy "editors replace tree files" on storage.objects for update to authenticated
  using (bucket_id = 'tree-files' and public.can_edit_tree(public.tree_id_from_path(name)))
  with check (bucket_id = 'tree-files' and public.can_edit_tree(public.tree_id_from_path(name)));
create policy "editors delete tree files" on storage.objects for delete to authenticated
  using (bucket_id = 'tree-files' and public.can_edit_tree(public.tree_id_from_path(name)));

-- ---------------------------------------------------------------- realtime

-- Collaborators receive row changes live (RLS still applies to what each person receives).
alter publication supabase_realtime add table public.people, public.relationships, public.section_templates;
