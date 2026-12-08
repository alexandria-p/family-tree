-- How full the plan is, so the app can warn on the map and the daily health check can email before it's too
-- late: file storage (storage_used, from 0004) and now the database itself (database_used). Only totals are
-- returned (no names or data), to someone who is in a tree, or to the GitHub jobs (service role: the only caller
-- that has no signed-in user, since signed-out visitors can't call these at all).
create or replace function public.storage_used() returns bigint
language sql stable security definer set search_path = '' as $$
  select case
    when (select auth.uid()) is null or exists (select 1 from public.tree_members m where m.user_id = (select auth.uid()))
      then coalesce(sum((o.metadata ->> 'size')::bigint), 0)
  end
  from storage.objects o
  where o.bucket_id = 'tree-files'
$$;

create or replace function public.database_used() returns bigint
language sql stable security definer set search_path = '' as $$
  select case
    when (select auth.uid()) is null or exists (select 1 from public.tree_members m where m.user_id = (select auth.uid()))
      then pg_catalog.pg_database_size(pg_catalog.current_database())
  end
$$;

revoke all on function public.storage_used() from public, anon;
revoke all on function public.database_used() from public, anon;
grant execute on function public.storage_used() to authenticated, service_role;
grant execute on function public.database_used() to authenticated, service_role;
