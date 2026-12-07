-- Chat: one conversation per tree that stays (read what was said while you were away, leave messages for
-- others), plus comments on a card (a chat message with `data.personId` set). Every member can read and
-- write, viewers included; only the author can edit or delete their own message. `author_id` and
-- `created_at` are set by the database and can't be faked or changed.
create table public.chat_messages (
  tree_id uuid not null references public.trees (id) on delete cascade,
  id text not null check (char_length(id) <= 64),
  author_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- { text, personId?, editedAt? }
  data jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 20000),
  -- the card a comment is on (null: a chat message), so the chat can be loaded 100 at a time while all
  -- comments are always there
  person_id text generated always as (data ->> 'personId') stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tree_id, id)
);
create index chat_messages_tree_created_idx on public.chat_messages (tree_id, created_at);
create index chat_messages_comments_idx on public.chat_messages (tree_id, person_id) where person_id is not null;

create function public.touch_chat() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' and auth.uid() is null then
    -- the restore script (service role, nobody signed in): keep the backed-up author and time
    new.created_at := coalesce(new.created_at, now());
  elsif tg_op = 'INSERT' then
    new.author_id := auth.uid();
    new.created_at := now();
  else
    new.author_id := old.author_id;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger chat_messages_touch before insert or update on public.chat_messages for each row execute function public.touch_chat();

alter table public.chat_messages enable row level security;
revoke all on public.chat_messages from public, anon, authenticated;
grant select, insert, update, delete on public.chat_messages to authenticated;
grant all on public.chat_messages to service_role;

create policy "members read" on public.chat_messages for select to authenticated using (public.is_tree_member(tree_id));
create policy "members write" on public.chat_messages for insert to authenticated
  with check (public.is_tree_member(tree_id) and author_id = (select auth.uid()));
create policy "authors edit their own" on public.chat_messages for update to authenticated
  using (public.is_tree_member(tree_id) and author_id = (select auth.uid()))
  with check (public.is_tree_member(tree_id) and author_id = (select auth.uid()));
create policy "authors delete their own" on public.chat_messages for delete to authenticated
  using (public.is_tree_member(tree_id) and author_id = (select auth.uid()));

-- What each person has read (for the unread count on the chat button), your own row only: everything up to
-- `last_read_at`, plus the ids of newer messages already seen (a message counts as read once it has been
-- on screen, so later ones can be read before earlier ones).
create table public.chat_reads (
  tree_id uuid not null references public.trees (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  last_read_at timestamptz not null default now(),
  seen jsonb not null default '[]' check (jsonb_typeof(seen) = 'array' and jsonb_array_length(seen) <= 500),
  primary key (tree_id, user_id)
);

alter table public.chat_reads enable row level security;
revoke all on public.chat_reads from public, anon, authenticated;
grant select, insert, update on public.chat_reads to authenticated;
grant all on public.chat_reads to service_role;

create policy "own read marker" on public.chat_reads for select to authenticated using (user_id = (select auth.uid()));
create policy "set own read marker" on public.chat_reads for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_tree_member(tree_id));
create policy "move own read marker" on public.chat_reads for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and public.is_tree_member(tree_id));
