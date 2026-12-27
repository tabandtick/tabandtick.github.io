-- Telling someone a list has been shared with them (…_share_notices.sql): Alex shares lists
-- with Sam, who uses Tab & Tick, and with people who don't. Each new invite is told of, once,
-- unless Notify people was unticked; Sam's phones are told unless Sam has turned that off;
-- emails only once the function has Resend's key; and the limits hold.
-- The migration is run again first, on rows made before it, as the live database has them:
-- the database is put back as it was before it (in this transaction only), and nothing is
-- kept. Run against the local database, with the migration copied in first:
--   docker cp supabase/migrations/20261227000000_share_notices.sql supabase_db_tabandtick:/tmp/share_notices.sql
--   docker exec -i supabase_db_tabandtick psql -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null < supabase/tests/share_notices.sql
begin;

create function pg_temp.be(who text) returns void language plpgsql as $$
declare id uuid := case who when 'alex' then 'e1000000-0000-0000-0000-000000000001'
                            when 'sam'  then 'e1000000-0000-0000-0000-000000000002'
                            when 'kit'  then 'e1000000-0000-0000-0000-000000000003'
                            when 'eve'  then 'e1000000-0000-0000-0000-000000000004' end;
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated', 'email', who || '@share.example')::text, true);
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
  exception when insufficient_privilege or check_violation or raise_exception or unique_violation then
    raise notice 'ok: %', what;
    return;
  end;
  if n > 0 then raise exception 'FAILED: %', what; end if;
  raise notice 'ok: % (nothing changed)', what;
end $$;

-- A day on, for the limits (the test is one transaction, so now() doesn't move)
create function pg_temp.day_later() returns void language sql as $$
  update public.share_notices_sent set sent_at = sent_at - interval '25 hours';
$$;

grant execute on all functions in schema pg_temp to authenticated;

-- ---- Before: no Notify people, no switch, nothing waiting

drop trigger tell_invitee on public.list_members;
drop function public.tell_invitee();
drop function public.claim_share_notices(integer, boolean);
drop table public.share_notices_sent, public.share_notices;
alter table public.list_members drop column notify;
alter table public.reminder_settings drop column tell_shared;
select cron.unschedule('forget-old-share-notices');

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('e1000000-0000-0000-0000-000000000001', 'alex@share.example', '{"full_name":"Alex Morgan"}', 'authenticated', 'authenticated'),
  ('e1000000-0000-0000-0000-000000000002', 'sam@share.example', '{"full_name":"Sam"}', 'authenticated', 'authenticated'),
  ('e1000000-0000-0000-0000-000000000003', 'kit@share.example', '{"full_name":"Kit"}', 'authenticated', 'authenticated'),
  ('e1000000-0000-0000-0000-000000000004', 'eve@share.example', '{"name":"Eve"}', 'authenticated', 'authenticated'),
  ('e1000000-0000-0000-0000-000000000005', 'all-off@share.example', '{}', 'authenticated', 'authenticated'),
  ('e1000000-0000-0000-0000-000000000006', 'told-only@share.example', '{}', 'authenticated', 'authenticated'),
  ('e1000000-0000-0000-0000-000000000007', 'reminded-only@share.example', '{}', 'authenticated', 'authenticated');
-- Sam signed in with Google; Kit too, but Google hasn't verified Kit's email
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('g-sh-sam', 'e1000000-0000-0000-0000-000000000002', '{"email":"Sam@Share.example","email_verified":true}', 'google'),
  ('g-sh-kit', 'e1000000-0000-0000-0000-000000000003', '{"email":"kit@share.example","email_verified":false}', 'google'),
  ('g-sh-alex', 'e1000000-0000-0000-0000-000000000001', '{"email":"alex@share.example","email_verified":true}', 'google');
insert into public.reminder_settings (user_id, turned_on, tell_assigned) values
  ('e1000000-0000-0000-0000-000000000005', false, false),
  ('e1000000-0000-0000-0000-000000000006', false, true),
  ('e1000000-0000-0000-0000-000000000007', true, false);

\i /tmp/share_notices.sql

select pg_temp.check((select array_agg(tell_shared::text order by user_id) from public.reminder_settings where user_id::text like 'e1000000-%')
  = array['false', 'true', 'true'], 'whoever had turned reminders and being told of tasks both off isn''t told of shared lists either; anyone else is');
insert into public.reminder_settings (user_id) values ('e1000000-0000-0000-0000-000000000002');
select pg_temp.check((select tell_shared from public.reminder_settings where user_id = 'e1000000-0000-0000-0000-000000000002'), 'anyone new is');
select pg_temp.check((select count(*) from cron.job where jobname = 'forget-old-share-notices') = 1, 'what was told of is deleted daily');

-- Only the server sees the switch, the notices and what was sent
select pg_temp.check(not has_column_privilege('authenticated', 'public.reminder_settings', 'tell_shared', 'select')
  and has_column_privilege('service_role', 'public.reminder_settings', 'tell_shared', 'update'), 'only the server sees or changes the switch');
select pg_temp.check(not has_table_privilege('authenticated', 'public.share_notices', 'select') and not has_table_privilege('anon', 'public.share_notices', 'select')
  and not has_table_privilege('authenticated', 'public.share_notices_sent', 'select') and not has_table_privilege('anon', 'public.share_notices_sent', 'insert')
  and has_table_privilege('service_role', 'public.share_notices', 'delete') and has_table_privilege('service_role', 'public.share_notices_sent', 'update'),
  'the notices, and what was sent, are the server''s alone (granted to it, as new tables aren''t on the live server)');
select pg_temp.check((select bool_and(relrowsecurity) from pg_class where oid in ('public.share_notices'::regclass, 'public.share_notices_sent'::regclass)), 'with row-level security on');
select pg_temp.check(not has_function_privilege('authenticated', 'public.claim_share_notices(integer, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.claim_share_notices(integer, boolean)', 'execute')
  and has_function_privilege('service_role', 'public.claim_share_notices(integer, boolean)', 'execute'), 'and only it claims them');

-- wake_reminders asks the function through pg_net: here the asking is counted instead
create temp table woken (at timestamptz);
create or replace function public.wake_reminders() returns void language sql security definer set search_path = '' as $$
  insert into pg_temp.woken values (now());
$$;
create function pg_temp.woken() returns bigint language sql as $$ select count(*) from pg_temp.woken $$;

insert into public.reminder_devices (user_id, kind, address, keys, time_zone) values
  ('e1000000-0000-0000-0000-000000000002', 'android', 'tok-sam', null, 'Europe/London'),
  ('e1000000-0000-0000-0000-000000000002', 'web', 'https://fcm.googleapis.com/sam', '{"p256dh":"p","auth":"a"}', 'Europe/London'),
  ('e1000000-0000-0000-0000-000000000003', 'ios', 'phone-kit', null, 'Europe/London'),
  ('e1000000-0000-0000-0000-000000000001', 'ios', 'phone-alex', null, 'Europe/London');

-- ---- Alex shares Chores with Sam, as a page from before Notify people does (not saying)
select pg_temp.be('alex');
insert into public.lists (id, title) values ('e2000000-0000-0000-0000-000000000001', 'Chores');
reset role;
select pg_temp.check(not exists (select 1 from public.share_notices) and pg_temp.woken() = 0, 'making a list tells nobody (its owner is its first member)');
select pg_temp.be('alex');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000001', 'sam@share.example');
reset role;
select pg_temp.check((select notify from public.list_members where email = 'sam@share.example'), 'not saying is Notify people ticked');
select pg_temp.check((select count(*) from public.share_notices where list_id = 'e2000000-0000-0000-0000-000000000001' and email = 'sam@share.example'
  and by_user = 'e1000000-0000-0000-0000-000000000001') = 1 and pg_temp.woken() = 1, 'Sam is to be told, and the function is woken at once');

-- Unticked: nobody is told
select pg_temp.be('alex');
insert into public.list_members (list_id, email, role, notify) values ('e2000000-0000-0000-0000-000000000001', 'pat@share.example', 'viewer', false);
reset role;
select pg_temp.check(not exists (select 1 from public.share_notices where email = 'pat@share.example') and pg_temp.woken() = 1, 'Notify people unticked: Pat isn''t told, and nothing is woken');

-- Adding Sam again, or making Sam a viewer, isn't a new invite
select pg_temp.be('alex');
select pg_temp.refused($$insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000001', 'sam@share.example')$$, 'Sam can''t be added twice');
select public.set_role('e2000000-0000-0000-0000-000000000001', 'sam@share.example', 'viewer');
reset role;
select pg_temp.check((select count(*) from public.share_notices) = 1 and pg_temp.woken() = 1, '...nor is changing what Sam can do: still one notice');
select pg_temp.be('sam');
select pg_temp.refused($$select count(*) from public.share_notices$$, 'Sam can''t see the notices');
select pg_temp.refused($$select public.claim_share_notices()$$, '...nor claim them');
reset role;

-- ---- Sent: on each of Sam's phones and browsers, as a viewer now; not emailed without the
-- key (emails false). Kept, for the limits.
create temp table told as select * from public.claim_share_notices(20, false);
select pg_temp.check((select count(*) from told) = 1 and (select role || ' ' || list_title || ' ' || by_name || ' ' || by_email || ' ' || email || ' ' || list_id || ' ' || emailed from told)
  = 'viewer Chores Alex Morgan alex@share.example sam@share.example e2000000-0000-0000-0000-000000000001 false', 'Sam is told: by Alex, of Chores, to view, not emailed');
select pg_temp.check((select array_agg(d->>'kind' || ' ' || (d->>'address') order by d->>'kind') from told, jsonb_array_elements(told.devices) d)
  = array['android tok-sam', 'web https://fcm.googleapis.com/sam'], '...on Sam''s phone and browser, not Kit''s or Alex''s');
select pg_temp.check((select (d->'keys'->>'p256dh') from told, jsonb_array_elements(told.devices) d where d->>'kind' = 'web') = 'p', '...with what the browser''s is encrypted for');
select pg_temp.check((select count(*) from public.share_notices_sent where email = 'sam@share.example' and not emailed and by_user = 'e1000000-0000-0000-0000-000000000001'
  and id = (select notice from told)) = 1, 'what was sent is kept, not emailed');
select pg_temp.check(not exists (select 1 from public.share_notices) and not exists (select 1 from public.claim_share_notices(20, true)), 'once: nothing is left to send');

-- ---- Someone who doesn't use Tab & Tick: nowhere to tell them without the key, so it's
-- dropped and not kept for later; with it, emailed
select pg_temp.be('alex');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000001', 'lee@share.example');
reset role;
select pg_temp.check(not exists (select 1 from public.claim_share_notices(20, false)), 'Lee, with no key: not told');
select pg_temp.check(not exists (select 1 from public.share_notices) and not exists (select 1 from public.share_notices_sent where email = 'lee@share.example'),
  '...nor kept to send later, nor counted');
select pg_temp.be('alex');
delete from public.list_members where email = 'lee@share.example';
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000001', 'lee@share.example');
reset role;
create temp table lee_told as select * from public.claim_share_notices(20, true);
select pg_temp.check((select emailed and devices = '[]'::jsonb and email = 'lee@share.example' from lee_told), 'with the key: Lee is emailed, with no phones to tell');

-- Kit's Google account says kit@ but unverified: emailed, not told on Kit's phone
select pg_temp.be('alex');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000001', 'kit@share.example');
reset role;
select pg_temp.check((select emailed and devices = '[]'::jsonb from public.claim_share_notices(20, true)), 'Kit, whose Google email isn''t verified, is emailed, but Kit''s phone isn''t told');

-- ---- Once a day for each list and address: taken back and shared again, Lee isn't told
-- again; a day on, Lee is
select pg_temp.be('alex');
delete from public.list_members where email = 'lee@share.example';
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000001', 'lee@share.example');
reset role;
select pg_temp.check(not exists (select 1 from public.share_notices) and pg_temp.woken() = 4, 'Lee shared with again the same day: not told, nor the function woken');
-- (as if it had been queued all the same: the claim holds to it too)
insert into public.share_notices (list_id, email, by_user) values ('e2000000-0000-0000-0000-000000000001', 'lee@share.example', 'e1000000-0000-0000-0000-000000000001');
select pg_temp.check(not exists (select 1 from public.claim_share_notices(20, true)), '...even if it were waiting');
select pg_temp.check(not exists (select 1 from public.share_notices), '...and it''s gone from the queue');
select pg_temp.day_later();
select pg_temp.be('alex');
delete from public.list_members where email = 'lee@share.example';
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000001', 'lee@share.example');
reset role;
select pg_temp.check((select count(*) from public.claim_share_notices(20, true)) = 1, 'a day on, Lee is told again');

-- ---- Sam's switch off: Sam's phones aren't told (the email to the address still goes)
update public.reminder_settings set tell_shared = false where user_id = 'e1000000-0000-0000-0000-000000000002';
select pg_temp.be('alex');
insert into public.lists (id, title) values ('e2000000-0000-0000-0000-000000000002', 'Garden');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000002', 'sam@share.example');
reset role;
select pg_temp.check(not exists (select 1 from public.claim_share_notices(20, false)), 'Sam has turned it off: not told, without the key');
select pg_temp.check(not exists (select 1 from public.share_notices), '...and the notice is dropped');
select pg_temp.be('alex');
delete from public.list_members where list_id = 'e2000000-0000-0000-0000-000000000002' and email = 'sam@share.example';
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000002', 'sam@share.example');
reset role;
select pg_temp.check((select emailed and devices = '[]'::jsonb from public.claim_share_notices(20, true)), '...and with it, emailed, but Sam''s phones aren''t told');
update public.reminder_settings set tell_shared = true where user_id = 'e1000000-0000-0000-0000-000000000002';

-- ---- Too late, joined, or taken back before it went: dropped
select pg_temp.day_later();
select pg_temp.be('alex');
insert into public.lists (id, title) values ('e2000000-0000-0000-0000-000000000003', 'Shopping');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000003', 'sam@share.example');
reset role;
update public.share_notices set created_at = now() - interval '11 minutes';
select pg_temp.check(not exists (select 1 from public.claim_share_notices(20, true)), 'one more than ten minutes old is dropped');
select pg_temp.check(not exists (select 1 from public.share_notices), '...and it''s gone from the queue');
select pg_temp.day_later();
select pg_temp.be('alex');
delete from public.list_members where list_id = 'e2000000-0000-0000-0000-000000000003' and email = 'sam@share.example';
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000003', 'sam@share.example');
reset role;
select pg_temp.be('sam');
select pg_temp.check(public.join_lists() = 3, 'Sam opens Tab & Tick before it goes, and joins Shopping (and Chores and Garden, shared before)');
reset role;
select pg_temp.check(not exists (select 1 from public.claim_share_notices(20, true)), '...so isn''t told of it');
select pg_temp.be('alex');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000003', 'ola@share.example');
delete from public.list_members where email = 'ola@share.example';
reset role;
select pg_temp.check(not exists (select 1 from public.share_notices), 'taken back before it goes: its notice goes with it');
select pg_temp.be('alex');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000003', 'ola@share.example');
delete from public.lists where id = 'e2000000-0000-0000-0000-000000000003';
reset role;
select pg_temp.check(not exists (select 1 from public.share_notices), '...as with the list deleted');

-- ---- At most 20 a day from each person: Eve shares a list with 25 addresses, one by one
delete from public.share_notices_sent;
truncate pg_temp.woken;
select pg_temp.be('eve');
insert into public.lists (id, title) values ('e2000000-0000-0000-0000-000000000004', 'Spam');
reset role;
do $$ begin
  for i in 1..25 loop
    perform pg_temp.be('eve');
    insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000004', 'a' || i || '@share.example');
    reset role;
  end loop;
end $$;
select pg_temp.check((select count(*) from public.share_notices) = 20 and pg_temp.woken() = 20, 'Eve''s first 20 wait to be told, and wake the function; the rest neither');
create temp table eves as select * from public.claim_share_notices(50, true);
select pg_temp.check((select count(*) from eves) = 20 and (select bool_and(emailed) from eves) and (select max(by_name) from eves) = 'Eve', 'all 20 are emailed, from Eve');
select pg_temp.check(not exists (select 1 from public.claim_share_notices(50, true)), '...once');
-- (as if more had been queued all the same: the claim holds to it too)
insert into public.share_notices (list_id, email, by_user) values ('e2000000-0000-0000-0000-000000000004', 'a21@share.example', 'e1000000-0000-0000-0000-000000000004');
select pg_temp.check(not exists (select 1 from public.claim_share_notices(50, true)), 'a 21st from Eve that day isn''t sent');
select pg_temp.check(not exists (select 1 from public.share_notices), '...and it''s gone from the queue');
select pg_temp.be('eve');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000004', 'b1@share.example');
reset role;
select pg_temp.check(not exists (select 1 from public.share_notices), 'nor queued');

-- ---- Emails stop for the day at 90 for everyone: 69 more sent by others, then Alex
-- shares with Lou, who's emailed (the 90th), and Max, who isn't. Sam, on the same day,
-- is told on Sam's phones still, not by email; one Resend didn't take doesn't count.
insert into public.share_notices_sent (list_id, email, by_user, emailed)
select gen_random_uuid(), 'x' || i || '@share.example', null, true from generate_series(1, 69) i;
insert into public.share_notices_sent (list_id, email, by_user, emailed) values (gen_random_uuid(), 'bounced@share.example', null, false);
select pg_temp.be('alex');
insert into public.lists (id, title) values ('e2000000-0000-0000-0000-000000000005', 'Party');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000005', 'lou@share.example');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000005', 'max@share.example');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000005', 'sam@share.example');
reset role;
create temp table capped as select * from public.claim_share_notices(20, true);
select pg_temp.check((select array_agg(email || ' ' || emailed || ' ' || jsonb_array_length(devices) order by notice) from capped)
  = array['lou@share.example true 0', 'sam@share.example false 2'], 'the 90th email goes to Lou; Max isn''t emailed; Sam is told on Sam''s phones only');
select pg_temp.check((select count(*) from public.share_notices_sent where emailed and sent_at > now() - interval '1 day') = 90, '...90 emailed that day');

-- Several invited in one statement: the function is woken once
truncate pg_temp.woken;
select pg_temp.day_later();
select pg_temp.be('alex');
insert into public.list_members (list_id, email) values ('e2000000-0000-0000-0000-000000000005', 'one@share.example'), ('e2000000-0000-0000-0000-000000000005', 'two@share.example');
reset role;
select pg_temp.check((select count(*) from public.share_notices) = 2 and pg_temp.woken() = 1, 'two invited together: two notices, one wake');

-- ---- Deleting an account deletes the record of invites to its address; those it sent
-- stay, without it, for the limits
select public.forget_account('e1000000-0000-0000-0000-000000000002');
select pg_temp.check(not exists (select 1 from public.share_notices_sent where email = 'sam@share.example'), 'Sam deletes Sam''s account: nothing of invites to Sam is kept');
select pg_temp.check((select count(*) from public.share_notices_sent where by_user = 'e1000000-0000-0000-0000-000000000001') > 0, '(Alex''s are kept)');
select public.forget_account('e1000000-0000-0000-0000-000000000001');
delete from auth.users where id = 'e1000000-0000-0000-0000-000000000001';
select pg_temp.check(not exists (select 1 from public.share_notices_sent where by_user = 'e1000000-0000-0000-0000-000000000001')
  and (select count(*) from public.share_notices_sent where email = 'lou@share.example' and by_user is null) = 1, 'Alex''s account gone: what Alex sent stays, without Alex');
select pg_temp.check(not exists (select 1 from public.share_notices), '...and nothing of Alex''s waits to be sent');

rollback;
