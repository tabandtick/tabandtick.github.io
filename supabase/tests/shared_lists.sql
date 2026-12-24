-- Who can see and change shared lists: Alex makes one and invites Sam; Sam joins;
-- Eve, a stranger, must see and change nothing, and can't claim Sam's invite.
-- Run against the local database (supabase db start), which it leaves unchanged:
--   docker exec -i supabase_db_tabandtick psql -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null < supabase/tests/shared_lists.sql
begin;

create function pg_temp.be(who text) returns void language plpgsql as $$
declare id uuid := case who when 'alex' then 'a0000000-0000-0000-0000-000000000001'
                            when 'sam'  then 'a0000000-0000-0000-0000-000000000002'
                            when 'eve'  then 'a0000000-0000-0000-0000-000000000003'
                            when 'kit'  then 'a0000000-0000-0000-0000-000000000006'
                            when 'ola'  then 'a0000000-0000-0000-0000-000000000007' end;
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated', 'email', who || '@example.com')::text, true);
end $$;

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAILED: %', what; end if;
  raise notice 'ok: %', what;
end $$;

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

-- A minute on, for claim_assign_notices, which tells each person at most once a minute (the
-- test is one transaction, so now() doesn't move)
create function pg_temp.minute_later() returns void language sql as $$
  update public.assign_notices_sent set sent_at = sent_at - interval '1 minute';
$$;

grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('a0000000-0000-0000-0000-000000000001', 'alex@example.com', '{"full_name":"Alex","avatar_url":"https://x/alex.png"}', 'authenticated', 'authenticated'),
  ('a0000000-0000-0000-0000-000000000002', 'sam@example.com',  '{"full_name":"Sam"}', 'authenticated', 'authenticated'),
  ('a0000000-0000-0000-0000-000000000003', 'eve@example.com',  '{"full_name":"Eve"}', 'authenticated', 'authenticated');
-- Sam and Eve signed in with Google. Eve's Google account says sam@example.com but
-- unverified, and Eve has an email sign-in with sam@example.com too: neither counts.
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('g-sam', 'a0000000-0000-0000-0000-000000000002', '{"email":"Sam@Example.com","email_verified":true}', 'google'),
  ('g-eve', 'a0000000-0000-0000-0000-000000000003', '{"email":"sam@example.com","email_verified":false}', 'google'),
  ('e-eve', 'a0000000-0000-0000-0000-000000000003', '{"email":"sam@example.com","email_verified":true}', 'email');

-- Alex makes a list, adds a task, invites Sam
select pg_temp.be('alex');
insert into public.lists (id, title) values ('b0000000-0000-0000-0000-000000000001', 'Shopping');
insert into public.tasks (list_id, id, title) values ('b0000000-0000-0000-0000-000000000001', 't1', 'Milk');
insert into public.list_members (list_id, email) values ('b0000000-0000-0000-0000-000000000001', 'sam@example.com');
select pg_temp.check((select count(*) from public.list_people('b0000000-0000-0000-0000-000000000001')) = 2, 'Alex sees two people');
select pg_temp.check((select role from public.list_members where email = 'alex@example.com') = 'owner', 'Alex is the owner');
select pg_temp.refused($$insert into public.lists (title, owner) values ('Fake', 'a0000000-0000-0000-0000-000000000002')$$, 'nobody makes a list for someone else');
reset role;

-- Eve can't see it, join it, change it, or claim Sam's invite
select pg_temp.be('eve');
select pg_temp.check(public.join_lists() = 0, 'Eve joins nothing with an unverified or non-Google email');
select pg_temp.check((select count(*) from public.lists) = 0, 'Eve sees no lists');
select pg_temp.check((select count(*) from public.tasks) = 0, 'Eve sees no tasks');
select pg_temp.check((select count(*) from public.list_members) = 0, 'Eve sees no members');
select pg_temp.check((select count(*) from public.list_people('b0000000-0000-0000-0000-000000000001')) = 0, 'Eve sees no people');
select pg_temp.check(not public.is_member('b0000000-0000-0000-0000-000000000001'), 'Eve isn''t a member');
select pg_temp.refused($$insert into public.tasks (list_id, id, title) values ('b0000000-0000-0000-0000-000000000001', 'e1', 'Spam')$$, 'Eve can''t add a task');
select pg_temp.refused($$update public.tasks set title = 'Hacked'$$, 'Eve can''t change a task');
select pg_temp.refused($$update public.lists set title = 'Hacked'$$, 'Eve can''t rename the list');
select pg_temp.refused($$delete from public.lists$$, 'Eve can''t delete the list');
select pg_temp.refused($$insert into public.list_members (list_id, email) values ('b0000000-0000-0000-0000-000000000001', 'eve@example.com')$$, 'Eve can''t invite herself');
select pg_temp.refused($$update public.list_members set user_id = 'a0000000-0000-0000-0000-000000000003'$$, 'Eve can''t take an invite');
select pg_temp.refused($$delete from public.list_members$$, 'Eve can''t remove anyone');
reset role;
select pg_temp.check((select title from public.tasks where id = 't1') = 'Milk', 'the task is unchanged');

-- Sam joins, and can then see and change it, but not delete it or remove Alex
select pg_temp.be('sam');
select pg_temp.check((select count(*) from public.tasks) = 0, 'Sam sees nothing before joining');
select pg_temp.check(public.join_lists() = 1, 'Sam joins the list with a verified Google email');
select pg_temp.check((select count(*) from public.tasks) = 1, 'Sam sees the task');
update public.tasks set status = 'completed' where id = 't1';
select pg_temp.check((select updated_by from public.tasks where id = 't1') = 'a0000000-0000-0000-0000-000000000002', 'the server records that Sam changed it');
update public.tasks set deadline = '2028-02-29' where id = 't1';
select pg_temp.check((select deadline from public.tasks where id = 't1') = '2028-02-29', 'Sam gives it a deadline');
select pg_temp.refused($$update public.tasks set deadline = 'infinity'$$, 'a deadline is a day Google would have');
select pg_temp.refused($$update public.tasks set updated_by = 'a0000000-0000-0000-0000-000000000001'$$, 'Sam can''t say Alex changed it');
select pg_temp.refused($$update public.tasks set list_id = gen_random_uuid()$$, 'Sam can''t move a task out of the list''s rules');
select pg_temp.refused($$delete from public.tasks$$, 'tasks are marked deleted, not removed');
select pg_temp.refused($$delete from public.lists$$, 'Sam can''t delete Alex''s list');
select pg_temp.refused($$delete from public.list_members where role = 'owner'$$, 'Sam can''t remove Alex');
select pg_temp.refused($$insert into public.list_members (list_id, email, role) values ('b0000000-0000-0000-0000-000000000001', 'eve@example.com', 'owner')$$, 'Sam can''t make an owner');
insert into public.list_members (list_id, email) values ('b0000000-0000-0000-0000-000000000001', 'pat@example.com');
select pg_temp.check((select count(*) from public.list_people('b0000000-0000-0000-0000-000000000001')) = 3, 'Sam invites Pat');
select pg_temp.check((select name from public.list_people('b0000000-0000-0000-0000-000000000001') where email = 'alex@example.com') = 'Alex', 'Sam sees Alex''s name');
delete from public.list_members where email = 'sam@example.com';
select pg_temp.check((select count(*) from public.tasks) = 0, 'Sam leaves, and sees nothing again');
reset role;

-- Alex removes Pat's invite, and deletes the list
select pg_temp.be('alex');
delete from public.list_members where email = 'pat@example.com';
select pg_temp.check((select count(*) from public.list_members) = 1, 'Alex removes Pat');
delete from public.lists;
reset role;
select pg_temp.check((select count(*) from public.tasks) = 0, 'deleting the list deletes its tasks');

-- ---- Copies in Google Tasks (see …_google_copies.sql)
-- Alex shares a Google list; Sam joins and gets a copy; Eve sees none of it.
select pg_temp.be('alex');
create temp table g as select public.share_list('Groceries', 'gl-alex') as id;
grant select on g to authenticated;
select pg_temp.check((select count(*) from public.google_copies c join g on c.list_id = g.id where c.tasklist = 'gl-alex') = 1, 'sharing a Google list makes it Alex''s copy');
select pg_temp.check(public.share_list('Groceries', 'gl-alex') = (select id from g), 'sharing it again gives the same list');
select pg_temp.refused($$update public.google_copies set tasklist = 'other'$$, 'Alex can''t change a copy directly');
select pg_temp.refused($$insert into public.google_copy_tasks (list_id, user_id, task_id, base) select id, 'a0000000-0000-0000-0000-000000000001', 'x', '{}' from g$$, 'Alex can''t add copy tasks');
select pg_temp.refused($$select public.copies_key()$$, 'Alex can''t read the sync''s key');
select pg_temp.refused($$select * from public.claim_copies()$$, 'Alex can''t claim copies');
select pg_temp.refused($$select * from public.apply_copy_changes((select id from g), 'a0000000-0000-0000-0000-000000000002', '[{"id":"z","title":"Fake"}]')$$, 'Alex can''t make changes as Sam');
insert into public.list_members (list_id, email) select id, 'sam@example.com' from g;
reset role;

select pg_temp.be('sam');
select pg_temp.check(public.join_lists() = 1, 'Sam joins Groceries');
select pg_temp.check((select count(*) from public.google_copies) = 1, 'Sam sees only his own copy');
select pg_temp.check((select tasklist from public.google_copies) is null, 'Sam''s copy is made at the next sync');
reset role;

select pg_temp.be('eve');
select pg_temp.check((select count(*) from public.google_copies) = 0, 'Eve sees no copies');
select pg_temp.check((select count(*) from public.google_copy_tasks) = 0, 'Eve sees no copy tasks');
reset role;

-- ---- Live channels (see …_live_channels.sql): only a list's people hear or speak on its
-- channel. (tests/shared.test.mjs tries it through Realtime itself.)
select pg_temp.check((select count(*) from pg_policies where schemaname = 'realtime' and tablename = 'messages'
  and coalesce(qual, with_check) like '%live_member(realtime.topic())%') = 2, 'Realtime asks live_member who may hear and speak');
select pg_temp.be('alex');
select pg_temp.check(public.live_member('live:' || (select id from g)), 'Alex may use Groceries'' channel');
reset role;
select pg_temp.be('sam');
select pg_temp.check(public.live_member('live:' || (select id from g)), 'so may Sam, who joined it');
select pg_temp.check(not public.live_member('list:' || (select id from g)), 'but only its live channel');
select pg_temp.check(not public.live_member('live:' || (select id from g) || 'x'), 'not one named a little differently');
select pg_temp.check(not public.live_member('live:not-a-list'), 'nor one that isn''t a list');
select pg_temp.check(not public.live_member(null), 'nor none');
reset role;
select pg_temp.be('eve');
select pg_temp.check(not public.live_member('live:' || (select id from g)), 'Eve may not');
reset role;
select 'live:' || id as groceries from g \gset
grant execute on function pg_temp.refused(text, text) to anon;
select set_config('role', 'anon', true);
select pg_temp.refused('select public.live_member(' || quote_literal(:'groceries') || ')', 'nor may anyone not signed in');
reset role;

-- The sync applies a change from Sam's Google list: recorded as Sam's, and the other
-- copies (only) are behind. The server has no user.
select set_config('request.jwt.claims', '', true);
update public.google_copies set dirty = false, tasklist = case when user_id = 'a0000000-0000-0000-0000-000000000002' then 'gl-sam' else tasklist end;
select pg_temp.check((select count(*) from public.apply_copy_changes((select id from g), 'a0000000-0000-0000-0000-000000000002', '[{"id":"g1","title":"Eggs","position":"5"}]')) = 1, 'the sync saves a change');
select pg_temp.check((select updated_by from public.tasks where id = 'g1') = 'a0000000-0000-0000-0000-000000000002', 'it''s recorded as Sam''s');
select pg_temp.check((select dirty from public.google_copies where user_id = 'a0000000-0000-0000-0000-000000000001' and list_id = (select id from g)), 'Alex''s copy is behind');
select pg_temp.check(not (select dirty from public.google_copies where user_id = 'a0000000-0000-0000-0000-000000000002' and list_id = (select id from g)), 'Sam''s isn''t, as it came from there');

-- Nobody signed in can say who changed a task
select pg_temp.be('sam');
select set_config('tabandtick.by', 'a0000000-0000-0000-0000-000000000001', false);
update public.tasks set title = 'Brown eggs' where id = 'g1';
select pg_temp.check((select updated_by from public.tasks where id = 'g1') = 'a0000000-0000-0000-0000-000000000002', 'Sam can''t say Alex changed it');
select set_config('tabandtick.by', '', false);
-- Sam leaves: his Google list is deleted at the next sync
delete from public.list_members where user_id = 'a0000000-0000-0000-0000-000000000002' and list_id = (select id from g);
reset role;
select pg_temp.check((select count(*) from public.google_copies_to_remove where tasklist = 'gl-sam') = 1, 'Sam leaving deletes his Google list');

-- Alex deleted his copy in Google, and adds it back
update public.google_copies set wanted = false, tasklist = null where user_id = 'a0000000-0000-0000-0000-000000000001' and list_id = (select id from g);
select pg_temp.be('alex');
select public.add_back((select id from g));
select pg_temp.check((select wanted and tasklist is null from public.google_copies where list_id = (select id from g)), 'Alex adds it back');
reset role;
update public.google_copies set tasklist = 'gl-alex-2' where list_id = (select id from g);

-- Alex deletes the list: his Google list goes too
select pg_temp.be('alex');
delete from public.lists where id = (select id from g);
reset role;
select pg_temp.check((select count(*) from public.google_copies_to_remove where tasklist = 'gl-alex-2') = 1, 'deleting the list deletes the owner''s Google list');
select pg_temp.check((select count(*) from public.google_copies where list_id = (select id from g)) = 0, 'and its copies');

-- ---- The order of your lists (see …_list_orders.sql): kept and seen only by whose it is
reset role;
select pg_temp.be('sam');
select pg_temp.check(public.set_list_order(array['gl-b', 'gl-a']) is not null, 'Sam keeps the order of his lists');
select pg_temp.check((select list_ids from public.list_orders) = array['gl-b', 'gl-a'], 'and sees it');
select pg_temp.check(public.set_list_order(array['gl-a', 'gl-b']) > now(), 'a new order is kept at a later time');
select pg_temp.check((select count(*) from public.list_orders) = 1 and (select list_ids from public.list_orders) = array['gl-a', 'gl-b'], 'and replaces the last');
select pg_temp.refused($$insert into public.list_orders (user_id, list_ids) values ('a0000000-0000-0000-0000-000000000003', array['x'])$$, 'nobody writes one any other way');
select pg_temp.refused($$update public.list_orders set list_ids = array['x'] where true$$, 'nor changes one');
select pg_temp.refused($$select public.set_list_order(array_fill('x'::text, array[2001]))$$, 'an order of too many lists is refused');
reset role;
select pg_temp.be('eve');
select pg_temp.check((select count(*) from public.list_orders) = 0, 'Eve sees nobody else''s order');
select pg_temp.check(public.set_list_order(array['gl-e']) is not null, 'and keeps her own');
reset role;
select pg_temp.check((select list_ids from public.list_orders where user_id = 'a0000000-0000-0000-0000-000000000002') = array['gl-a', 'gl-b'], 'which leaves Sam''s as it was');

-- ---- Siri keys (see …_voice_keys.sql): made only for someone whose Google sign-in the
-- server keeps, seen and removed only by their owner, and their hashes by nobody
reset role;
select pg_temp.be('sam');
select pg_temp.refused($$select public.make_voice_key('gl-sam')$$, 'no key without a Google sign-in to add tasks with');
reset role;
insert into public.google_tokens (google_sub, refresh_token) values ('g-sam', 'sealed');
select pg_temp.be('sam');
select pg_temp.check((public.make_voice_key('gl-sam', 'iPhone app') ->> 'key') ~ '^tt_[0-9a-f]{48}$', 'Sam makes a key, given once');
select pg_temp.check((select count(*) from public.voice_keys) = 1 and (select tasklist || ' ' || label from public.voice_keys) = 'gl-sam iPhone app', 'Sam sees it, the list it adds to, and where it''s used');
select pg_temp.refused($$select hash from public.voice_keys$$, 'but not its hash');
update public.voice_keys set tasklist = 'gl-sam-2' where id is not null;
select pg_temp.check((select tasklist from public.voice_keys) = 'gl-sam-2', 'Sam changes the list it adds to');
select pg_temp.refused($$update public.voice_keys set hash = 'x' where id is not null$$, 'but not its hash');
select pg_temp.refused($$insert into public.voice_keys (user_id, hash) values ('a0000000-0000-0000-0000-000000000002', 'x')$$, 'nor makes one any other way');
-- The app's own key (…_app_keys.sql) also lets the home-screen widget read a list; a
-- shortcut's key can't be made into one
select pg_temp.check((select app from public.voice_keys) = false, 'a key for the shortcut only adds tasks');
select pg_temp.refused($$update public.voice_keys set app = true where id is not null$$, 'and can''t be made to read them');
select pg_temp.check((public.make_voice_key(null, 'Android app', true) ->> 'key') ~ '^tt_[0-9a-f]{48}$', 'the app makes its own key');
select pg_temp.check((select count(*) from public.voice_keys where app) = 1, 'which is an app''s');
delete from public.voice_keys where app;
reset role;
select pg_temp.check((select hash from public.voice_keys where user_id = 'a0000000-0000-0000-0000-000000000002') ~ '^[0-9a-f]{64}$', 'only its hash is kept');
select pg_temp.be('eve');
select pg_temp.check((select count(*) from public.voice_keys) = 0, 'Eve can''t see Sam''s key');
select pg_temp.refused($$update public.voice_keys set tasklist = 'eve' where id is not null$$, 'nor change it');
select pg_temp.refused($$delete from public.voice_keys where id is not null$$, 'nor remove it');
reset role;
select set_config('role', 'anon', true);
select pg_temp.refused($$select public.make_voice_key(null)$$, 'nobody not signed in makes a key');
reset role;
select pg_temp.be('sam');
delete from public.voice_keys where id is not null;
select pg_temp.check((select count(*) from public.voice_keys) = 0, 'Sam removes it');
reset role;

-- ---- Assigning a task (…_assignees.sql): to someone in the list only; they're told, and
-- only they're reminded of it; leaving gives their tasks back; Google isn't asked to sync.
reset role;
delete from public.reminder_devices;
delete from public.reminder_settings;
select pg_temp.be('alex');
insert into public.lists (id, title) values ('c0000000-0000-0000-0000-000000000001', 'Chores');
insert into public.tasks (list_id, id, title) values ('c0000000-0000-0000-0000-000000000001', 'a1', 'Wash up');
insert into public.list_members (list_id, email) values ('c0000000-0000-0000-0000-000000000001', 'sam@example.com');
reset role;
select pg_temp.be('sam');
select pg_temp.check(public.join_lists() = 1, 'Sam joins Chores');
reset role;
update public.google_copies set dirty = false where list_id = 'c0000000-0000-0000-0000-000000000001';
insert into public.reminder_devices (user_id, kind, address, time_zone) values
  ('a0000000-0000-0000-0000-000000000002', 'android', 'tok-sam', 'Europe/London'),
  ('a0000000-0000-0000-0000-000000000001', 'web', 'https://fcm.googleapis.com/alex', 'Europe/London');

select pg_temp.be('alex');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'a1';
select pg_temp.check((select assignee from public.tasks where id = 'a1') = 'a0000000-0000-0000-0000-000000000002', 'Alex gives Wash up to Sam');
select pg_temp.refused($$update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000003' where id = 'a1'$$, 'but can''t give it to Eve, who isn''t in the list');
reset role;
select pg_temp.check(not (select bool_or(dirty) from public.google_copies where list_id = 'c0000000-0000-0000-0000-000000000001'), 'Google''s copies aren''t behind for that');
select pg_temp.check((select count(*) from public.assign_notices where user_id = 'a0000000-0000-0000-0000-000000000002' and by_user = 'a0000000-0000-0000-0000-000000000001') = 1, 'Sam is to be told');
create temp table told as select * from public.claim_assign_notices();
select pg_temp.check((select count(*) from told) = 1 and (select address || ' ' || title || ' ' || list_title || ' ' || by_name || ' ' || list || ' ' || task from told)
  = 'tok-sam Wash up Chores Alex cloud:c0000000-0000-0000-0000-000000000001 a1', 'on his phone: the task, the list, by Alex, opening it as Sam''s page knows it');
select pg_temp.check((select count(*) from public.claim_assign_notices()) = 0, 'once');
select pg_temp.check(not exists (select 1 from public.assign_notices), '...as its notice is gone');

select pg_temp.be('eve');
select pg_temp.refused($$update public.tasks set assignee = null where id = 'a1'$$, 'Eve can''t take it off him');
reset role;
-- Once Sam's Google list has it, the notice opens it there
update public.google_copies set tasklist = 'gl-sam-chores', state = 'on' where list_id = 'c0000000-0000-0000-0000-000000000001' and user_id = 'a0000000-0000-0000-0000-000000000002';
insert into public.google_copy_tasks (list_id, user_id, task_id, google_id, base) values ('c0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'a1', 'g-a1', '{}');
select pg_temp.be('alex');
update public.tasks set assignee = null where id = 'a1';
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'a1';
reset role;
select pg_temp.minute_later();
select pg_temp.check((select list || ' ' || task from public.claim_assign_notices()) = 'gl-sam-chores g-a1', 'with his Google list made, it opens there');
-- Given back before it's sent: not sent. Turned off being told: not sent; turned off
-- reminders alone: sent (…_assign_notices_switch.sql: each has a switch of its own).
select pg_temp.minute_later();
select pg_temp.be('alex');
update public.tasks set assignee = null where id = 'a1';
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'a1';
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000001' where id = 'a1';
reset role;
select pg_temp.check(not exists (select 1 from public.assign_notices), 'given to Alex himself before it''s sent: Sam''s notice goes at once');
select pg_temp.check((select count(*) from public.claim_assign_notices()) = 0, '...and nobody is told');
insert into public.reminder_settings (user_id, turned_on, tell_assigned) values ('a0000000-0000-0000-0000-000000000002', true, false);
select pg_temp.be('alex');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'a1';
reset role;
select pg_temp.check((select count(*) from public.claim_assign_notices()) = 0, 'Sam has turned off being told when he''s given a task: not told, though his reminders are on');
select pg_temp.check((select count(*) from public.assign_notices) = 0, 'and the notice is gone');
update public.reminder_settings set turned_on = false, tell_assigned = true where user_id = 'a0000000-0000-0000-0000-000000000002';
select pg_temp.minute_later();
select pg_temp.be('alex');
update public.tasks set assignee = null where id = 'a1';
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'a1';
reset role;
select pg_temp.check((select address || ' ' || title from public.claim_assign_notices()) = 'tok-sam Wash up', 'Sam has turned reminders off but not being told: told, on his phone');
update public.reminder_settings set turned_on = false, tell_assigned = false where user_id = 'a0000000-0000-0000-0000-000000000002';
select pg_temp.minute_later();
select pg_temp.be('alex');
update public.tasks set assignee = null where id = 'a1';
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'a1';
reset role;
select pg_temp.check((select count(*) from public.claim_assign_notices()) = 0, 'both off: not told');
select pg_temp.check((select count(*) from public.reminder_devices where user_id = 'a0000000-0000-0000-0000-000000000002') = 1, '...and his phone is still kept, for when either is on again');
-- Sam takes one himself, and isn't told of his own doing
select pg_temp.be('alex');
update public.tasks set assignee = null where id = 'a1';
reset role;
delete from public.reminder_settings;
select pg_temp.be('sam');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'a1';
select pg_temp.check((select count(*) from public.tasks where id = 'a1' and assignee = 'a0000000-0000-0000-0000-000000000002') = 1, 'Sam can see it''s his');
reset role;
select pg_temp.check((select count(*) from public.assign_notices) = 0, 'nobody is told of what they did themselves');

-- ---- Not a flood (…_assign_notice_limits.sql): tasks given together go as one push, and
-- wake the function once; nobody is told more than once a minute; a task given on before
-- its notice went takes the notice with it; a notice that can't go anywhere doesn't stop
-- the next; and someone can't leave just as they're given a task and keep it.
-- (wake_reminders asks the function through pg_net: here the asking is counted instead)
create temp table woken (at timestamptz);
create or replace function public.wake_reminders() returns void language sql security definer set search_path = '' as $$
  insert into pg_temp.woken values (now());
$$;
select pg_temp.minute_later();
select pg_temp.be('alex');
insert into public.tasks (list_id, id, title) select 'c0000000-0000-0000-0000-000000000001', 'm' || i, 'Chore ' || i from generate_series(1, 5) i;
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where list_id = 'c0000000-0000-0000-0000-000000000001' and id like 'm_';
reset role;
select pg_temp.check((select count(*) from public.assign_notices where user_id = 'a0000000-0000-0000-0000-000000000002') = 5
  and (select count(*) from pg_temp.woken) = 1, 'Alex gives Sam five chores in one go: five notices, and the function is woken once');
create temp table together as select * from public.claim_assign_notices();
select pg_temp.check((select count(*) from together) = 1 and (select tasks from together) = 5 and (select title from together) like 'Chore _'
  and (select 'Chore ' || substr(task_id, 2) from together) = (select title from together)
  and (select address || ' ' || by_name || ' ' || list from together) = 'tok-sam Alex gl-sam-chores', '...but one push on Sam''s phone, for all five');

select pg_temp.be('alex');
update public.tasks set assignee = null where id = 'm1';
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'm1';
update public.tasks set assignee = null where id = 'm1';
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'm1';
reset role;
select pg_temp.check((select count(*) from public.assign_notices) = 1 and (select count(*) from pg_temp.woken) = 1,
  'Chore 1 given back and forth: one notice, and the function isn''t woken again, as Sam was told just now');
select pg_temp.check(not exists (select 1 from public.claim_assign_notices()), '...nor is Sam told again within the minute');
select pg_temp.minute_later();
select pg_temp.check((select tasks || ' ' || title from public.claim_assign_notices()) = '1 Chore 1', 'a minute on, he''s told of it, once');

-- Kit joins Chores, with no phone or browser that takes reminders
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('a0000000-0000-0000-0000-000000000006', 'kit@example.com', '{"full_name":"Kit"}', 'authenticated', 'authenticated');
insert into public.list_members (list_id, email, user_id) values ('c0000000-0000-0000-0000-000000000001', 'kit@example.com', 'a0000000-0000-0000-0000-000000000006');
select pg_temp.check((select xmax::text from public.list_members where list_id = 'c0000000-0000-0000-0000-000000000001'
  and user_id = 'a0000000-0000-0000-0000-000000000006') = '0', 'Kit joins Chores');
select pg_temp.minute_later();
select pg_temp.be('alex');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000006' where id = 'm2';
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'm2';
reset role;
select pg_temp.check((select array_agg(user_id) from public.assign_notices) = array['a0000000-0000-0000-0000-000000000002'::uuid],
  'Chore 2 given to Kit, then on to Sam before Kit was told: only Sam''s notice is left');
-- Giving a task locks its person's place in the list till that's saved, so they can't leave
-- meanwhile and keep it: another session's leaving waits. Here, the lock shows on the row.
select pg_temp.check((select xmax::text from public.list_members where list_id = 'c0000000-0000-0000-0000-000000000001'
  and user_id = 'a0000000-0000-0000-0000-000000000006') = (pg_current_xact_id()::text::bigint % 4294967296)::text,
  'giving Kit Chore 2 locked Kit''s place in Chores till it was saved');
select pg_temp.check((select title from public.claim_assign_notices()) = 'Chore 2', 'Sam is told of Chore 2');

select pg_temp.minute_later();
select pg_temp.be('alex');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000006' where id = 'm3';
update public.tasks set assignee = null where id = 'm4';
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'm4';
reset role;
-- (each check its own statement: a statement doesn't see what a function it calls deleted)
select pg_temp.check((select title from public.claim_assign_notices(1)) = 'Chore 4',
  'one person at a time: Kit''s notice, which can''t go anywhere, doesn''t stop Sam''s, after it, in the same claim');
select pg_temp.check(not exists (select 1 from public.assign_notices), '...and is dropped');

-- As could happen before: Kit leaves just as Chore 5 is given, and keeps it (here, by
-- leaving without unassign_leaver). Kit isn't told, and Sam is reminded of it again.
insert into public.reminder_devices (user_id, kind, address, time_zone) values ('a0000000-0000-0000-0000-000000000006', 'ios', 'phone-kit', 'Europe/London');
insert into public.google_copy_tasks (list_id, user_id, task_id, google_id, base) values ('c0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'm5', 'g-m5', '{}');
select pg_temp.minute_later();
select pg_temp.be('alex');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000006' where id = 'm5';
reset role;
select pg_temp.check((select array_agg(x) from public.assigned_elsewhere('g-sam') x) = array['g-m5'], 'Sam isn''t reminded of Kit''s Chore 5');
alter table public.list_members disable trigger unassign_leaver;
delete from public.list_members where list_id = 'c0000000-0000-0000-0000-000000000001' and user_id = 'a0000000-0000-0000-0000-000000000006';
alter table public.list_members enable trigger unassign_leaver;
select pg_temp.check((select assignee from public.tasks where id = 'm5') = 'a0000000-0000-0000-0000-000000000006', '(Kit left, and Chore 5 is still Kit''s)');
select pg_temp.check(not exists (select 1 from public.claim_assign_notices()), 'Kit, no longer in Chores, isn''t told of it');
select pg_temp.check(not exists (select 1 from public.assign_notices), '...and the notice is dropped');
select pg_temp.check((select count(*) from public.assigned_elsewhere('g-sam')) = 0, '...and Sam is reminded of it again, as it''s nobody''s in the list');
delete from public.google_copy_tasks where task_id = 'm5';
delete from public.tasks where list_id = 'c0000000-0000-0000-0000-000000000001' and id like 'm_';
delete from public.reminder_devices where user_id = 'a0000000-0000-0000-0000-000000000006';

-- Reminders: Sam's copy of a task given to Alex is left out of Sam's
select pg_temp.be('sam');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000001' where id = 'a1';
reset role;
select pg_temp.check((select array_agg(x) from public.assigned_elsewhere('g-sam') x) = array['g-a1'], 'Sam isn''t reminded of Alex''s task');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'a1';
select pg_temp.check((select count(*) from public.assigned_elsewhere('g-sam')) = 0, 'but is of his own');
select pg_temp.be('sam');
select pg_temp.refused($$select public.assigned_elsewhere('g-sam')$$, 'nobody signed in asks the server for that');
select pg_temp.refused($$select public.claim_assign_notices()$$, 'nor claims notices');
reset role;

-- The sync changing the task from Google keeps who it's for
select set_config('request.jwt.claims', '', true);
select pg_temp.check((select count(*) from public.apply_copy_changes('c0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', '[{"id":"a1","title":"Wash up now","position":"5"}]')) = 1, 'the sync renames it');
select pg_temp.check((select assignee from public.tasks where id = 'a1') = 'a0000000-0000-0000-0000-000000000002', 'and it''s still Sam''s');
select pg_temp.check((select bool_or(dirty) from public.google_copies where list_id = 'c0000000-0000-0000-0000-000000000001'), 'a change Google has does make the other copies behind');
-- (the sync's "from Sam's Google list" lasts the transaction, as the whole test is one)
select set_config('tabandtick.by', '', true), set_config('tabandtick.copy', '', true);
-- Sam leaves: his task is nobody's
select pg_temp.be('sam');
delete from public.list_members where user_id = 'a0000000-0000-0000-0000-000000000002' and list_id = 'c0000000-0000-0000-0000-000000000001';
reset role;
select pg_temp.check((select assignee from public.tasks where id = 'a1') is null, 'Sam leaves, and Wash up is nobody''s');
delete from public.lists where id = 'c0000000-0000-0000-0000-000000000001';
delete from public.reminder_devices;
delete from public.reminder_settings;

-- ---- Leaving, deleting a list, and deleting an account, while tasks are given out and
-- their notices wait (…_assignees.sql, …_assign_notice_limits.sql, …_delete_account.sql):
-- nothing is left given to someone who's gone, nobody is told of a task that's no longer
-- theirs, the others are reminded of those tasks again, and none of the triggers that run
-- on the way (unassign_leaver, tell_assignee_update, assignee_is_member, copies_behind_changed,
-- through the cascades) fails. Kit and Sam are in Alex's Garden, and each has it in Google.
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('g-kit', 'a0000000-0000-0000-0000-000000000006', '{"email":"kit@example.com","email_verified":true}', 'google');
insert into public.reminder_devices (user_id, kind, address, time_zone) values
  ('a0000000-0000-0000-0000-000000000002', 'android', 'tok-sam', 'Europe/London'),
  ('a0000000-0000-0000-0000-000000000006', 'ios', 'phone-kit', 'Europe/London');
select pg_temp.be('alex');
insert into public.lists (id, title) values ('e0000000-0000-0000-0000-000000000001', 'Garden');
insert into public.tasks (list_id, id, title) values
  ('e0000000-0000-0000-0000-000000000001', 'h1', 'Mow'), ('e0000000-0000-0000-0000-000000000001', 'h2', 'Weed'),
  ('e0000000-0000-0000-0000-000000000001', 'h3', 'Rake'), ('e0000000-0000-0000-0000-000000000001', 'h4', 'Prune');
reset role;
insert into public.list_members (list_id, email, user_id) values
  ('e0000000-0000-0000-0000-000000000001', 'sam@example.com', 'a0000000-0000-0000-0000-000000000002'),
  ('e0000000-0000-0000-0000-000000000001', 'kit@example.com', 'a0000000-0000-0000-0000-000000000006');
update public.google_copies set tasklist = 'gl-garden-' || user_id, state = 'on' where list_id = 'e0000000-0000-0000-0000-000000000001';
insert into public.google_copy_tasks (list_id, user_id, task_id, google_id, base)
select t.list_id, p.user_id, t.id, p.prefix || t.id, '{}' from public.tasks t
cross join (values ('a0000000-0000-0000-0000-000000000002'::uuid, 'gs-'), ('a0000000-0000-0000-0000-000000000006'::uuid, 'gk-')) p (user_id, prefix)
where t.list_id = 'e0000000-0000-0000-0000-000000000001';
select pg_temp.minute_later();
select pg_temp.be('alex');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'h1';
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000006' where id in ('h2', 'h3');
reset role;
select pg_temp.check((select count(*) from public.assign_notices where list_id = 'e0000000-0000-0000-0000-000000000001') = 3
  and (select array_agg(x order by x) from public.assigned_elsewhere('g-sam') x) = array['gs-h2', 'gs-h3'],
  'Alex gives Mow to Sam, and Weed and Rake to Kit: three notices wait, and Sam isn''t reminded of Kit''s two');

-- Kit leaves Garden before he's told: Weed and Rake are nobody's, and he isn't told of them
select pg_temp.be('kit');
delete from public.list_members where list_id = 'e0000000-0000-0000-0000-000000000001' and user_id = 'a0000000-0000-0000-0000-000000000006';
reset role;
select pg_temp.check((select count(*) from public.tasks where id in ('h2', 'h3') and assignee is null) = 2, 'Kit leaves Garden with his notices waiting: Weed and Rake are nobody''s');
select pg_temp.check(not exists (select 1 from public.assign_notices where user_id = 'a0000000-0000-0000-0000-000000000006'), '...and his notices go at once');
select pg_temp.check((select count(*) from public.assigned_elsewhere('g-sam')) = 0, '...and Sam is reminded of Weed and Rake again');
create temp table after_leaving as select * from public.claim_assign_notices();
select pg_temp.check((select count(*) from after_leaving) = 1 and (select address || ' ' || title || ' ' || by_name from after_leaving) = 'tok-sam Mow Alex',
  '...so only Sam is told, of Mow, and nothing goes to Kit''s phone');

-- Kit is added back and given Weed again, and Sam Prune; then, with both their notices
-- waiting, Alex deletes Garden
insert into public.list_members (list_id, email, user_id) values ('e0000000-0000-0000-0000-000000000001', 'kit@example.com', 'a0000000-0000-0000-0000-000000000006');
update public.google_copies set tasklist = 'gl-garden-kit-again', state = 'on'
where list_id = 'e0000000-0000-0000-0000-000000000001' and user_id = 'a0000000-0000-0000-0000-000000000006';
insert into public.google_copy_tasks (list_id, user_id, task_id, google_id, base)
select list_id, 'a0000000-0000-0000-0000-000000000006', id, 'gk-' || id, '{}' from public.tasks where list_id = 'e0000000-0000-0000-0000-000000000001';
select pg_temp.minute_later();
select pg_temp.be('alex');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000006' where id = 'h2';
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id = 'h4';
reset role;
select pg_temp.check((select array_agg(task_id || ' ' || substr(user_id::text, 36) order by task_id) from public.assign_notices
    where list_id = 'e0000000-0000-0000-0000-000000000001') = array['h2 6', 'h4 2']
  and (select array_agg(x order by x) from public.assigned_elsewhere('g-sam') x) = array['gs-h2']
  and (select array_agg(x order by x) from public.assigned_elsewhere('g-kit') x) = array['gk-h1', 'gk-h4'],
  'Kit, added back, is given Weed again, and Sam Prune: a notice waits for each');
select pg_temp.be('alex');
delete from public.lists where id = 'e0000000-0000-0000-0000-000000000001';
reset role;
select pg_temp.check(not exists (select 1 from public.lists where id = 'e0000000-0000-0000-0000-000000000001')
  and not exists (select 1 from public.tasks where list_id = 'e0000000-0000-0000-0000-000000000001')
  and not exists (select 1 from public.list_members where list_id = 'e0000000-0000-0000-0000-000000000001'),
  'Alex deletes Garden, with tasks given out and notices waiting: it goes, tasks, people and all');
select pg_temp.check(not exists (select 1 from public.assign_notices where list_id = 'e0000000-0000-0000-0000-000000000001'), '...and its notices with it');
select pg_temp.minute_later();
select pg_temp.check(not exists (select 1 from public.claim_assign_notices()), '...so nobody is told of its tasks');
select pg_temp.check(not exists (select 1 from public.assigned_elsewhere('g-sam')) and not exists (select 1 from public.assigned_elsewhere('g-kit')),
  '...and nobody''s reminders leave anything out for them');

-- Ola is in Alex's Errands, and has her own list with Sam in it. She deletes her account
-- while tasks are given to her, and by her, with their notices waiting.
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('a0000000-0000-0000-0000-000000000007', 'ola@example.com', '{"full_name":"Ola"}', 'authenticated', 'authenticated');
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('g-ola', 'a0000000-0000-0000-0000-000000000007', '{"email":"ola@example.com","email_verified":true}', 'google');
insert into public.reminder_devices (user_id, kind, address, time_zone) values
  ('a0000000-0000-0000-0000-000000000007', 'web', 'https://fcm.googleapis.com/ola', 'Europe/London');
select pg_temp.be('alex');
insert into public.lists (id, title) values ('e0000000-0000-0000-0000-000000000002', 'Errands');
insert into public.tasks (list_id, id, title) values
  ('e0000000-0000-0000-0000-000000000002', 'r1', 'Post'), ('e0000000-0000-0000-0000-000000000002', 'r2', 'Bank'),
  ('e0000000-0000-0000-0000-000000000002', 'r3', 'Shoes');
reset role;
select pg_temp.be('ola');
insert into public.lists (id, title) values ('e0000000-0000-0000-0000-000000000003', 'Ola''s');
insert into public.tasks (list_id, id, title) values
  ('e0000000-0000-0000-0000-000000000003', 'o1', 'Paint'), ('e0000000-0000-0000-0000-000000000003', 'o2', 'Sand');
reset role;
insert into public.list_members (list_id, email, user_id) values
  ('e0000000-0000-0000-0000-000000000002', 'sam@example.com', 'a0000000-0000-0000-0000-000000000002'),
  ('e0000000-0000-0000-0000-000000000002', 'ola@example.com', 'a0000000-0000-0000-0000-000000000007'),
  ('e0000000-0000-0000-0000-000000000003', 'sam@example.com', 'a0000000-0000-0000-0000-000000000002');
update public.google_copies set tasklist = 'gl-' || list_id || '-' || user_id, state = 'on' where list_id::text like 'e%';
insert into public.google_copy_tasks (list_id, user_id, task_id, google_id, base)
select list_id, 'a0000000-0000-0000-0000-000000000002', id, 'gs-' || id, '{}' from public.tasks where list_id::text like 'e%';
select pg_temp.minute_later();
select pg_temp.be('alex');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000007' where id = 'r1';
reset role;
create temp table told_ola as select * from public.claim_assign_notices();
select pg_temp.check((select count(*) from told_ola) = 1 and (select address || ' ' || title || ' ' || by_name from told_ola) = 'https://fcm.googleapis.com/ola Post Alex',
  'Alex gives Post in Errands to Ola, who is told');
select pg_temp.be('alex');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000007' where id = 'r3';
reset role;
select pg_temp.be('ola');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000002' where id in ('r2', 'o1');
update public.tasks set assignee = 'a0000000-0000-0000-0000-000000000007' where id = 'o2';
reset role;
select pg_temp.check(exists (select 1 from public.assign_notices_sent where user_id = 'a0000000-0000-0000-0000-000000000007')
  and (select array_agg(task_id) from public.assign_notices where user_id = 'a0000000-0000-0000-0000-000000000007') = array['r3']
  and (select array_agg(task_id order by task_id) from public.assign_notices where by_user = 'a0000000-0000-0000-0000-000000000007') = array['o1', 'r2']
  and (select array_agg(x order by x) from public.assigned_elsewhere('g-sam') x) = array['gs-o2', 'gs-r1', 'gs-r3'],
  'Alex gives Ola Shoes too, and she gives Sam Bank and (in her list) Paint: notices wait for her and from her, and Sam isn''t reminded of hers');
-- As the server, as in the next section
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select public.forget_account('a0000000-0000-0000-0000-000000000007');
select pg_temp.check(not exists (select 1 from public.lists where id = 'e0000000-0000-0000-0000-000000000003')
  and not exists (select 1 from public.assign_notices where list_id = 'e0000000-0000-0000-0000-000000000003'),
  'deleting Ola''s account deletes her list, and with it the notice of Paint waiting for Sam');
select pg_temp.check((select count(*) from public.tasks where id in ('r1', 'r3') and assignee is null) = 2
  and not exists (select 1 from public.tasks where assignee = 'a0000000-0000-0000-0000-000000000007'),
  '...gives Post and Shoes in Alex''s Errands back to nobody, so nothing is left given to her');
select pg_temp.check(not exists (select 1 from public.assign_notices where user_id = 'a0000000-0000-0000-0000-000000000007'), '...drops the notice of Shoes waiting for her');
select pg_temp.check((select count(*) from public.assigned_elsewhere('g-sam')) = 0, '...and Sam is reminded of Post and Shoes again');
select pg_temp.check((select array_agg(task_id) from public.assign_notices where by_user = 'a0000000-0000-0000-0000-000000000007') = array['r2'],
  'the notice of Bank she gave Sam still waits, as Bank is still his');
delete from auth.users where id = 'a0000000-0000-0000-0000-000000000007'; -- as auth.admin.deleteUser does
select pg_temp.check(not exists (select 1 from public.assign_notices_sent where user_id = 'a0000000-0000-0000-0000-000000000007')
  and (select count(*) from public.assign_notices where task_id = 'r2' and by_user is null) = 1,
  'then her account goes, with when she was last told, and her name comes off that notice');
select pg_temp.minute_later();
create temp table told_sam as select * from public.claim_assign_notices();
select pg_temp.check((select count(*) from told_sam) = 1 and (select address || ' ' || title || ' ' || list_title || ' [' || by_name || ']' from told_sam) = 'tok-sam Bank Errands []',
  'Sam is told of Bank, without the name of someone who has gone');
delete from public.lists where id = 'e0000000-0000-0000-0000-000000000002';
delete from public.reminder_devices;
delete from auth.identities where provider_id = 'g-kit';

-- ---- Deleting an account (…_delete_account.sql, functions/delete-account). Dana made a
-- list Fin is in, is in one of Fin's, and is invited to another of Fin's.
insert into auth.users (id, email, aud, role) values
  ('a0000000-0000-0000-0000-000000000004', 'dana@example.com', 'authenticated', 'authenticated'),
  ('a0000000-0000-0000-0000-000000000005', 'fin@example.com', 'authenticated', 'authenticated');
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('g-dana', 'a0000000-0000-0000-0000-000000000004', '{"email":"dana@example.com","email_verified":true}', 'google'),
  ('g-fin', 'a0000000-0000-0000-0000-000000000005', '{"email":"fin@example.com","email_verified":true}', 'google');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004","email":"dana@example.com"}', true);
insert into public.lists (id, title, owner) values ('d0000000-0000-0000-0000-000000000001', 'Dana''s', 'a0000000-0000-0000-0000-000000000004');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000005","email":"fin@example.com"}', true);
insert into public.lists (id, title, owner) values
  ('d0000000-0000-0000-0000-000000000002', 'Fin''s', 'a0000000-0000-0000-0000-000000000005'),
  ('d0000000-0000-0000-0000-000000000003', 'Fin''s other', 'a0000000-0000-0000-0000-000000000005');
insert into public.list_members (list_id, email, user_id) values
  ('d0000000-0000-0000-0000-000000000001', 'fin@example.com', 'a0000000-0000-0000-0000-000000000005'),
  ('d0000000-0000-0000-0000-000000000002', 'dana@example.com', 'a0000000-0000-0000-0000-000000000004'),
  ('d0000000-0000-0000-0000-000000000003', 'dana@example.com', null);
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004","email":"dana@example.com"}', true);
insert into public.tasks (list_id, id, title) values ('d0000000-0000-0000-0000-000000000002', 'td', 'Bread');
update public.google_copies set tasklist = 'gl-' || list_id || '-' || user_id where list_id::text like 'd%';
insert into public.google_tokens (google_sub, refresh_token) values ('g-dana', 'sealed');
insert into public.voice_keys (user_id, hash) values ('a0000000-0000-0000-0000-000000000004', 'h-dana');
insert into public.google_copies_to_remove (user_id, tasklist) values ('a0000000-0000-0000-0000-000000000004', 'gl-left-before');
select pg_temp.be('sam');
select pg_temp.refused($$select public.forget_account('a0000000-0000-0000-0000-000000000005')$$, 'nobody but the server deletes an account');
reset role;
-- As the server: the function runs as the service role, and Supabase's auth deletes the
-- account, neither as a signed-in user
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select public.forget_account('a0000000-0000-0000-0000-000000000004');
select pg_temp.check(not exists (select 1 from public.lists where id = 'd0000000-0000-0000-0000-000000000001')
  and not exists (select 1 from public.list_members where list_id = 'd0000000-0000-0000-0000-000000000001'), 'deleting Dana''s account deletes the list she made, for Fin too');
select pg_temp.check(exists (select 1 from public.google_copies_to_remove where user_id = 'a0000000-0000-0000-0000-000000000005'
  and tasklist = 'gl-d0000000-0000-0000-0000-000000000001-a0000000-0000-0000-0000-000000000005'), '...and Fin''s copy is queued to come out of his Google Tasks');
select pg_temp.check(not exists (select 1 from public.list_members where user_id = 'a0000000-0000-0000-0000-000000000004' or email = 'dana@example.com'),
  'she leaves Fin''s list, and her invitation to his other one goes');
select pg_temp.check((select count(*) from public.lists where id::text like 'd%') = 2
  and exists (select 1 from public.tasks where id = 'td' and list_id = 'd0000000-0000-0000-0000-000000000002'), 'his lists stay, with the task she added');
select pg_temp.check(not exists (select 1 from public.google_tokens where google_sub = 'g-dana')
  and not exists (select 1 from public.voice_keys where user_id = 'a0000000-0000-0000-0000-000000000004'), 'her kept Google sign-in and her keys are deleted');
select pg_temp.check(not exists (select 1 from public.google_copies_to_remove where user_id = 'a0000000-0000-0000-0000-000000000004'),
  'nothing is queued to change her own Google Tasks, which stay as they are');
delete from auth.users where id = 'a0000000-0000-0000-0000-000000000004'; -- as auth.admin.deleteUser does
select pg_temp.check(not exists (select 1 from auth.users where id = 'a0000000-0000-0000-0000-000000000004')
  and (select updated_by from public.tasks where id = 'td') is null
  and not exists (select 1 from public.google_copies where user_id = 'a0000000-0000-0000-0000-000000000004'), 'then her account goes, and nothing of hers is kept');

rollback;
