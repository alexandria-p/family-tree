-- Checks the Row Level Security rules in supabase/migrations as four users:
-- owner, editor, viewer and an outsider (signed in but not a member). Any failed check raises an error.
\set ON_ERROR_STOP on
reset role;
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'owner@test'),
  ('00000000-0000-0000-0000-00000000000b', 'editor@test'),
  ('00000000-0000-0000-0000-00000000000c', 'viewer@test'),
  ('00000000-0000-0000-0000-00000000000d', 'outsider@test');

create or replace function pg_temp.act_as(u text) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', false);
  perform set_config('request.jwt.claim.sub', u, false);
end $$;
create or replace function pg_temp.expect(ok boolean, what text) returns void language plpgsql as $$
begin
  if not ok then raise exception 'FAILED: %', what; end if;
  raise notice 'ok: %', what;
end $$;
-- true if the statement raises (e.g. RLS violation or permission denied)
create or replace function pg_temp.fails(stmt text) returns boolean language plpgsql as $$
begin
  execute stmt;
  return false;
exception when others then
  return true;
end $$;

-- Owner creates a tree and becomes its owner automatically
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
insert into public.trees (id, name) values ('11111111-1111-1111-1111-111111111111', 'Test tree');
select pg_temp.expect((select role from public.tree_members where user_id = auth.uid()) = 'owner', 'creator becomes owner');
insert into public.tree_members (tree_id, user_id, role) values
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-00000000000b', 'editor'),
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-00000000000c', 'viewer');
insert into public.people (tree_id, id, data) values ('11111111-1111-1111-1111-111111111111', 'p1', '{"firstName":"Edith"}');
select pg_temp.expect((select updated_by from public.people where id = 'p1') = auth.uid(), 'updated_by set by trigger');
insert into public.profiles (id, name, initials) values (auth.uid(), 'Owner', 'OW');

-- Editor: can read and write people, can't manage members or rename the tree
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect((select count(*) from public.people) = 1, 'editor reads people');
insert into public.people (tree_id, id, data) values ('11111111-1111-1111-1111-111111111111', 'p2', '{"firstName":"Arthur"}');
update public.people set data = '{"firstName":"Edith Mary"}' where id = 'p1';
select pg_temp.expect((select data->>'firstName' from public.people where id = 'p1') = 'Edith Mary', 'editor updates people');
select pg_temp.expect(pg_temp.fails($$insert into public.tree_members values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000d','editor')$$), 'editor cannot add members');
update public.trees set name = 'Hacked';
select pg_temp.expect((select name from public.trees) = 'Test tree', 'editor cannot rename tree');
select pg_temp.expect((select count(*) from public.profiles where name = 'Owner') = 1, 'tree-mates can read profiles');
-- preferences: only your own, and only a small object
update public.profiles set settings = '{"documentsOpen":false}' where name = 'Owner';
select pg_temp.expect((select settings from public.profiles where name = 'Owner') = '{}'::jsonb, 'cannot change someone else''s preferences');
insert into public.profiles (id, name) values (auth.uid(), 'Editor');
update public.profiles set settings = '{"documentsOpen":false}' where id = auth.uid();
select pg_temp.expect((select settings->>'documentsOpen' from public.profiles where id = auth.uid()) = 'false', 'saves own preferences');
select pg_temp.expect(pg_temp.fails($$update public.profiles set settings = '[1]' where id = auth.uid()$$), 'preferences must be an object');
select pg_temp.expect(pg_temp.fails($$update public.profiles set settings = jsonb_build_object('x', repeat('a', 9000)) where id = auth.uid()$$), 'preferences must be small');
insert into storage.objects (bucket_id, name, metadata) values ('tree-files', '11111111-1111-1111-1111-111111111111/f1', '{"size": 1234}');
select pg_temp.expect(true, 'editor uploads a file into the tree folder');
select pg_temp.expect(public.storage_used() = 1234, 'members see how much file storage is used');
select pg_temp.expect((select file_size_limit from storage.buckets where id = 'tree-files') = 52428800, 'files can be up to 50 MB');

-- Viewer: reads, can't write
select pg_temp.act_as('00000000-0000-0000-0000-00000000000c');
select pg_temp.expect((select count(*) from public.people) = 2, 'viewer reads people');
select pg_temp.expect(pg_temp.fails($$insert into public.people (tree_id, id, data) values ('11111111-1111-1111-1111-111111111111','p3','{}')$$), 'viewer cannot add people');
update public.people set data = '{}' where id = 'p1';
delete from public.people where id = 'p2';
select pg_temp.expect((select count(*) from public.people where data <> '{}') = 2, 'viewer cannot change or delete people');
select pg_temp.expect((select count(*) from storage.objects) = 1, 'viewer can read tree files');
select pg_temp.expect(pg_temp.fails($$insert into storage.objects (bucket_id, name) values ('tree-files','11111111-1111-1111-1111-111111111111/f2')$$), 'viewer cannot upload files');

-- Outsider: sees nothing, can't write, can't read profiles
select pg_temp.act_as('00000000-0000-0000-0000-00000000000d');
select pg_temp.expect((select count(*) from public.trees) = 0, 'outsider sees no trees');
select pg_temp.expect((select count(*) from public.people) = 0, 'outsider sees no people');
select pg_temp.expect((select count(*) from public.tree_members) = 0, 'outsider sees no members');
select pg_temp.expect((select count(*) from public.profiles) = 0, 'outsider sees no profiles');
select pg_temp.expect((select count(*) from storage.objects) = 0, 'outsider sees no files');
select pg_temp.expect(pg_temp.fails($$insert into public.people (tree_id, id, data) values ('11111111-1111-1111-1111-111111111111','x','{}')$$), 'outsider cannot add people');
select pg_temp.expect(pg_temp.fails($$insert into public.tree_members values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000d','owner')$$), 'outsider cannot add themselves as a member');
select pg_temp.expect(pg_temp.fails($$insert into storage.objects (bucket_id, name) values ('tree-files','11111111-1111-1111-1111-111111111111/evil')$$), 'outsider cannot upload files');
select pg_temp.expect(pg_temp.fails($$insert into storage.objects (bucket_id, name) values ('tree-files','not-a-tree/evil')$$), 'files outside a tree folder are refused');
select pg_temp.expect(public.storage_used() is null, 'outsider is not told how much storage is used');
select pg_temp.expect(pg_temp.fails($$select * from public.heartbeat$$), 'signed-in users cannot read the heartbeat table');
select pg_temp.expect(pg_temp.fails($$insert into public.profiles (id, name) values ('00000000-0000-0000-0000-00000000000a','Spoof')$$), 'cannot write someone else''s profile');

-- Signed-out (anon): nothing at all
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect(pg_temp.fails($$select * from public.people$$), 'signed-out users cannot read people');
select pg_temp.expect(pg_temp.fails($$select * from public.trees$$), 'signed-out users cannot read trees');

-- Live updates: only members can use the tree's private channel "tree:<id>" (0002_realtime.sql).
-- Realtime authorises a join by running a select / insert with realtime.topic() set to the channel name.
reset role;
insert into realtime.messages (topic, extension, event, payload) values
  ('tree:11111111-1111-1111-1111-111111111111', 'broadcast', 'm', '{}');
select set_config('realtime.topic', 'tree:11111111-1111-1111-1111-111111111111', false);
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect((select count(*) from realtime.messages) > 0, 'editor receives live updates for their tree');
select pg_temp.expect(not pg_temp.fails($$insert into realtime.messages (topic, extension, event) values ('tree:11111111-1111-1111-1111-111111111111', 'broadcast', 'm')$$), 'editor sends live updates');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000c');
select pg_temp.expect((select count(*) from realtime.messages) >= 1, 'viewer receives live updates (sees others'' cursors)');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000d');
select pg_temp.expect((select count(*) from realtime.messages) = 0, 'outsider cannot receive a tree''s live updates');
select pg_temp.expect(pg_temp.fails($$insert into realtime.messages (topic, extension, event) values ('tree:11111111-1111-1111-1111-111111111111', 'broadcast', 'm')$$), 'outsider cannot send live updates');
select set_config('realtime.topic', 'tree:not-a-uuid', false);
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect((select count(*) from realtime.messages) = 0, 'other channel names are refused');
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
select set_config('realtime.topic', 'tree:11111111-1111-1111-1111-111111111111', false);
select pg_temp.expect(pg_temp.fails($$select * from realtime.messages$$), 'signed-out users cannot use live updates');
select pg_temp.expect(pg_temp.fails($$select public.storage_used()$$), 'signed-out users cannot ask how much storage is used');
reset role;

-- Owner: can't remove the last owner; can remove an editor
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect(pg_temp.fails($$delete from public.tree_members where user_id = auth.uid()$$), 'last owner cannot be removed');
delete from public.tree_members where user_id = '00000000-0000-0000-0000-00000000000b';
select pg_temp.expect((select count(*) from public.tree_members) = 2, 'owner removes a member');

-- Owner deletes the whole tree: members, people and relationships go with it
insert into public.trees (id, name) values ('22222222-2222-2222-2222-222222222222', 'Second tree');
insert into public.people (tree_id, id, data) values ('22222222-2222-2222-2222-222222222222', 'q1', '{}');
delete from public.trees where id = '22222222-2222-2222-2222-222222222222';
select pg_temp.expect(not exists (select 1 from public.tree_members where tree_id = '22222222-2222-2222-2222-222222222222'), 'owner deletes a tree (cascades)');

-- Service role (GitHub Actions): full access incl. heartbeat
reset role; set role service_role;
insert into public.heartbeat (source, details) values ('test', '{"ok":true}');
select pg_temp.expect((select count(*) from public.people) = 2, 'service role reads everything (backups)');
reset role;
select 'ALL RLS CHECKS PASSED' as result;
