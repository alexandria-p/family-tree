-- Files up to 50 MB each: the most Supabase's Free plan allows per file (its project-wide upload limit).
-- Photos are now kept at full size, with a smaller copy for showing in the app.
update storage.buckets set file_size_limit = 52428800 where id = 'tree-files';

-- How many bytes the file bucket holds, so the app can warn when the plan's storage (Free: 1 GB) is nearly
-- full. Only the total is returned (no names), and only to someone who is in a tree.
create or replace function public.storage_used() returns bigint
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.tree_members m where m.user_id = (select auth.uid()))
      then coalesce(sum((o.metadata ->> 'size')::bigint), 0)
  end
  from storage.objects o
  where o.bucket_id = 'tree-files'
$$;

revoke all on function public.storage_used() from public, anon;
grant execute on function public.storage_used() to authenticated;
