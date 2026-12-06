-- Live updates (cursors, open cards, edits as they happen) go through a private Supabase Realtime channel
-- per tree, named "tree:<tree id>" (src/collab.ts). These policies make only members of that tree able to
-- join it: receiving needs SELECT and sending needs INSERT on realtime.messages.
-- Recommended in Supabase: Realtime → Settings → turn off "Allow public access" (only private channels).

create function public.tree_id_from_topic(topic text) returns uuid
language sql immutable set search_path = '' as $$
  select case when topic like 'tree:%' then public.tree_id_from_path(substr(topic, 6)) end
$$;
revoke execute on function public.tree_id_from_topic from public, anon;
grant execute on function public.tree_id_from_topic to authenticated, service_role;

create policy "tree members receive live updates" on realtime.messages for select to authenticated
  using (extension = 'broadcast' and public.is_tree_member(public.tree_id_from_topic((select realtime.topic()))));

create policy "tree members send live updates" on realtime.messages for insert to authenticated
  with check (extension = 'broadcast' and public.is_tree_member(public.tree_id_from_topic((select realtime.topic()))));
