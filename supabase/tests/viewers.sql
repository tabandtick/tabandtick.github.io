-- Viewers (…_viewers.sql): Alex shares Rota with Sam to change and Kit to see. Kit sees
-- it all and changes none of it, nor is given its tasks; only Alex says who's which; the
-- sync takes nothing from Kit's Google list; Kit isn't reminded of its tasks.
-- Run against the local database (supabase db start), which it leaves unchanged:
--   docker exec -i supabase_db_tabandtick psql -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null < supabase/tests/viewers.sql
begin;

create function pg_temp.be(who text) returns void language plpgsql as $$
declare id uuid := case who when 'alex' then 'f0000000-0000-0000-0000-000000000001'
                            when 'sam'  then 'f0000000-0000-0000-0000-000000000002'
                            when 'kit'  then 'f0000000-0000-0000-0000-000000000003'
                            when 'pat'  then 'f0000000-0000-0000-0000-000000000004' end;
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated', 'email', who || '@viewers.example')::text, true);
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

grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('f0000000-0000-0000-0000-000000000001', 'alex@viewers.example', '{"full_name":"Alex"}', 'authenticated', 'authenticated'),
  ('f0000000-0000-0000-0000-000000000002', 'sam@viewers.example', '{"full_name":"Sam"}', 'authenticated', 'authenticated'),
  ('f0000000-0000-0000-0000-000000000003', 'kit@viewers.example', '{"full_name":"Kit"}', 'authenticated', 'authenticated'),
  ('f0000000-0000-0000-0000-000000000004', 'pat@viewers.example', '{"full_name":"Pat"}', 'authenticated', 'authenticated');
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('g-v-sam', 'f0000000-0000-0000-0000-000000000002', '{"email":"sam@viewers.example","email_verified":true}', 'google'),
  ('g-v-kit', 'f0000000-0000-0000-0000-000000000003', '{"email":"kit@viewers.example","email_verified":true}', 'google'),
  ('g-v-pat', 'f0000000-0000-0000-0000-000000000004', '{"email":"pat@viewers.example","email_verified":true}', 'google');

-- Alex makes Rota and shares it: Sam as an editor (as before, without saying), Kit as a viewer
select pg_temp.be('alex');
insert into public.lists (id, title) values ('f1000000-0000-0000-0000-000000000001', 'Rota');
insert into public.tasks (list_id, id, title) values ('f1000000-0000-0000-0000-000000000001', 'r1', 'Bins'), ('f1000000-0000-0000-0000-000000000001', 'r2', 'Dishes');
insert into public.list_members (list_id, email) values ('f1000000-0000-0000-0000-000000000001', 'sam@viewers.example');
insert into public.list_members (list_id, email, role) values ('f1000000-0000-0000-0000-000000000001', 'kit@viewers.example', 'viewer');
select pg_temp.refused($$insert into public.list_members (list_id, email, role) values ('f1000000-0000-0000-0000-000000000001', 'pat@viewers.example', 'owner')$$, 'nobody is invited as an owner');
select pg_temp.refused($$insert into public.list_members (list_id, email, role) values ('f1000000-0000-0000-0000-000000000001', 'pat@viewers.example', 'commenter')$$, 'nor as anything but an editor or a viewer');
select pg_temp.check((select string_agg(email || ' ' || role, ', ' order by email) from public.list_people('f1000000-0000-0000-0000-000000000001'))
  = 'alex@viewers.example owner, kit@viewers.example viewer, sam@viewers.example editor', 'Alex sees who''s which');
reset role;

-- Kit joins, and sees it all
select pg_temp.be('kit');
select pg_temp.check(public.join_lists() = 1, 'Kit joins Rota with the invite');
select pg_temp.check((select count(*) from public.tasks) = 2 and (select count(*) from public.lists) = 1, 'Kit sees the list and its tasks');
select pg_temp.check((select count(*) from public.list_people('f1000000-0000-0000-0000-000000000001')) = 3, 'and its people');
select pg_temp.check((select role from public.list_members where user_id = 'f0000000-0000-0000-0000-000000000003') = 'viewer', 'and that Kit can only view it');
select pg_temp.check(public.live_member('live:f1000000-0000-0000-0000-000000000001'), 'and hears its live channel, as everyone there does (who''s here)');
select pg_temp.check(not public.can_edit('f1000000-0000-0000-0000-000000000001'), 'Kit can''t change it');
-- ...and doesn't
select pg_temp.refused($$insert into public.tasks (list_id, id, title) values ('f1000000-0000-0000-0000-000000000001', 'k1', 'Mine')$$, 'Kit can''t add a task');
select pg_temp.refused($$update public.tasks set title = 'Changed'$$, 'Kit can''t change a task');
select pg_temp.refused($$update public.tasks set status = 'completed', completed = now()::text where id = 'r1'$$, 'Kit can''t tick one off');
select pg_temp.refused($$update public.tasks set deleted_at = now()$$, 'Kit can''t delete one');
select pg_temp.refused($$update public.tasks set position = '1', parent = 'r2' where id = 'r1'$$, 'Kit can''t move one');
select pg_temp.refused($$update public.tasks set assignee = 'f0000000-0000-0000-0000-000000000003' where id = 'r1'$$, 'Kit can''t take one');
select pg_temp.refused($$update public.lists set title = 'Kit''s'$$, 'Kit can''t rename the list');
select pg_temp.refused($$delete from public.lists$$, 'Kit can''t delete the list');
select pg_temp.refused($$insert into public.list_members (list_id, email, role) values ('f1000000-0000-0000-0000-000000000001', 'pat@viewers.example', 'viewer')$$, 'Kit can''t invite anyone');
select pg_temp.refused($$select public.set_role('f1000000-0000-0000-0000-000000000001', 'kit@viewers.example', 'editor')$$, 'Kit can''t make themself an editor');
select pg_temp.refused($$delete from public.list_members where email = 'sam@viewers.example'$$, 'Kit can''t remove Sam');
reset role;
select pg_temp.check((select string_agg(title || ' ' || status, ', ' order by id) from public.tasks where list_id = 'f1000000-0000-0000-0000-000000000001') = 'Bins needsAction, Dishes needsAction'
  and (select title from public.lists where id = 'f1000000-0000-0000-0000-000000000001') = 'Rota', 'Rota is as it was');

-- Sam, an editor, changes it as before, and invites Pat to view it; but can't say who's which
select pg_temp.be('sam');
select pg_temp.check(public.join_lists() = 1, 'Sam joins');
update public.tasks set status = 'completed', completed = now()::text where id = 'r2';
select pg_temp.check((select status from public.tasks where id = 'r2') = 'completed', 'Sam ticks Dishes off');
insert into public.list_members (list_id, email, role) values ('f1000000-0000-0000-0000-000000000001', 'pat@viewers.example', 'viewer');
select pg_temp.check((select role from public.list_members where email = 'pat@viewers.example') = 'viewer', 'Sam invites Pat to view it');
select pg_temp.refused($$select public.set_role('f1000000-0000-0000-0000-000000000001', 'kit@viewers.example', 'editor')$$, 'only the owner says who''s which');
reset role;

-- Who a task can be given to: not a viewer
select pg_temp.be('alex');
select pg_temp.refused($$update public.tasks set assignee = 'f0000000-0000-0000-0000-000000000003' where id = 'r1'$$, 'Alex can''t give Bins to Kit, who can only view it');
update public.tasks set assignee = 'f0000000-0000-0000-0000-000000000002' where id in ('r1', 'r2');
select pg_temp.check((select count(*) from public.tasks where assignee = 'f0000000-0000-0000-0000-000000000002') = 2, 'Alex gives Bins and Dishes (done) to Sam');
reset role;

-- Sam's Google list, and their own times for its tasks and another's (as the sync and the app would have them)
update public.google_copies set tasklist = case user_id when 'f0000000-0000-0000-0000-000000000002' then 'gl-v-sam' when 'f0000000-0000-0000-0000-000000000003' then 'gl-v-kit' else 'gl-v-alex' end,
  dirty = false where list_id = 'f1000000-0000-0000-0000-000000000001';
insert into public.task_reminders (user_id, tasklist, task, at_minute) values
  ('f0000000-0000-0000-0000-000000000002', 'gl-v-sam', 'gs-r1', 600),
  ('f0000000-0000-0000-0000-000000000002', 'gl-v-sams-own', 'gs-own', 600);

-- Alex makes Sam a viewer: their open task goes back to nobody in the same step, and their Google list follows
select pg_temp.be('alex');
select public.set_role('f1000000-0000-0000-0000-000000000001', 'Sam@Viewers.example', 'viewer');
select pg_temp.check((select role from public.list_members where email = 'sam@viewers.example') = 'viewer', 'Alex makes Sam a viewer');
select pg_temp.check((select assignee from public.tasks where id = 'r1') is null, 'Bins, still to do, is nobody''s now');
select pg_temp.check((select assignee from public.tasks where id = 'r2') = 'f0000000-0000-0000-0000-000000000002', 'Dishes, done, still says Sam did it');
reset role;
select pg_temp.check((select dirty from public.google_copies where user_id = 'f0000000-0000-0000-0000-000000000002' and list_id = 'f1000000-0000-0000-0000-000000000001'), 'Sam''s Google list is to be synced, now one way');
select pg_temp.check(not (select bool_or(dirty) from public.google_copies where user_id <> 'f0000000-0000-0000-0000-000000000002' and list_id = 'f1000000-0000-0000-0000-000000000001'), 'nobody else''s');
select pg_temp.check((select string_agg(task, ',') from public.task_reminders where user_id = 'f0000000-0000-0000-0000-000000000002') = 'gs-own', 'their own time for Bins goes, but not one for a task of their own');
select pg_temp.be('sam');
select pg_temp.refused($$update public.tasks set title = 'Changed'$$, 'and Sam can''t change it now');
select pg_temp.refused($$insert into public.list_members (list_id, email) values ('f1000000-0000-0000-0000-000000000001', 'eve@viewers.example')$$, 'nor invite anyone');
reset role;

-- ...and an editor again
select pg_temp.be('alex');
select public.set_role('f1000000-0000-0000-0000-000000000001', 'sam@viewers.example', 'editor');
reset role;
select pg_temp.be('sam');
update public.tasks set title = 'Bins out' where id = 'r1';
select pg_temp.check((select title from public.tasks where id = 'r1') = 'Bins out', 'made an editor again, Sam can change it');
reset role;

-- What can't be done
select pg_temp.be('alex');
select pg_temp.fails($$select public.set_role('f1000000-0000-0000-0000-000000000001', 'alex@viewers.example', 'viewer')$$, 'P0002', 'the owner is the owner');
select pg_temp.fails($$select public.set_role('f1000000-0000-0000-0000-000000000001', 'sam@viewers.example', 'owner')$$, '22023', 'nobody else is made one');
select pg_temp.fails($$select public.set_role('f1000000-0000-0000-0000-000000000001', 'nobody@viewers.example', 'viewer')$$, 'P0002', 'someone not in it isn''t');
select public.set_role('f1000000-0000-0000-0000-000000000001', 'pat@viewers.example', 'editor');
select pg_temp.check((select role from public.list_members where email = 'pat@viewers.example') = 'editor', 'Pat, invited but not joined yet, is made an editor before joining');
reset role;

-- ---- The sync (as the server): nothing is taken from a viewer's Google list
select set_config('request.jwt.claims', '', true);
select pg_temp.fails($$select * from public.apply_copy_changes('f1000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000003', '[{"id":"r1","title":"Kit''s change","position":"5"}]')$$,
  'PT403', 'the sync can''t save a change from Kit''s Google list (it starts again, one way)');
select pg_temp.fails($$select public.rename_from_copy('f1000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000003', 'Kit''s')$$,
  'PT403', 'nor their name for it');
select pg_temp.check((select count(*) from public.apply_copy_changes('f1000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000002', '[{"id":"r1","title":"Bins out tonight","position":"5"}]')) = 1,
  'it saves one from Sam''s, an editor''s, as before');
select pg_temp.check((select title from public.tasks where id = 'r1') = 'Bins out tonight', '...which has it');
select public.rename_from_copy('f1000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000002', 'Rota for all');
select pg_temp.check((select title from public.lists where id = 'f1000000-0000-0000-0000-000000000001') = 'Rota for all', '...and their name for it');
select pg_temp.check(not has_function_privilege('authenticated', 'public.apply_copy_changes(uuid, uuid, jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public.rename_from_copy(uuid, uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.assigned_elsewhere(text)', 'execute')
  and has_function_privilege('service_role', 'public.assigned_elsewhere(text)', 'execute'), 'and those are still the server''s alone');

-- ---- Reminders: Kit isn't reminded of Rota's tasks, which they can't tick off; Sam is
insert into public.google_copy_tasks (list_id, user_id, task_id, google_id, base) values
  ('f1000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000003', 'r1', 'gk-r1', '{}'),
  ('f1000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000002', 'r1', 'gs-r1', '{}');
select pg_temp.check((select array_agg(x) from public.assigned_elsewhere('g-v-kit') x) = array['gk-r1'], 'Kit isn''t reminded of Bins');
select pg_temp.check((select count(*) from public.assigned_elsewhere('g-v-sam')) = 0, 'Sam is');
select pg_temp.be('alex');
select public.set_role('f1000000-0000-0000-0000-000000000001', 'kit@viewers.example', 'editor');
reset role;
select pg_temp.check((select count(*) from public.assigned_elsewhere('g-v-kit')) = 0, 'made an editor, Kit is too');

-- ---- Leaving still works for a viewer
select pg_temp.be('alex');
select public.set_role('f1000000-0000-0000-0000-000000000001', 'kit@viewers.example', 'viewer');
reset role;
select pg_temp.be('kit');
delete from public.list_members where user_id = 'f0000000-0000-0000-0000-000000000003';
select pg_temp.check((select count(*) from public.tasks) = 0, 'Kit leaves, and sees nothing of it');
reset role;
select pg_temp.check((select count(*) from public.google_copies_to_remove where tasklist = 'gl-v-kit') = 1, '...and their Google list is deleted at the next sync');

rollback;
