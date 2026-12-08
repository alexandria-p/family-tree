-- Change history: every change someone makes to the tree (cards added, moved, filled in or removed,
-- connections, lines, sections, templates), one row per undo step, kept for good. Shown as the board's
-- history and, filtered by `card_ids`, on each card. A step that's undone is deleted again (by its
-- author); one that's merged with the next keystrokes is updated in place. Members read; editors write
-- their own; `author_id` and `created_at` are set by the database.
create table public.change_log (
  tree_id uuid not null references public.trees (id) on delete cascade,
  id text not null check (char_length(id) <= 64),
  author_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- { label, authorName, details: [{ where, before, after }] }
  data jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 40000),
  -- the cards the step touched (a connection counts for both people)
  card_ids text[] not null default '{}' check (cardinality(card_ids) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tree_id, id)
);
create index change_log_tree_updated_idx on public.change_log (tree_id, updated_at desc);
create index change_log_cards_idx on public.change_log using gin (card_ids);

-- the author and times are set here and can't be faked; the restore script (service role, nobody signed
-- in) keeps the backed-up ones, so restored history keeps its dates
create function public.touch_change_log() returns trigger
language plpgsql set search_path = '' as $$
begin
  if auth.uid() is null then
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
  elsif tg_op = 'INSERT' then
    new.author_id := auth.uid();
    new.created_at := now();
    new.updated_at := now();
  else
    new.author_id := old.author_id;
    new.created_at := old.created_at;
    new.updated_at := now();
  end if;
  return new;
end $$;
create trigger change_log_touch before insert or update on public.change_log for each row execute function public.touch_change_log();

alter table public.change_log enable row level security;
revoke all on public.change_log from public, anon, authenticated;
grant select, insert, update, delete on public.change_log to authenticated;
grant all on public.change_log to service_role;

create policy "members read" on public.change_log for select to authenticated using (public.is_tree_member(tree_id));
create policy "editors log their own changes" on public.change_log for insert to authenticated
  with check (public.can_edit_tree(tree_id) and author_id = (select auth.uid()));
create policy "authors update their own" on public.change_log for update to authenticated
  using (public.can_edit_tree(tree_id) and author_id = (select auth.uid()))
  with check (public.can_edit_tree(tree_id) and author_id = (select auth.uid()));
create policy "authors take back undone steps" on public.change_log for delete to authenticated
  using (public.can_edit_tree(tree_id) and author_id = (select auth.uid()));
