-- Anyone with the link can join (…_link_access.sql): Alex owns Chores, shared with Sam.
-- Only Alex can turn its link on or off, or choose its role; its people can see the key,
-- nobody else can. Eve joins with the link, as a viewer, then Kit, as an editor; Pat, with
-- no Google sign-in, can't. A wrong key, a link turned off and a list that isn't there all
-- answer the same. Turning it off keeps who joined; on again, it's a new key. Sam, in it
-- already, and Jo, invited, are as they were. The limits: 20 lists a day for each person,
-- 50 people a day for each list, and 100 people in a list.
-- Run against the local database (supabase db start), which it leaves unchanged:
--   docker exec -i supabase_db_tabandtick psql -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null < supabase/tests/link_access.sql
begin;

create function pg_temp.be(who text) returns void language plpgsql as $$
declare id uuid := case who when 'alex' then 'a5000000-0000-0000-0000-000000000001'
                            when 'sam'  then 'a5000000-0000-0000-0000-000000000002'
                            when 'eve'  then 'a5000000-0000-0000-0000-000000000003'
                            when 'kit'  then 'a5000000-0000-0000-0000-000000000004'
                            when 'pat'  then 'a5000000-0000-0000-0000-000000000005'
                            when 'jo'   then 'a5000000-0000-0000-0000-000000000006' end;
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated', 'email', who || '@link.example')::text, true);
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

-- Chores' people: name role, and + for those who joined with the link
create function pg_temp.people() returns text language sql as $$
  select string_agg(split_part(email, '@', 1) || ' ' || role || case when user_id is null then ' (invited)' else '' end || case when via_link then ' +' else '' end, ', ' order by email)
  from public.list_members where list_id = 'a6000000-0000-0000-0000-000000000001';
$$;
create function pg_temp.key_now() returns text language sql as $$
  select key from public.list_links where list_id = 'a6000000-0000-0000-0000-000000000001';
$$;

-- wake_reminders and wake_copies ask the functions through pg_net: not here
create or replace function public.wake_reminders() returns void language sql security definer set search_path = '' as $$ select $$;
create or replace function public.wake_copies(l uuid[]) returns void language sql security definer set search_path = '' as $$ select $$;

grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('a5000000-0000-0000-0000-000000000001', 'alex@link.example', '{"full_name":"Alex"}', 'authenticated', 'authenticated'),
  ('a5000000-0000-0000-0000-000000000002', 'sam@link.example', '{"full_name":"Sam"}', 'authenticated', 'authenticated'),
  ('a5000000-0000-0000-0000-000000000003', 'eve@link.example', '{"full_name":"Eve"}', 'authenticated', 'authenticated'),
  ('a5000000-0000-0000-0000-000000000004', 'kit@link.example', '{"full_name":"Kit"}', 'authenticated', 'authenticated'),
  ('a5000000-0000-0000-0000-000000000005', 'pat@link.example', '{"full_name":"Pat"}', 'authenticated', 'authenticated'),
  ('a5000000-0000-0000-0000-000000000006', 'jo@link.example', '{"full_name":"Jo"}', 'authenticated', 'authenticated');
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('g-l-alex', 'a5000000-0000-0000-0000-000000000001', '{"email":"alex@link.example","email_verified":true}', 'google'),
  ('g-l-sam', 'a5000000-0000-0000-0000-000000000002', '{"email":"sam@link.example","email_verified":true}', 'google'),
  ('g-l-eve', 'a5000000-0000-0000-0000-000000000003', '{"email":"Eve@Link.example","email_verified":true}', 'google'),
  ('g-l-kit', 'a5000000-0000-0000-0000-000000000004', '{"email":"kit@link.example","email_verified":true}', 'google'),
  ('g-l-jo', 'a5000000-0000-0000-0000-000000000006', '{"email":"jo@link.example","email_verified":true}', 'google');
-- Pat has no Google sign-in

-- ---- Who can call what
select pg_temp.check(has_function_privilege('authenticated', 'public.set_link_access(uuid, text)', 'execute')
  and has_function_privilege('authenticated', 'public.join_by_link(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.set_link_access(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.join_by_link(uuid, text)', 'execute'), 'signed-in people can ask (the functions say who may); nobody else can');
select pg_temp.check(has_function_privilege('authenticated', 'public.list_people(uuid)', 'execute') and not has_function_privilege('anon', 'public.list_people(uuid)', 'execute'),
  'list_people is as before');
select pg_temp.check(not has_table_privilege('authenticated', 'public.list_links', 'insert') and not has_table_privilege('authenticated', 'public.list_links', 'update')
  and not has_table_privilege('authenticated', 'public.list_links', 'delete') and not has_table_privilege('anon', 'public.list_links', 'select')
  and has_table_privilege('service_role', 'public.list_links', 'select'), 'links are changed only through set_link_access');
select pg_temp.check(not has_table_privilege('authenticated', 'public.link_joins', 'select') and not has_table_privilege('anon', 'public.link_joins', 'select')
  and has_table_privilege('service_role', 'public.link_joins', 'delete'), 'the record of link joins is the server''s alone (granted to it, as new tables aren''t on the live server)');
select pg_temp.check((select relrowsecurity from pg_class where oid = 'public.list_links'::regclass) and (select relrowsecurity from pg_class where oid = 'public.link_joins'::regclass),
  'with row-level security on');
select pg_temp.check((select count(*) from cron.job where jobname = 'forget-old-link-joins') = 1, 'and it''s deleted after two days');
select pg_temp.check(not has_column_privilege('authenticated', 'public.list_members', 'via_link', 'update'), 'nobody says they joined with the link but join_by_link...');

-- ---- Alex makes Chores, shared with Sam, and invites Jo
select pg_temp.be('alex');
insert into public.lists (id, title) values ('a6000000-0000-0000-0000-000000000001', 'Chores');
insert into public.list_members (list_id, email, notify) values ('a6000000-0000-0000-0000-000000000001', 'sam@link.example', false),
  ('a6000000-0000-0000-0000-000000000001', 'jo@link.example', false);
reset role;
select pg_temp.be('sam');
select pg_temp.check(public.join_lists() = 1, 'Sam joins');
select pg_temp.refused($$insert into public.list_members (list_id, email, via_link) values ('a6000000-0000-0000-0000-000000000001', 'kim@link.example', true)$$,
  '...nor can an invite say so');
reset role;
select pg_temp.check(pg_temp.people() = 'alex owner, jo editor (invited), sam editor' and pg_temp.key_now() is null, '(to start, Restricted: no link to join with)');

-- ---- Only Alex turns it on
select pg_temp.be('sam');
select pg_temp.fails($$select public.set_link_access('a6000000-0000-0000-0000-000000000001', 'editor')$$, '42501', 'Sam, an editor, can''t turn it on');
reset role;
select pg_temp.be('eve');
select pg_temp.fails($$select public.set_link_access('a6000000-0000-0000-0000-000000000001', 'editor')$$, '42501', '...nor can Eve, who isn''t in it');
select pg_temp.fails($$select public.join_by_link('a6000000-0000-0000-0000-000000000001', 'anything-at-all-here-1234')$$, 'PT404', 'with it off, Eve can''t join');
reset role;
select pg_temp.be('alex');
select pg_temp.fails($$select public.set_link_access('a6000000-0000-0000-0000-000000000001', 'owner')$$, '22023', 'Alex can''t let people join as owners');
reset role; -- (still as Alex: the table is the test's)
create temp table first_key as select public.set_link_access('a6000000-0000-0000-0000-000000000001', 'viewer') as key;
grant select on first_key to authenticated;
select pg_temp.be('alex');
select pg_temp.check((select key from first_key) = pg_temp.key_now() and length(pg_temp.key_now()) = 32, 'Alex turns it on, for viewers: it has a key, which Alex is given');
select pg_temp.check((select count(*) from public.list_links) = 1 and (select role from public.list_links) = 'viewer', '...which Alex sees');
select pg_temp.refused($$update public.list_links set role = 'editor'$$, '...but can''t change but through set_link_access');
reset role;
select pg_temp.be('sam');
select pg_temp.check((select key from public.list_links) = (select key from first_key), 'Sam, in it, sees the key too, to copy the link');
reset role;
select pg_temp.be('eve');
select pg_temp.check(not exists (select 1 from public.list_links), 'Eve, not in it, doesn''t');
select pg_temp.check(not exists (select 1 from public.lists) and not exists (select 1 from public.list_people('a6000000-0000-0000-0000-000000000001')),
  '...nor the list, nor its people');

-- ---- The link says nothing of the list before joining: wrong key, list or none, the same
select pg_temp.fails($$select public.join_by_link('a6000000-0000-0000-0000-000000000001', 'not-the-key-0000000000000000000')$$, 'PT404', 'a wrong key: not found');
select pg_temp.fails($$select public.join_by_link('a6000000-0000-0000-0000-000000000099', (select key from first_key))$$, 'PT404', 'the key with another list: not found');
select pg_temp.fails($$select public.join_by_link('a6000000-0000-0000-0000-000000000001', null)$$, 'PT404', 'no key: not found');
reset role;
select pg_temp.check(pg_temp.people() = 'alex owner, jo editor (invited), sam editor', '(nobody joined)');

-- ---- Eve joins with it, as a viewer, by her Google email (however Google writes it)
select pg_temp.be('eve');
select pg_temp.check(public.join_by_link('a6000000-0000-0000-0000-000000000001', (select key from first_key)) = 'viewer', 'Eve joins with the link, as a viewer');
select pg_temp.check((select title from public.lists) = 'Chores' and not public.can_edit('a6000000-0000-0000-0000-000000000001'), '...sees it, and can''t change it');
select pg_temp.check(public.join_by_link('a6000000-0000-0000-0000-000000000001', (select key from first_key)) = 'viewer', 'opening the link again changes nothing');
select pg_temp.check((select string_agg(split_part(email, '@', 1) || ' ' || via_link, ', ' order by email) from public.list_people('a6000000-0000-0000-0000-000000000001'))
  = 'alex false, eve true, jo false, sam false', 'its people are shown with who joined with the link');
reset role;
select pg_temp.check(pg_temp.people() = 'alex owner, eve viewer +, jo editor (invited), sam editor', 'Eve is in it, by her email, joined with the link');
select pg_temp.check((select count(*) from public.google_copies where list_id = 'a6000000-0000-0000-0000-000000000001' and user_id = 'a5000000-0000-0000-0000-000000000003') = 1,
  '...with a Google list of her own to be made, as anyone joining has');
select pg_temp.check(not exists (select 1 from public.share_notices where list_id = 'a6000000-0000-0000-0000-000000000001'), '...and nobody is emailed for it');

-- Sam, in it, and Jo, invited, are as they were; Pat, with no Google sign-in, can't join
select pg_temp.be('sam');
select pg_temp.check(public.join_by_link('a6000000-0000-0000-0000-000000000001', (select key from first_key)) = 'editor', 'Sam opens the link: still an editor');
reset role;
select pg_temp.be('jo');
select pg_temp.check(public.join_by_link('a6000000-0000-0000-0000-000000000001', (select key from first_key)) = 'editor', 'Jo, invited as an editor, opens it: joins as invited');
reset role;
select pg_temp.be('pat');
select pg_temp.fails($$select public.join_by_link('a6000000-0000-0000-0000-000000000001', (select key from first_key))$$, 'PT403', 'Pat, not logged in with Google, can''t');
reset role;
select set_config('request.jwt.claims', '', true);
select pg_temp.fails($$select public.join_by_link('a6000000-0000-0000-0000-000000000001', (select key from first_key))$$, 'PT401', 'nor can anyone not signed in');
select pg_temp.check(pg_temp.people() = 'alex owner, eve viewer +, jo editor, sam editor', '(Jo joined; nobody else)');

-- ---- Alex lets people join as editors: the same key; Kit joins as one
select pg_temp.be('alex');
select pg_temp.check(public.set_link_access('a6000000-0000-0000-0000-000000000001', 'editor') = (select key from first_key), 'Alex changes it to editors: the link stays the same');
reset role;
select pg_temp.be('kit');
select pg_temp.check(public.join_by_link('a6000000-0000-0000-0000-000000000001', (select key from first_key)) = 'editor', 'Kit joins, as an editor');
reset role;
select pg_temp.check(pg_temp.people() = 'alex owner, eve viewer +, jo editor, kit editor +, sam editor', '...and Eve is still a viewer');

-- ---- Off: nobody more joins, and nobody's taken out; on again: a new link
select pg_temp.be('alex');
select pg_temp.check(public.set_link_access('a6000000-0000-0000-0000-000000000001', null) is null, 'Alex turns it off');
reset role;
select pg_temp.check(pg_temp.key_now() is null and pg_temp.people() = 'alex owner, eve viewer +, jo editor, kit editor +, sam editor', '...and everyone who joined with it is still in it');
select pg_temp.be('alex');
delete from public.list_members where list_id = 'a6000000-0000-0000-0000-000000000001' and email = 'kit@link.example';
reset role;
select pg_temp.be('kit');
select pg_temp.fails($$select public.join_by_link('a6000000-0000-0000-0000-000000000001', (select key from first_key))$$, 'PT404', 'Kit, taken out by Alex, can''t join again with the link');
reset role;
select pg_temp.be('alex');
select public.set_link_access('a6000000-0000-0000-0000-000000000001', 'viewer');
reset role;
select pg_temp.check(pg_temp.key_now() is not null and pg_temp.key_now() <> (select key from first_key), 'on again, it has a new key');
create temp table second_key as select pg_temp.key_now() as key;
grant select on second_key to authenticated;
select pg_temp.be('kit');
select pg_temp.fails($$select public.join_by_link('a6000000-0000-0000-0000-000000000001', (select key from first_key))$$, 'PT404', '...so the old link still doesn''t let Kit join');
select pg_temp.check(public.join_by_link('a6000000-0000-0000-0000-000000000001', (select key from second_key)) = 'viewer', '...but the new one does');
reset role;

-- ---- The limits. Each person: 20 lists a day with links.
select pg_temp.be('alex');
insert into public.lists (id, title) select ('a7000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid, 'List ' || n from generate_series(1, 21) n;
select public.set_link_access(x.id, 'editor') from public.lists x where x.title like 'List %';
reset role;
create temp table link_keys as select x.title, k.list_id, k.key from public.lists x join public.list_links k on k.list_id = x.id where x.title like 'List %';
grant select on link_keys to authenticated;
select pg_temp.be('eve');
select public.join_by_link(list_id, key) from link_keys where title not in ('List 1', 'List 21');
reset role;
select pg_temp.check((select count(*) from public.link_joins where user_id = 'a5000000-0000-0000-0000-000000000003') = 20, '(Eve has joined 20 lists with links today: Chores and 19 more)');
select pg_temp.be('eve');
select pg_temp.fails($$select public.join_by_link('a7000000-0000-0000-0000-000000000021', (select key from link_keys where title = 'List 21'))$$,
  'PT429', 'Eve can''t join a 21st today');
reset role;
update public.link_joins set at = at - interval '25 hours' where user_id = 'a5000000-0000-0000-0000-000000000003';
select pg_temp.be('eve');
select pg_temp.check(public.join_by_link('a7000000-0000-0000-0000-000000000021', (select key from link_keys where title = 'List 21')) = 'editor',
  '...but can the next day');
reset role;
-- Each list: 50 people a day with its link
insert into auth.users (id, email, aud, role) select ('a8000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid, 'many' || n || '@link.example', 'authenticated', 'authenticated' from generate_series(1, 99) n;
insert into auth.identities (provider_id, user_id, identity_data, provider)
select 'g-many' || n, ('a8000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid, jsonb_build_object('email', 'many' || n || '@link.example', 'email_verified', true), 'google' from generate_series(1, 99) n;
insert into public.link_joins (list_id, user_id) select 'a7000000-0000-0000-0000-000000000001', ('a8000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid from generate_series(1, 50) n;
select set_config('role', 'authenticated', true), set_config('request.jwt.claims', '{"sub":"a8000000-0000-0000-0000-000000000099","role":"authenticated"}', true);
select pg_temp.fails($$select public.join_by_link('a7000000-0000-0000-0000-000000000001', (select key from link_keys where title = 'List 1'))$$,
  'PT429', 'once 50 people have joined a list with its link today, nobody else can');
reset role;
delete from public.link_joins where list_id = 'a7000000-0000-0000-0000-000000000001';
-- And a list with 100 people, invites included, takes no one more by its link
insert into public.list_members (list_id, email, invited_by, notify)
select 'a7000000-0000-0000-0000-000000000001', 'invited' || n || '@link.example', 'a5000000-0000-0000-0000-000000000001', false from generate_series(1, 99) n;
select pg_temp.check((select count(*) from public.list_members where list_id = 'a7000000-0000-0000-0000-000000000001') = 100, '(List 1 has Alex and 99 invites)');
select set_config('role', 'authenticated', true), set_config('request.jwt.claims', '{"sub":"a8000000-0000-0000-0000-000000000099","role":"authenticated"}', true);
select pg_temp.fails($$select public.join_by_link('a7000000-0000-0000-0000-000000000001', (select key from link_keys where title = 'List 1'))$$,
  'PT409', 'a list with 100 people is full');
reset role;

-- ---- Deleting the list deletes its link, and its record of joins
select pg_temp.be('alex');
delete from public.lists where id = 'a6000000-0000-0000-0000-000000000001';
reset role;
select pg_temp.check(not exists (select 1 from public.list_links where list_id = 'a6000000-0000-0000-0000-000000000001')
  and not exists (select 1 from public.link_joins where list_id = 'a6000000-0000-0000-0000-000000000001'), 'deleting Chores deletes its link, and who joined with it');

rollback;
