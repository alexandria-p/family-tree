-- Recycle bin: things removed from the tree (cards, sections, fields, documents, jobs, connections, templates),
-- one row each, so anyone in the tree can put them back. Same rules as the tree itself: members see the bin,
-- owners and editors add, restore (= remove from the bin) and delete forever. The nightly backup deletes
-- rows older than 30 days; until then a removed document's file is kept (the backup's unused-file clean-up
-- counts the bin as using it).
create table public.bin_items (
  tree_id uuid not null references public.trees (id) on delete cascade,
  id text not null check (char_length(id) <= 64),
  data jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 1000000),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (tree_id, id)
);
create trigger bin_items_touch before insert or update on public.bin_items for each row execute function public.touch_row();

alter table public.bin_items enable row level security;
revoke all on public.bin_items from public, anon, authenticated;
grant select, insert, update, delete on public.bin_items to authenticated;
grant all on public.bin_items to service_role;

create policy "members read" on public.bin_items for select to authenticated using (public.is_tree_member(tree_id));
create policy "editors add" on public.bin_items for insert to authenticated with check (public.can_edit_tree(tree_id));
create policy "editors change" on public.bin_items for update to authenticated
  using (public.can_edit_tree(tree_id)) with check (public.can_edit_tree(tree_id));
create policy "editors remove" on public.bin_items for delete to authenticated using (public.can_edit_tree(tree_id));
