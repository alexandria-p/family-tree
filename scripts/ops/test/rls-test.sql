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
-- (0005 stops new functions being callable by everyone, so these test helpers need saying so)
grant execute on function pg_temp.act_as(text), pg_temp.expect(boolean, text), pg_temp.fails(text) to public;

-- The seed script (secret key) creates a tree; whoever it names as creator becomes its owner automatically
insert into public.trees (id, name, created_by) values ('11111111-1111-1111-1111-111111111111', 'Test tree', '00000000-0000-0000-0000-00000000000a');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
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
select pg_temp.expect(public.database_used() > 0, 'members see how big the database is');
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
select pg_temp.expect(public.database_used() is null, 'outsider is not told how big the database is');
select pg_temp.expect(pg_temp.fails($$insert into public.trees (name, created_by) values ('Mine', auth.uid())$$), 'signed-in users cannot create trees of their own');
select pg_temp.expect(pg_temp.fails($$select * from public.orphan_files$$), 'signed-in users cannot read the orphan-files list');
select pg_temp.expect(pg_temp.fails($$select * from public.heartbeat$$), 'signed-in users cannot read the heartbeat table');
select pg_temp.expect(pg_temp.fails($$insert into public.profiles (id, name) values ('00000000-0000-0000-0000-00000000000a','Spoof')$$), 'cannot write someone else''s profile');

-- Recycle bin (0006): members see it, editors add / restore / delete forever, viewers and outsiders can't
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
insert into public.bin_items (tree_id, id, data) values ('11111111-1111-1111-1111-111111111111', 'b1', '{"kind":"section"}');
select pg_temp.expect((select count(*) from public.bin_items) = 1, 'editor puts something in the recycle bin');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000c');
select pg_temp.expect((select count(*) from public.bin_items) = 1, 'viewer sees the recycle bin');
select pg_temp.expect(pg_temp.fails($$insert into public.bin_items (tree_id, id, data) values ('11111111-1111-1111-1111-111111111111', 'v1', '{}')$$), 'viewer cannot add to the recycle bin');
delete from public.bin_items;
select pg_temp.expect((select count(*) from public.bin_items) = 1, 'viewer cannot empty the recycle bin');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000d');
select pg_temp.expect((select count(*) from public.bin_items) = 0, 'outsider sees nothing in the recycle bin');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
delete from public.bin_items where id = 'b1';
select pg_temp.expect((select count(*) from public.bin_items) = 0, 'editor restores / deletes from the recycle bin');

-- Chat (0007): every member reads and writes (viewers too); only the author edits or deletes; read markers are private
select pg_temp.act_as('00000000-0000-0000-0000-00000000000c');
insert into public.chat_messages (tree_id, id, data) values ('11111111-1111-1111-1111-111111111111', 'c1', '{"text":"Hello"}');
select pg_temp.expect((select author_id from public.chat_messages where id = 'c1') = auth.uid(), 'viewer writes in the chat, as themselves');
select pg_temp.expect(pg_temp.fails($$insert into public.chat_messages (tree_id, id, author_id, data) values ('11111111-1111-1111-1111-111111111111', 'c2', '00000000-0000-0000-0000-00000000000a', '{"text":"x"}')$$)
  or (select author_id from public.chat_messages where id = 'c2') = auth.uid(), 'cannot write a message as someone else');
delete from public.chat_messages where id = 'c2';
insert into public.chat_reads (tree_id, last_read_at) values ('11111111-1111-1111-1111-111111111111', now());
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect((select count(*) from public.chat_messages) = 1, 'editor reads the chat');
update public.chat_messages set data = '{"text":"Changed"}' where id = 'c1';
delete from public.chat_messages where id = 'c1';
select pg_temp.expect((select data->>'text' from public.chat_messages where id = 'c1') = 'Hello', 'cannot edit or delete someone else''s message');
select pg_temp.expect((select count(*) from public.chat_reads) = 0, 'cannot see someone else''s read marker');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000d');
select pg_temp.expect((select count(*) from public.chat_messages) = 0, 'outsider sees no chat');
select pg_temp.expect(pg_temp.fails($$insert into public.chat_messages (tree_id, id, data) values ('11111111-1111-1111-1111-111111111111', 'o1', '{"text":"x"}')$$), 'outsider cannot write in the chat');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000c');
update public.chat_messages set data = '{"text":"Hello again","editedAt":"x"}', created_at = '2000-01-01' where id = 'c1';
select pg_temp.expect((select data->>'text' from public.chat_messages where id = 'c1') = 'Hello again', 'author edits their own message');
select pg_temp.expect((select created_at from public.chat_messages where id = 'c1') > '2020-01-01', 'cannot backdate a message');
select pg_temp.expect((select count(*) from public.chat_reads) = 1, 'sees own read marker');
update public.chat_reads set seen = '["c1"]';
select pg_temp.expect((select seen from public.chat_reads) = '["c1"]', 'keeps which newer messages were seen');
update public.chat_reads set chat_read_at = now();
select pg_temp.expect((select chat_read_at from public.chat_reads) is not null, 'keeps how far the chat was read');
select pg_temp.expect(pg_temp.fails($$update public.chat_reads set seen = (select jsonb_agg(i) from generate_series(1, 501) i)$$), 'the seen list is kept short');
insert into public.chat_messages (tree_id, id, data) values ('11111111-1111-1111-1111-111111111111', 'k1', '{"text":"On a card","personId":"p1"}');
select pg_temp.expect((select person_id from public.chat_messages where id = 'k1') = 'p1' and (select person_id from public.chat_messages where id = 'c1') is null, 'comments are told apart from chat messages (person_id)');
delete from public.chat_messages where id = 'k1';
delete from public.chat_messages where id = 'c1';
select pg_temp.expect((select count(*) from public.chat_messages) = 0, 'author deletes their own message');

-- Change history (0009): members read; editors write their own rows; only the author updates or deletes (undo)
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
insert into public.change_log (tree_id, id, card_ids, data) values ('11111111-1111-1111-1111-111111111111', 'h1', '{p1}', '{"label":"Edited"}');
select pg_temp.expect((select author_id from public.change_log where id = 'h1') = auth.uid(), 'editor logs a change, as themselves');
insert into public.change_log (tree_id, id, card_ids, data) values ('11111111-1111-1111-1111-111111111111', 'h1', '{p1}', '{"label":"Edited more"}')
  on conflict (tree_id, id) do update set data = excluded.data, card_ids = excluded.card_ids;
select pg_temp.expect((select data->>'label' from public.change_log where id = 'h1') = 'Edited more', 'a growing step updates its row');
select pg_temp.expect((select count(*) from public.change_log where card_ids @> '{p1}') = 1, 'a card''s history is found by card id');
select pg_temp.expect(pg_temp.fails($$insert into public.change_log (tree_id, id, author_id, data) values ('11111111-1111-1111-1111-111111111111', 'h2', '00000000-0000-0000-0000-00000000000a', '{}')$$)
  or (select author_id from public.change_log where id = 'h2') = auth.uid(), 'cannot log a change as someone else');
delete from public.change_log where id = 'h2';
select pg_temp.act_as('00000000-0000-0000-0000-00000000000c');
select pg_temp.expect((select count(*) from public.change_log) = 1, 'viewer reads the history');
select pg_temp.expect(pg_temp.fails($$insert into public.change_log (tree_id, id, data) values ('11111111-1111-1111-1111-111111111111', 'v1', '{}')$$), 'viewer cannot write to the history');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
delete from public.change_log where id = 'h1';
update public.change_log set data = '{"label":"Faked"}' where id = 'h1';
select pg_temp.expect((select data->>'label' from public.change_log where id = 'h1') = 'Edited more', 'nobody else edits or deletes someone''s history');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000d');
select pg_temp.expect((select count(*) from public.change_log) = 0, 'outsider sees no history');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b');
update public.change_log set created_at = '2000-01-01' where id = 'h1';
select pg_temp.expect((select created_at from public.change_log where id = 'h1') > '2020-01-01', 'cannot backdate history');
delete from public.change_log where id = 'h1';
select pg_temp.expect((select count(*) from public.change_log) = 0, 'author takes back an undone step');

-- Nobody signed in can change the database's structure, not even an owner or editor
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect(pg_temp.fails($$create table public.mine (id int)$$), 'signed-in users cannot add tables');
select pg_temp.expect(pg_temp.fails($$create function public.mine() returns int language sql as 'select 1'$$), 'signed-in users cannot add functions');
select pg_temp.expect(pg_temp.fails($$drop table public.people$$), 'signed-in users cannot drop tables');
select pg_temp.expect(pg_temp.fails($$alter table public.people add column x int$$), 'signed-in users cannot change tables');
select pg_temp.expect(pg_temp.fails($$alter table public.people disable row level security$$), 'signed-in users cannot turn off Row Level Security');
select pg_temp.expect(pg_temp.fails($$truncate public.people$$), 'signed-in users cannot empty tables');
select pg_temp.expect(pg_temp.fails($$drop policy "members read trees" on public.trees$$), 'signed-in users cannot drop security rules');
select pg_temp.expect(pg_temp.fails($$create trigger t before insert on public.people for each row execute function public.touch_row()$$), 'signed-in users cannot add triggers');
select pg_temp.expect(pg_temp.fails($$drop function public.is_tree_member$$), 'signed-in users cannot drop functions');

-- Signed-out (anon): nothing at all
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect(pg_temp.fails($$select * from public.people$$), 'signed-out users cannot read people');
select pg_temp.expect(pg_temp.fails($$select * from public.trees$$), 'signed-out users cannot read trees');
select pg_temp.expect(pg_temp.fails($$select * from public.bin_items$$), 'signed-out users cannot read the recycle bin');
select pg_temp.expect(pg_temp.fails($$select * from public.chat_messages$$), 'signed-out users cannot read the chat');
select pg_temp.expect(pg_temp.fails($$select * from public.change_log$$), 'signed-out users cannot read the history');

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
select pg_temp.expect(pg_temp.fails($$select public.database_used()$$), 'signed-out users cannot ask how big the database is');
select pg_temp.expect(pg_temp.fails($$select public.tree_id_from_path('x')$$), 'signed-out users cannot call any function');
select pg_temp.expect(pg_temp.fails($$create table public.mine (id int)$$), 'signed-out users cannot add tables');
select pg_temp.expect(pg_temp.fails($$drop table public.people$$), 'signed-out users cannot drop tables');
select pg_temp.expect(not exists (
  select 1 from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public'
), 'signed-out users have no access to any table');
select pg_temp.expect(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')
), 'signed-out users can call no function');
reset role;
create table public.later_table (id int);
create function public.later_fn() returns int language sql as 'select 1';
select pg_temp.expect(not has_table_privilege('anon', 'public.later_table', 'select'), 'tables added later start locked to signed-out users');
select pg_temp.expect(not has_function_privilege('anon', 'public.later_fn()', 'execute'), 'functions added later start locked to signed-out users');
drop table public.later_table; drop function public.later_fn();
reset role;

-- Owner: can't remove the last owner; can remove an editor
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect(pg_temp.fails($$delete from public.tree_members where user_id = auth.uid()$$), 'last owner cannot be removed');
delete from public.tree_members where user_id = '00000000-0000-0000-0000-00000000000b';
select pg_temp.expect((select count(*) from public.tree_members) = 2, 'owner removes a member');

-- Owner deletes the whole tree: members, people and relationships go with it
reset role;
insert into public.trees (id, name, created_by) values ('22222222-2222-2222-2222-222222222222', 'Second tree', '00000000-0000-0000-0000-00000000000a');
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a');
insert into public.people (tree_id, id, data) values ('22222222-2222-2222-2222-222222222222', 'q1', '{}');
delete from public.trees where id = '22222222-2222-2222-2222-222222222222';
select pg_temp.expect(not exists (select 1 from public.tree_members where tree_id = '22222222-2222-2222-2222-222222222222'), 'owner deletes a tree (cascades)');

-- Service role (GitHub Actions): full access incl. heartbeat
reset role; set role service_role;
insert into public.heartbeat (source, details) values ('test', '{"ok":true}');
select pg_temp.expect((select count(*) from public.people) = 2, 'service role reads everything (backups)');
select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect(public.storage_used() >= 0 and public.database_used() > 0, 'the health check is told how full storage and the database are');
-- restoring from a backup (nobody signed in): a chat message keeps its author and time
select set_config('request.jwt.claim.sub', '', false);
insert into public.chat_messages (tree_id, id, author_id, created_at, data)
  values ('11111111-1111-1111-1111-111111111111', 'r1', '00000000-0000-0000-0000-00000000000b', '2025-05-05T10:00:00Z', '{"text":"Restored"}');
select pg_temp.expect((select author_id from public.chat_messages where id = 'r1') = '00000000-0000-0000-0000-00000000000b'
  and (select created_at from public.chat_messages where id = 'r1') = '2025-05-05T10:00:00Z', 'a restore keeps a message''s author and time');
insert into public.chat_messages (tree_id, id, author_id, created_at, data)
  values ('11111111-1111-1111-1111-111111111111', 'r1', '00000000-0000-0000-0000-00000000000b', '2025-05-05T10:00:00Z', '{"text":"Restored again"}')
  on conflict (tree_id, id) do update set data = excluded.data;
select pg_temp.expect((select data->>'text' from public.chat_messages where id = 'r1') = 'Restored again', 'restoring over an existing message works');
delete from public.chat_messages where id = 'r1';
-- …and history keeps its author and both times
insert into public.change_log (tree_id, id, author_id, created_at, updated_at, data)
  values ('11111111-1111-1111-1111-111111111111', 'rh', '00000000-0000-0000-0000-00000000000b', '2025-05-05T10:00:00Z', '2025-05-05T10:05:00Z', '{"label":"Restored"}');
select pg_temp.expect((select author_id from public.change_log where id = 'rh') = '00000000-0000-0000-0000-00000000000b'
  and (select updated_at from public.change_log where id = 'rh') = '2025-05-05T10:05:00Z', 'a restore keeps a change''s author and time');
delete from public.change_log where id = 'rh';
reset role;
select 'ALL RLS CHECKS PASSED' as result;
