-- Muting one shared list (…_mute_lists.sql): Alex shares Chores, Shop and Trip with Sam.
-- Sam mutes Chores: Sam isn't told of tasks given to him there, nor that he's been made its
-- owner, nor reminded on its tasks' days; Shop is as before. Nobody else can see that Sam
-- muted it, nor mute it for him, and Eve, who isn't in it, can't mute it. Unmuting puts it
-- back; leaving Trip forgets Sam muted it, and so does deleting it.
-- Run against the local database (supabase db start), which it leaves unchanged:
--   docker exec -i supabase_db_tabandtick psql -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null < supabase/tests/mute_lists.sql
begin;

create function pg_temp.be(who text) returns void language plpgsql as $$
declare id uuid := case who when 'alex' then 'e0000000-0000-0000-0000-000000000001'
                            when 'sam'  then 'e0000000-0000-0000-0000-000000000002'
                            when 'eve'  then 'e0000000-0000-0000-0000-000000000003' end;
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated', 'email', who || '@mute.example')::text, true);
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

-- A minute on, for claim_assign_notices, which tells each person at most once a minute (the
-- test is one transaction, so now() doesn't move)
create function pg_temp.minute_later() returns void language sql as $$
  update public.assign_notices_sent set sent_at = sent_at - interval '1 minute';
$$;

-- What Sam has muted, as the database has it
create function pg_temp.muted() returns text language sql as $$
  select coalesce(string_agg(l.title, ', ' order by l.title), '') from public.list_mutes x join public.lists l on l.id = x.list_id
  where x.user_id = 'e0000000-0000-0000-0000-000000000002';
$$;

-- wake_reminders and wake_copies ask the functions through pg_net: not here
create or replace function public.wake_reminders() returns void language sql security definer set search_path = '' as $$ select $$;
create or replace function public.wake_copies(l uuid[]) returns void language sql security definer set search_path = '' as $$ select $$;

grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('e0000000-0000-0000-0000-000000000001', 'alex@mute.example', '{"full_name":"Alex"}', 'authenticated', 'authenticated'),
  ('e0000000-0000-0000-0000-000000000002', 'sam@mute.example', '{"full_name":"Sam"}', 'authenticated', 'authenticated'),
  ('e0000000-0000-0000-0000-000000000003', 'eve@mute.example', '{"full_name":"Eve"}', 'authenticated', 'authenticated');
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('g-m-alex', 'e0000000-0000-0000-0000-000000000001', '{"email":"alex@mute.example","email_verified":true}', 'google'),
  ('g-m-sam', 'e0000000-0000-0000-0000-000000000002', '{"email":"sam@mute.example","email_verified":true}', 'google'),
  ('g-m-eve', 'e0000000-0000-0000-0000-000000000003', '{"email":"eve@mute.example","email_verified":true}', 'google');
insert into public.reminder_devices (user_id, kind, address, time_zone) values
  ('e0000000-0000-0000-0000-000000000002', 'android', 'tok-mute-sam', 'Europe/London');

-- ---- Who can do what
select pg_temp.check(has_function_privilege('authenticated', 'public.set_list_muted(uuid, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.set_list_muted(uuid, boolean)', 'execute'), 'signed-in people can mute a list (the function says which); nobody else can');
select pg_temp.check(not has_table_privilege('authenticated', 'public.list_mutes', 'insert') and not has_table_privilege('authenticated', 'public.list_mutes', 'delete')
  and not has_table_privilege('authenticated', 'public.list_mutes', 'update') and not has_table_privilege('anon', 'public.list_mutes', 'select'),
  'mutes are changed only through set_list_muted');
select pg_temp.check(has_table_privilege('service_role', 'public.list_mutes', 'select') and has_table_privilege('service_role', 'public.list_mutes', 'delete'),
  'the server can read them (granted to it, as new tables aren''t on the live server)');
select pg_temp.check((select relrowsecurity from pg_class where oid = 'public.list_mutes'::regclass), 'with row-level security on');
select pg_temp.check(not has_function_privilege('authenticated', 'public.claim_assign_notices(integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.claim_owner_notices(integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.assigned_elsewhere(text)', 'execute')
  and has_function_privilege('service_role', 'public.claim_assign_notices(integer)', 'execute')
  and has_function_privilege('service_role', 'public.claim_owner_notices(integer)', 'execute')
  and has_function_privilege('service_role', 'public.assigned_elsewhere(text)', 'execute'), 'only the server claims notices and asks what not to remind of, as before');

-- ---- Alex shares Chores, Shop and Trip with Sam, who joins all three
select pg_temp.be('alex');
insert into public.lists (id, title) values ('e1000000-0000-0000-0000-000000000001', 'Chores'), ('e1000000-0000-0000-0000-000000000002', 'Shop'),
  ('e1000000-0000-0000-0000-000000000003', 'Trip');
insert into public.tasks (list_id, id, title) values ('e1000000-0000-0000-0000-000000000001', 'c1', 'Bins'), ('e1000000-0000-0000-0000-000000000002', 's1', 'Milk');
insert into public.list_members (list_id, email, notify) values ('e1000000-0000-0000-0000-000000000001', 'sam@mute.example', false),
  ('e1000000-0000-0000-0000-000000000002', 'sam@mute.example', false), ('e1000000-0000-0000-0000-000000000003', 'sam@mute.example', false);
reset role;
select pg_temp.be('sam');
select pg_temp.check(public.join_lists() = 3, 'Sam joins all three');
reset role;
-- Sam's Google lists, as the sync would have them
update public.google_copies set tasklist = 'gl-sam-' || lower((select title from public.lists l where l.id = list_id)), state = 'on', dirty = false, next_try = now() + interval '1 minute'
where user_id = 'e0000000-0000-0000-0000-000000000002';
insert into public.google_copy_tasks (list_id, user_id, task_id, google_id, base) values
  ('e1000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000002', 'c1', 'g-bins', '{}'),
  ('e1000000-0000-0000-0000-000000000002', 'e0000000-0000-0000-0000-000000000002', 's1', 'g-milk', '{}');
select pg_temp.check(not exists (select 1 from public.assigned_elsewhere('g-m-sam')), '(Sam is reminded of Bins and Milk on their days)');

-- ---- Who can mute what
select pg_temp.be('eve');
select pg_temp.fails($$select public.set_list_muted('e1000000-0000-0000-0000-000000000001', true)$$, 'P0002', 'Eve, who isn''t in Chores, can''t mute it');
reset role;
select set_config('request.jwt.claims', '', true);
select pg_temp.fails($$select public.set_list_muted('e1000000-0000-0000-0000-000000000001', true)$$, '42501', 'nor can anyone not signed in');
select pg_temp.be('sam');
select pg_temp.fails($$select public.set_list_muted('e1000000-0000-0000-0000-000000000001', null)$$, '22023', 'Sam must say which: muted or not');
select pg_temp.refused($$insert into public.list_mutes (list_id, user_id) values ('e1000000-0000-0000-0000-000000000002', 'e0000000-0000-0000-0000-000000000001')$$,
  'Sam can''t mute Shop for Alex');
select public.set_list_muted('e1000000-0000-0000-0000-000000000001', true);
select public.set_list_muted('e1000000-0000-0000-0000-000000000001', true);
select pg_temp.check((select count(*) from public.list_mutes) = 1, 'Sam mutes Chores (twice is the same as once), and sees it');
reset role;
select pg_temp.check(pg_temp.muted() = 'Chores', '(Chores alone is muted)');
select pg_temp.be('alex');
select pg_temp.check((select count(*) from public.list_mutes) = 0, 'Alex can''t see that Sam muted it');
select pg_temp.refused($$delete from public.list_mutes$$, '...nor unmute it for him');
reset role;
select pg_temp.check(pg_temp.muted() = 'Chores', '(still muted)');

-- ---- What Sam's sent, Chores muted
select pg_temp.check((select array_agg(x) from public.assigned_elsewhere('g-m-sam') x) = array['g-bins'],
  'Sam isn''t reminded of Bins on its day, or its deadline''s; Milk, in Shop, he is');
select pg_temp.check(not exists (select 1 from public.assigned_elsewhere('g-m-alex')), '...and Alex is reminded of everything, as before');
select pg_temp.be('alex');
update public.tasks set assignee = 'e0000000-0000-0000-0000-000000000002' where id in ('c1', 's1');
reset role;
select pg_temp.check((select count(*) from public.assign_notices where user_id = 'e0000000-0000-0000-0000-000000000002') = 2, '(Alex gives Bins and Milk to Sam)');
create temp table told as select * from public.claim_assign_notices();
select pg_temp.check((select string_agg(address || ' ' || title || ' ' || list_title, ', ') from told) = 'tok-mute-sam Milk Shop',
  'Sam is told of Milk, on his phone, but not of Bins, in Chores');
select pg_temp.check(not exists (select 1 from public.assign_notices), '...and Bins'' notice is gone, not kept for later');
select pg_temp.minute_later();
select pg_temp.check(not exists (select 1 from public.claim_assign_notices()), '...so he isn''t told of it a minute on either');

select pg_temp.be('alex');
select public.make_owner('e1000000-0000-0000-0000-000000000001', 'sam@mute.example');
reset role;
select pg_temp.check((select owner from public.lists where id = 'e1000000-0000-0000-0000-000000000001') = 'e0000000-0000-0000-0000-000000000002'
  and (select count(*) from public.claim_owner_notices()) = 0, 'Alex makes Sam the owner of Chores: Sam owns it, but isn''t told, as he''s muted it');
select pg_temp.check(not exists (select 1 from public.owner_notices), '...and its notice is gone, not kept for later');
select pg_temp.be('sam');
select public.make_owner('e1000000-0000-0000-0000-000000000001', 'alex@mute.example');
reset role;
select pg_temp.be('alex');
select public.make_owner('e1000000-0000-0000-0000-000000000002', 'sam@mute.example');
reset role;
select pg_temp.check((select address || ' ' || list_title from public.claim_owner_notices() c cross join lateral jsonb_to_recordset(c.devices) d (address text)) = 'tok-mute-sam Shop',
  'made the owner of Shop, he''s told, on his phone');
select pg_temp.be('sam');
select public.make_owner('e1000000-0000-0000-0000-000000000002', 'alex@mute.example');
reset role;
delete from public.owner_notices;

-- ---- Unmuting puts it back
select pg_temp.be('sam');
select public.set_list_muted('e1000000-0000-0000-0000-000000000001', false);
select public.set_list_muted('e1000000-0000-0000-0000-000000000001', false);
select pg_temp.check((select count(*) from public.list_mutes) = 0, 'Sam unmutes Chores (twice is the same as once)');
reset role;
select pg_temp.check(not exists (select 1 from public.assigned_elsewhere('g-m-sam')), 'he''s reminded of Bins on its day again');
select pg_temp.be('alex');
update public.tasks set assignee = null where id = 'c1';
update public.tasks set assignee = 'e0000000-0000-0000-0000-000000000002' where id = 'c1';
reset role;
select pg_temp.minute_later();
select pg_temp.check((select title || ' ' || list_title from public.claim_assign_notices()) = 'Bins Chores', '...and told of tasks given to him there');

-- ---- Leaving forgets it; so does deleting the list
select pg_temp.be('sam');
select public.set_list_muted('e1000000-0000-0000-0000-000000000003', true);
select pg_temp.check((select count(*) from public.list_mutes) = 1, 'Sam mutes Trip');
delete from public.list_members where list_id = 'e1000000-0000-0000-0000-000000000003' and user_id = 'e0000000-0000-0000-0000-000000000002';
reset role;
select pg_temp.check(pg_temp.muted() = '', 'Sam leaves Trip: it''s no longer muted');
select pg_temp.be('alex');
insert into public.list_members (list_id, email, notify) values ('e1000000-0000-0000-0000-000000000003', 'sam@mute.example', false);
reset role;
select pg_temp.be('sam');
select pg_temp.check(public.join_lists() = 1, 'invited again, Sam joins again...');
reset role;
select pg_temp.check(pg_temp.muted() = '', '...and it isn''t muted, as he''s new to it again');
select pg_temp.be('sam');
select public.set_list_muted('e1000000-0000-0000-0000-000000000003', true);
reset role;
select pg_temp.be('alex');
delete from public.list_members where list_id = 'e1000000-0000-0000-0000-000000000002' and email = 'sam@mute.example';
reset role;
select pg_temp.check(pg_temp.muted() = 'Trip', 'Alex takes Sam out of Shop: Trip is still muted');
select pg_temp.be('alex');
delete from public.lists where id = 'e1000000-0000-0000-0000-000000000003';
reset role;
select pg_temp.check(pg_temp.muted() = '', 'Alex deletes Trip: Sam''s mute goes with it');

rollback;
