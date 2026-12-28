-- Make owner (…_make_owner.sql): Alex shares Chores with Sam to change and Kit to see, and
-- invites Pat, who hasn't opened it. Only Alex can hand it over, and only to someone who
-- has opened it. Alex makes Kit, a viewer, its owner: Kit can change it then, and say who's
-- which, and is told; Alex is an editor, who can't hand it over again. Nobody changes a
-- list's owner any other way. Deleting Alex's account no longer deletes it; Kit's does.
-- Run against the local database (supabase db start), which it leaves unchanged:
--   docker exec -i supabase_db_tabandtick psql -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null < supabase/tests/make_owner.sql
begin;

create function pg_temp.be(who text) returns void language plpgsql as $$
declare id uuid := case who when 'alex' then 'c0000000-0000-0000-0000-000000000001'
                            when 'sam'  then 'c0000000-0000-0000-0000-000000000002'
                            when 'kit'  then 'c0000000-0000-0000-0000-000000000003'
                            when 'pat'  then 'c0000000-0000-0000-0000-000000000004'
                            when 'eve'  then 'c0000000-0000-0000-0000-000000000005' end;
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated', 'email', who || '@owner.example')::text, true);
end $$;

-- As the server (after reset role): no one signed in
create function pg_temp.server() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
end $$;

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAILED: %', what; end if;
  raise notice 'ok: %', what;
end $$;

-- Refused by the rules: an error, or nothing changed
create function pg_temp.refused(statement text, what text) returns void language plpgsql as $$
declare n integer;
begin
  begin
    execute statement;
    get diagnostics n = row_count;
  exception when insufficient_privilege or check_violation or raise_exception then
    raise notice 'ok: %', what;
    return;
  end;
  if n > 0 then raise exception 'FAILED: %', what; end if;
  raise notice 'ok: % (nothing changed)', what;
end $$;

-- Fails with that error code
create function pg_temp.fails(statement text, code text, what text) returns void language plpgsql as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlstate <> code then raise exception 'FAILED: % (% %)', what, sqlstate, sqlerrm; end if;
    raise notice 'ok: %', what;
    return;
  end;
  raise exception 'FAILED: % (it worked)', what;
end $$;

create function pg_temp.owner_now() returns text language sql as $$
  select case owner when 'c0000000-0000-0000-0000-000000000001' then 'alex' when 'c0000000-0000-0000-0000-000000000002' then 'sam'
                    when 'c0000000-0000-0000-0000-000000000003' then 'kit' else owner::text end
  from public.lists where id = 'c1000000-0000-0000-0000-000000000001';
$$;
create function pg_temp.roles() returns text language sql as $$
  select string_agg(split_part(email, '@', 1) || ' ' || role, ', ' order by email) from public.list_members where list_id = 'c1000000-0000-0000-0000-000000000001';
$$;

-- wake_reminders and wake_copies ask the functions through pg_net: here the asking is counted instead
create temp table woken (what text, lists uuid[]);
create or replace function public.wake_reminders() returns void language sql security definer set search_path = '' as $$
  insert into pg_temp.woken values ('reminders', null);
$$;
create or replace function public.wake_copies(l uuid[]) returns void language sql security definer set search_path = '' as $$
  insert into pg_temp.woken values ('copies', l);
$$;
create function pg_temp.wakes(kind text) returns bigint language sql as $$ select count(*) from pg_temp.woken w where w.what = kind $$;

grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('c0000000-0000-0000-0000-000000000001', 'alex@owner.example', '{"full_name":"Alex Morgan"}', 'authenticated', 'authenticated'),
  ('c0000000-0000-0000-0000-000000000002', 'sam@owner.example', '{"full_name":"Sam"}', 'authenticated', 'authenticated'),
  ('c0000000-0000-0000-0000-000000000003', 'kit@owner.example', '{"full_name":"Kit"}', 'authenticated', 'authenticated'),
  ('c0000000-0000-0000-0000-000000000004', 'pat@owner.example', '{"full_name":"Pat"}', 'authenticated', 'authenticated'),
  ('c0000000-0000-0000-0000-000000000005', 'eve@owner.example', '{"full_name":"Eve"}', 'authenticated', 'authenticated');
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('g-o-alex', 'c0000000-0000-0000-0000-000000000001', '{"email":"alex@owner.example","email_verified":true}', 'google'),
  ('g-o-sam', 'c0000000-0000-0000-0000-000000000002', '{"email":"sam@owner.example","email_verified":true}', 'google'),
  ('g-o-kit', 'c0000000-0000-0000-0000-000000000003', '{"email":"kit@owner.example","email_verified":true}', 'google'),
  ('g-o-eve', 'c0000000-0000-0000-0000-000000000005', '{"email":"eve@owner.example","email_verified":true}', 'google');
-- Pat has no Google sign-in yet, so can't open it

-- ---- Who can call what
select pg_temp.check(has_function_privilege('authenticated', 'public.make_owner(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.make_owner(uuid, text)', 'execute'), 'signed-in people can ask to make someone an owner (the function says who may); nobody else can');
select pg_temp.check(not has_function_privilege('authenticated', 'public.claim_owner_notices(integer)', 'execute')
  and not has_function_privilege('anon', 'public.claim_owner_notices(integer)', 'execute')
  and has_function_privilege('service_role', 'public.claim_owner_notices(integer)', 'execute'), 'only the server claims the notices');
select pg_temp.check(not has_table_privilege('authenticated', 'public.owner_notices', 'select') and not has_table_privilege('anon', 'public.owner_notices', 'select')
  and not has_table_privilege('authenticated', 'public.owner_notices', 'insert')
  and has_table_privilege('service_role', 'public.owner_notices', 'select') and has_table_privilege('service_role', 'public.owner_notices', 'delete'),
  'the notices are the server''s alone (granted to it, as new tables aren''t on the live server)');
select pg_temp.check((select relrowsecurity from pg_class where oid = 'public.owner_notices'::regclass), 'with row-level security on');
select pg_temp.check((select count(*) from cron.job where jobname = 'forget-old-owner-notices') = 1, 'any left waiting are deleted daily');
select pg_temp.check(not has_column_privilege('authenticated', 'public.lists', 'owner', 'update'), 'nobody signed in can change a list''s owner column');

-- ---- Alex makes Chores and shares it: Sam to change, Kit to see, and Pat, who hasn't opened it
select pg_temp.be('alex');
insert into public.lists (id, title) values ('c1000000-0000-0000-0000-000000000001', 'Chores');
insert into public.tasks (list_id, id, title) values ('c1000000-0000-0000-0000-000000000001', 't1', 'Bins'), ('c1000000-0000-0000-0000-000000000001', 't2', 'Dishes'),
  ('c1000000-0000-0000-0000-000000000001', 't3', 'Sweep');
insert into public.list_members (list_id, email, notify) values ('c1000000-0000-0000-0000-000000000001', 'sam@owner.example', false);
insert into public.list_members (list_id, email, role, notify) values ('c1000000-0000-0000-0000-000000000001', 'kit@owner.example', 'viewer', false);
insert into public.list_members (list_id, email, notify) values ('c1000000-0000-0000-0000-000000000001', 'pat@owner.example', false);
reset role;
select pg_temp.be('sam');
select pg_temp.check(public.join_lists() = 1, 'Sam joins');
reset role;
select pg_temp.be('kit');
select pg_temp.check(public.join_lists() = 1, 'Kit joins, to view it');
reset role;
-- Their Google lists, as the sync would have them: Kit's synced one way, as a viewer's; and
-- Sweep there, nobody's, which Kit isn't reminded of, as Kit can't tick it off
update public.google_copies set tasklist = 'gl-' || (select split_part(email, '@', 1) from auth.users u where u.id = user_id), dirty = false, next_try = now() + interval '1 minute'
where list_id = 'c1000000-0000-0000-0000-000000000001';
update public.google_copies set view_only = true where user_id = 'c0000000-0000-0000-0000-000000000003';
insert into public.google_copy_tasks (list_id, user_id, task_id, google_id, base) values
  ('c1000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000003', 't3', 'gk-t3', '{}');
select pg_temp.check((select array_agg(x) from public.assigned_elsewhere('g-o-kit') x) = array['gk-t3'], '(Kit isn''t reminded of Sweep)');
select pg_temp.be('alex');
update public.tasks set assignee = 'c0000000-0000-0000-0000-000000000002' where id = 't1';
update public.tasks set assignee = 'c0000000-0000-0000-0000-000000000001' where id = 't2';
reset role;
select pg_temp.check(pg_temp.owner_now() = 'alex' and pg_temp.roles() = 'alex owner, kit viewer, pat editor, sam editor', '(Alex owns it; Sam and Pat are editors, Kit a viewer)');
delete from pg_temp.woken;

-- ---- Nobody else can hand it over, nor can it go to someone who hasn't opened it
select pg_temp.be('sam');
select pg_temp.fails($$select public.make_owner('c1000000-0000-0000-0000-000000000001', 'sam@owner.example')$$, '42501', 'Sam, an editor, can''t make themself the owner');
select pg_temp.fails($$select public.make_owner('c1000000-0000-0000-0000-000000000001', 'kit@owner.example')$$, '42501', '...nor make Kit it');
reset role;
select pg_temp.be('kit');
select pg_temp.fails($$select public.make_owner('c1000000-0000-0000-0000-000000000001', 'kit@owner.example')$$, '42501', 'Kit, a viewer, can''t either');
reset role;
select pg_temp.be('eve');
select pg_temp.fails($$select public.make_owner('c1000000-0000-0000-0000-000000000001', 'eve@owner.example')$$, '42501', 'nor can Eve, who isn''t in it');
reset role;
select pg_temp.be('alex');
select pg_temp.fails($$select public.make_owner('c1000000-0000-0000-0000-000000000001', 'pat@owner.example')$$, '55000', 'Alex can''t make Pat the owner, who hasn''t opened it yet');
select pg_temp.fails($$select public.make_owner('c1000000-0000-0000-0000-000000000001', 'eve@owner.example')$$, 'P0002', '...nor Eve, who isn''t in it');
select public.make_owner('c1000000-0000-0000-0000-000000000001', 'alex@owner.example');
select pg_temp.refused($$update public.lists set owner = 'c0000000-0000-0000-0000-000000000002'$$, 'nor can Alex give it to Sam but through make_owner');
reset role;
select pg_temp.check(pg_temp.owner_now() = 'alex' and pg_temp.roles() = 'alex owner, kit viewer, pat editor, sam editor'
  and not exists (select 1 from public.owner_notices) and pg_temp.wakes('reminders') = 0, '...and none of that changed anything, or told anyone (making Alex the owner again does nothing)');

-- Not even the server, nor a setting for another list or person, changes the owner directly
select pg_temp.server();
update public.lists set owner = 'c0000000-0000-0000-0000-000000000002' where id = 'c1000000-0000-0000-0000-000000000001';
select pg_temp.check(pg_temp.owner_now() = 'alex', 'the owner stays as it was, whatever an update says');
select set_config('tabandtick.make_owner', 'c1000000-0000-0000-0000-000000000099 c0000000-0000-0000-0000-000000000002', true);
update public.lists set owner = 'c0000000-0000-0000-0000-000000000002' where id = 'c1000000-0000-0000-0000-000000000001';
select set_config('tabandtick.make_owner', 'c1000000-0000-0000-0000-000000000001 c0000000-0000-0000-0000-000000000003', true);
update public.lists set owner = 'c0000000-0000-0000-0000-000000000002' where id = 'c1000000-0000-0000-0000-000000000001';
select set_config('tabandtick.make_owner', '', true);
select pg_temp.check(pg_temp.owner_now() = 'alex', '...nor with make_owner''s setting for another list, or another person');
update public.lists set title = 'Chores!' where id = 'c1000000-0000-0000-0000-000000000001';
update public.lists set title = 'Chores' where id = 'c1000000-0000-0000-0000-000000000001';
select pg_temp.check(pg_temp.owner_now() = 'alex' and (select title from public.lists where id = 'c1000000-0000-0000-0000-000000000001') = 'Chores', 'and renaming works as before');
update public.google_copies set dirty = false where list_id = 'c1000000-0000-0000-0000-000000000001';
delete from pg_temp.woken;
reset role;

-- ---- Alex makes Kit, a viewer, the owner (by Kit's email, however it's written)
select set_config('tabandtick.make_owner', 'something left over', true);
select pg_temp.be('alex');
select public.make_owner('c1000000-0000-0000-0000-000000000001', 'Kit@Owner.example');
reset role;
select pg_temp.check(pg_temp.owner_now() = 'kit', 'Kit owns Chores');
select pg_temp.check(pg_temp.roles() = 'alex editor, kit owner, pat editor, sam editor', '...and Alex is an editor; Sam and Pat are as they were');
select pg_temp.check((select string_agg(title || ' ' || coalesce((select split_part(email, '@', 1) from auth.users u where u.id = t.assignee), '-'), ', ' order by id) from public.tasks t
  where list_id = 'c1000000-0000-0000-0000-000000000001') = 'Bins sam, Dishes alex, Sweep -', 'tasks given to people stay theirs, Alex''s too');
select pg_temp.check((select dirty and next_try is null from public.google_copies where user_id = 'c0000000-0000-0000-0000-000000000003'), 'Kit''s Google list is to be synced at once (one way once more, then both ways: see copies.ts)');
select pg_temp.check(not (select bool_or(dirty) from public.google_copies where user_id <> 'c0000000-0000-0000-0000-000000000003' and list_id = 'c1000000-0000-0000-0000-000000000001'), '...nobody else''s, Alex''s included, as Alex could change it and still can');
select pg_temp.check((select array_agg(lists) from pg_temp.woken where what = 'copies') = array[array['c1000000-0000-0000-0000-000000000001'::uuid]], '...and the sync is woken for it');
select pg_temp.check((select count(*) from public.owner_notices where list_id = 'c1000000-0000-0000-0000-000000000001' and user_id = 'c0000000-0000-0000-0000-000000000003'
  and by_user = 'c0000000-0000-0000-0000-000000000001') = 1 and pg_temp.wakes('reminders') = 1, 'Kit is to be told, by Alex, and the function is woken at once');
select pg_temp.check(current_setting('tabandtick.make_owner', true) = '', 'make_owner''s setting is gone once it''s done');
select pg_temp.check((select count(*) from public.assigned_elsewhere('g-o-kit')) = 0, 'Kit is reminded of Sweep now, which Kit can tick off');

-- Kit, the owner, can do what the owner does
select pg_temp.be('kit');
select pg_temp.check(public.can_edit('c1000000-0000-0000-0000-000000000001') and public.is_owner('c1000000-0000-0000-0000-000000000001'), 'Kit can change it, as its owner');
update public.tasks set title = 'Bins out' where id = 't1';
select pg_temp.check((select title from public.tasks where id = 't1') = 'Bins out', 'Kit renames Bins');
update public.tasks set assignee = 'c0000000-0000-0000-0000-000000000003' where id = 't1';
select pg_temp.check((select assignee from public.tasks where id = 't1') = 'c0000000-0000-0000-0000-000000000003', 'Kit can be given a task now');
select public.set_role('c1000000-0000-0000-0000-000000000001', 'sam@owner.example', 'viewer');
select public.set_role('c1000000-0000-0000-0000-000000000001', 'sam@owner.example', 'editor');
select pg_temp.check((select role from public.list_members where email = 'sam@owner.example') = 'editor', 'Kit says who''s which');
select pg_temp.fails($$select public.set_role('c1000000-0000-0000-0000-000000000001', 'kit@owner.example', 'viewer')$$, 'P0002', 'Kit stays the owner (set_role doesn''t change the owner)');
select pg_temp.refused($$delete from public.list_members where email = 'kit@owner.example'$$, 'Kit can''t leave it, as its owner');
select pg_temp.check((select string_agg(email || ' ' || role, ', ') from public.list_people('c1000000-0000-0000-0000-000000000001') where role = 'owner') = 'kit@owner.example owner', 'Kit is shown as the owner');
reset role;

-- Alex, an editor now, can change it, but not hand it over again, nor say who's which, nor delete it
select pg_temp.be('alex');
select pg_temp.check(public.can_edit('c1000000-0000-0000-0000-000000000001') and not public.is_owner('c1000000-0000-0000-0000-000000000001'), 'Alex can still change it, but doesn''t own it');
update public.tasks set status = 'completed', completed = now()::text where id = 't2';
select pg_temp.check((select status from public.tasks where id = 't2') = 'completed', 'Alex ticks Dishes off');
select pg_temp.fails($$select public.make_owner('c1000000-0000-0000-0000-000000000001', 'alex@owner.example')$$, '42501', 'Alex can''t make themself the owner again');
select pg_temp.fails($$select public.make_owner('c1000000-0000-0000-0000-000000000001', 'sam@owner.example')$$, '42501', '...nor make Sam it');
select pg_temp.refused($$select public.set_role('c1000000-0000-0000-0000-000000000001', 'sam@owner.example', 'viewer')$$, '...nor say who''s which');
select pg_temp.refused($$delete from public.lists where id = 'c1000000-0000-0000-0000-000000000001'$$, '...nor delete it');
select pg_temp.refused($$delete from public.list_members where email = 'sam@owner.example'$$, '...nor remove Sam');
reset role;
select pg_temp.check(pg_temp.owner_now() = 'kit' and pg_temp.roles() = 'alex editor, kit owner, pat editor, sam editor', '(all as it was)');

-- ---- Telling Kit (as the server): on Kit's phone and browser, once
select pg_temp.server();
insert into public.reminder_devices (user_id, kind, address, keys, time_zone) values
  ('c0000000-0000-0000-0000-000000000003', 'ios', 'phone-kit', null, 'Europe/London'),
  ('c0000000-0000-0000-0000-000000000003', 'web', 'https://fcm.googleapis.com/kit', '{"p256dh":"p","auth":"a"}', 'Europe/London'),
  ('c0000000-0000-0000-0000-000000000001', 'ios', 'phone-alex', null, 'Europe/London'),
  ('c0000000-0000-0000-0000-000000000002', 'android', 'tok-sam', null, 'Europe/London');
create temp table told as select * from public.claim_owner_notices(20);
select pg_temp.check((select count(*) from told) = 1 and (select list_id || ' ' || list_title || ' ' || by_name || ' ' || by_email from told)
  = 'c1000000-0000-0000-0000-000000000001 Chores Alex Morgan alex@owner.example', 'Kit is told: by Alex, of Chores');
select pg_temp.check((select array_agg(d->>'kind' || ' ' || (d->>'address') order by d->>'kind') from told, jsonb_array_elements(told.devices) d)
  = array['ios phone-kit', 'web https://fcm.googleapis.com/kit'], '...on Kit''s phone and browser, nobody else''s');
select pg_temp.check((select d->'keys'->>'auth' from told, jsonb_array_elements(told.devices) d where d->>'kind' = 'web') = 'a', '...with what the browser''s is encrypted for');
select pg_temp.check(not exists (select 1 from public.owner_notices) and not exists (select 1 from public.claim_owner_notices(20)), 'once: nothing is left to send');

-- Not someone who's turned being told of shared lists off; not one more than ten minutes old;
-- not if they're no longer the owner; and the next ones are looked at, past those
insert into public.reminder_settings (user_id, tell_shared) values ('c0000000-0000-0000-0000-000000000002', false);
reset role;
select pg_temp.be('kit');
select public.make_owner('c1000000-0000-0000-0000-000000000001', 'sam@owner.example');
reset role;
select pg_temp.check(pg_temp.owner_now() = 'sam' and pg_temp.roles() = 'alex editor, kit editor, pat editor, sam owner', 'Kit makes Sam the owner');
select pg_temp.server();
select pg_temp.check(not exists (select 1 from public.claim_owner_notices(20)), 'Sam has turned being told of shared lists off: not told');
select pg_temp.check(not exists (select 1 from public.owner_notices), '...and the notice is gone'); -- (its own statement, to see what the claim deleted)
-- Two more lists, each handed over, the first long ago
reset role;
select pg_temp.be('alex');
insert into public.lists (id, title) values ('c1000000-0000-0000-0000-000000000002', 'Garden'), ('c1000000-0000-0000-0000-000000000003', 'Shed');
insert into public.list_members (list_id, email, notify) values ('c1000000-0000-0000-0000-000000000002', 'kit@owner.example', false), ('c1000000-0000-0000-0000-000000000003', 'kit@owner.example', false);
reset role;
select pg_temp.be('kit');
select pg_temp.check(public.join_lists() = 2, '(Kit joins Garden and Shed)');
reset role;
select pg_temp.be('alex');
select public.make_owner('c1000000-0000-0000-0000-000000000002', 'kit@owner.example');
select public.make_owner('c1000000-0000-0000-0000-000000000003', 'kit@owner.example');
reset role;
update public.owner_notices set created_at = now() - interval '11 minutes' where list_id = 'c1000000-0000-0000-0000-000000000002';
select pg_temp.server();
select pg_temp.check((select string_agg(list_title, ', ') from public.claim_owner_notices(1)) = 'Shed', 'one more than ten minutes old is dropped, and the next is sent');
reset role;
select pg_temp.be('kit');
select public.make_owner('c1000000-0000-0000-0000-000000000003', 'alex@owner.example');
reset role;
select pg_temp.be('alex');
select public.make_owner('c1000000-0000-0000-0000-000000000003', 'kit@owner.example');
reset role;
select pg_temp.check((select count(*) from public.owner_notices where list_id = 'c1000000-0000-0000-0000-000000000003') = 1, 'handed back and forth: one notice for the list, the newest');
select pg_temp.be('kit');
select public.make_owner('c1000000-0000-0000-0000-000000000003', 'alex@owner.example');
reset role;
update public.owner_notices set user_id = 'c0000000-0000-0000-0000-000000000003' where list_id = 'c1000000-0000-0000-0000-000000000003'; -- as if Kit's were still waiting
select pg_temp.server();
select pg_temp.check(not exists (select 1 from public.claim_owner_notices(20)), 'someone no longer the owner isn''t told they are');
select pg_temp.check(not exists (select 1 from public.owner_notices), '...and the notice is gone');

-- Deleting a list deletes its notice
reset role;
select pg_temp.be('alex');
select public.make_owner('c1000000-0000-0000-0000-000000000003', 'kit@owner.example');
reset role;
select pg_temp.be('kit');
delete from public.lists where id = 'c1000000-0000-0000-0000-000000000003';
reset role;
select pg_temp.check(not exists (select 1 from public.owner_notices where list_id = 'c1000000-0000-0000-0000-000000000003') and not exists (select 1 from public.lists where id = 'c1000000-0000-0000-0000-000000000003'),
  'Kit, its owner now, deletes Shed: its notice goes with it');

-- ---- Deleting your account (forget_account, as functions/delete-account does) deletes the
-- lists you own, not the ones you've handed over
select pg_temp.server();
select public.forget_account('c0000000-0000-0000-0000-000000000001');
select pg_temp.check(pg_temp.owner_now() = 'sam' and pg_temp.roles() = 'kit editor, pat editor, sam owner'
  and (select count(*) from public.tasks where list_id = 'c1000000-0000-0000-0000-000000000001') = 3, 'Alex deletes their account: Chores stays, with its tasks, without Alex');
select pg_temp.check((select owner from public.lists where id = 'c1000000-0000-0000-0000-000000000002') = 'c0000000-0000-0000-0000-000000000003', '...and so does Garden, Kit''s now');
select public.forget_account('c0000000-0000-0000-0000-000000000003');
select pg_temp.check(not exists (select 1 from public.lists where id = 'c1000000-0000-0000-0000-000000000002'), 'Kit deletes theirs: Garden, Kit''s, goes, as before');
select public.forget_account('c0000000-0000-0000-0000-000000000002');
select pg_temp.check(not exists (select 1 from public.lists where id = 'c1000000-0000-0000-0000-000000000001'), '...and Sam''s: Chores goes');
reset role;

rollback;
