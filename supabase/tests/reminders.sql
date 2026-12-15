-- Which devices get their reminders now (claim_reminders): each at the time chosen, in
-- its own time zone, once a day, and nobody but the server can see where they go.
-- Run against the local database, which it leaves unchanged:
--   docker exec -i supabase_db_tabandtick psql -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null < supabase/tests/reminders.sql
begin;

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not ok then raise exception 'FAILED: %', what; end if;
  raise notice 'ok: %', what;
end $$;

-- Minutes after midnight now, in that zone
create function pg_temp.now_in(zone text) returns integer language sql as $$
  select (extract(hour from now() at time zone zone) * 60 + extract(minute from now() at time zone zone))::integer;
$$;

insert into auth.users (id, email, aud, role) values
  ('b0000000-0000-0000-0000-000000000001', 'rem1@example.com', 'authenticated', 'authenticated'),
  ('b0000000-0000-0000-0000-000000000002', 'rem2@example.com', 'authenticated', 'authenticated'),
  ('b0000000-0000-0000-0000-000000000003', 'rem3@example.com', 'authenticated', 'authenticated');
insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at) values
  ('g-rem1', 'b0000000-0000-0000-0000-000000000001', '{"sub":"g-rem1"}', 'google', now(), now(), now());

-- One: due now in Tokyo, and in a zone that doesn't exist. Two: turned off. Three: due in
-- an hour, unless it's near midnight there, when an hour ago (too late is two hours)
insert into public.reminder_settings (user_id, turned_on, at_minute) values
  ('b0000000-0000-0000-0000-000000000001', true, pg_temp.now_in('Asia/Tokyo')),
  ('b0000000-0000-0000-0000-000000000002', false, pg_temp.now_in('Europe/London')),
  ('b0000000-0000-0000-0000-000000000003', true, case when pg_temp.now_in('Europe/London') < 1380 then pg_temp.now_in('Europe/London') + 60 else 0 end);
insert into public.reminder_devices (user_id, kind, address, time_zone) values
  ('b0000000-0000-0000-0000-000000000001', 'ios', 'phone-tokyo', 'Asia/Tokyo'),
  ('b0000000-0000-0000-0000-000000000001', 'web', 'https://fcm.googleapis.com/x', 'Not/AZone'),
  ('b0000000-0000-0000-0000-000000000002', 'ios', 'phone-off', 'Europe/London'),
  ('b0000000-0000-0000-0000-000000000003', 'ios', 'phone-later', 'Europe/London');

create temp table got as select * from public.claim_reminders(50);
select pg_temp.check((select array_agg(address) from got) = array['phone-tokyo'], 'only the device whose time has come, there, and is turned on');
select pg_temp.check((select day from got) = (now() at time zone 'Asia/Tokyo')::date and (select google_sub from got) = 'g-rem1', '...with its day there, and its Google account');
select pg_temp.check(not exists (select 1 from public.claim_reminders(50)), 'once a day: the next run takes none');

update public.reminder_devices set sent_on = null where address = 'phone-tokyo';
update public.reminder_settings set at_minute = greatest(pg_temp.now_in('Asia/Tokyo') - 90, 0) where user_id = 'b0000000-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.claim_reminders(50)) = 1, 'up to two hours late still counts');

-- Nobody's page can see or change them; only the server's functions
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
do $$ begin
  perform 1 from public.reminder_devices;
  raise exception 'FAILED: a page read the devices';
exception when insufficient_privilege then raise notice 'ok: a page can''t read where reminders go';
end $$;
do $$ begin
  perform public.claim_reminders(50);
  raise exception 'FAILED: a page claimed reminders';
exception when insufficient_privilege then raise notice 'ok: nor take them';
end $$;
reset role;

rollback;
