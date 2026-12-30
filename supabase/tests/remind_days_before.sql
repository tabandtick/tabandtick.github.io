-- A task's own reminder on a day before its date (…_remind_days_before.sql): kept as days
-- before, claimed at its time with how many, and left out of timed_tasks, so the task is
-- still reminded of on its day. Setting the time alone, as a page from before it does,
-- keeps the day; a new one is on the day. Only 0 to 28 days, and only through
-- set_task_reminder, as before.
-- Run against the local database, which it leaves unchanged:
--   docker exec -i supabase_db_tabandtick psql -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null < supabase/tests/remind_days_before.sql
begin;

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAILED: %', what; end if;
  raise notice 'ok: %', what;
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

-- Minutes after midnight now, in that zone
create function pg_temp.now_in(zone text) returns integer language sql as $$
  select (extract(hour from now() at time zone zone) * 60 + extract(minute from now() at time zone zone))::integer;
$$;

create function pg_temp.be(who uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', who, 'role', 'authenticated')::text, true);
end $$;

-- What's kept: task days_before at_minute, for each
create function pg_temp.kept() returns text language sql as $$
  select string_agg(task || ' ' || days_before || ' ' || at_minute, ', ' order by task) from public.task_reminders
  where user_id = 'f0000000-0000-0000-0000-000000000001';
$$;

grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users (id, email, aud, role) values
  ('f0000000-0000-0000-0000-000000000001', 'before1@example.com', 'authenticated', 'authenticated'),
  ('f0000000-0000-0000-0000-000000000002', 'before2@example.com', 'authenticated', 'authenticated');
insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at) values
  ('g-before1', 'f0000000-0000-0000-0000-000000000001', '{"sub":"g-before1"}', 'google', now(), now(), now());
insert into public.reminder_devices (user_id, kind, address, time_zone) values
  ('f0000000-0000-0000-0000-000000000001', 'ios', 'phone-before', 'Asia/Tokyo');

-- ---- Who can do what
select pg_temp.check(has_function_privilege('authenticated', 'public.set_task_reminder(text, text, integer, integer)', 'execute')
  and not has_function_privilege('anon', 'public.set_task_reminder(text, text, integer, integer)', 'execute'), 'signed-in people set their own times, with a day; nobody else can');
select pg_temp.check(not exists (select 1 from pg_proc where proname = 'set_task_reminder' and pronargs = 3), '(the one without a day is gone, so there''s no choosing between them)');
select pg_temp.check(not has_function_privilege('authenticated', 'public.claim_task_reminders(integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.timed_tasks(text)', 'execute')
  and has_function_privilege('service_role', 'public.claim_task_reminders(integer)', 'execute')
  and has_function_privilege('service_role', 'public.timed_tasks(text)', 'execute'), 'only the server claims them, as before');
select pg_temp.check(has_column_privilege('authenticated', 'public.task_reminders', 'days_before', 'select')
  and not has_column_privilege('authenticated', 'public.task_reminders', 'days_before', 'update'), 'a page can read the day, but not change it but through set_task_reminder');

-- ---- One sets three: Now, the day before, at its time now; Later, on the day, with a page
-- from before (no day); Week, a week before
select pg_temp.be('f0000000-0000-0000-0000-000000000001');
select public.set_task_reminder('gl-b', 'now', pg_temp.now_in('Asia/Tokyo'), 1);
select public.set_task_reminder('gl-b', 'later', (pg_temp.now_in('Asia/Tokyo') + 180) % 1440); -- not its time now
select public.set_task_reminder(tasklist => 'gl-b', task => 'week', at_minute => 1080, days_before => 7);
select pg_temp.check(pg_temp.kept() = 'later 0 ' || (pg_temp.now_in('Asia/Tokyo') + 180) % 1440 || ', now 1 ' || pg_temp.now_in('Asia/Tokyo') || ', week 7 1080', 'each is kept with its day: a new one without one is on the day');
select pg_temp.check((select string_agg(task || ' ' || days_before, ', ' order by task) from public.task_reminders) = 'later 0, now 1, week 7', 'and One''s page sees them, with their days');
select public.set_task_reminder('gl-b', 'week', 1140);
select pg_temp.check(pg_temp.kept() like '%week 7 1140', 'changing the time alone, as a page from before does, keeps the day');
select public.set_task_reminder('gl-b', 'week', 1140, 2);
select pg_temp.check(pg_temp.kept() like '%week 2 1140', 'changing the day alone keeps the time');
select public.set_task_reminder('gl-b', 'week', 1140, 0);
select pg_temp.check(pg_temp.kept() like '%week 0 1140', 'and it can go back to the day');
select pg_temp.fails($$select public.set_task_reminder('gl-b', 'week', 1140, 29)$$, 'P0001', 'more than four weeks before is refused');
select pg_temp.fails($$select public.set_task_reminder('gl-b', 'week', 1140, -1)$$, 'P0001', '...as is a day after');
select pg_temp.fails($$update public.task_reminders set days_before = 3$$, '42501', 'and nobody changes it directly');
select public.set_task_reminder('gl-b', 'week');
select pg_temp.check(pg_temp.kept() not like '%week%', 'taking the time off takes the day off with it');
reset role;
select pg_temp.be('f0000000-0000-0000-0000-000000000002');
select pg_temp.check((select count(*) from public.task_reminders) = 0, 'nobody else sees them');
reset role;
select set_config('request.jwt.claims', '', true);

-- ---- Claimed at their time, saying how many days before
create temp table timed as select * from public.claim_task_reminders(50);
select pg_temp.check((select array_agg(task || ' ' || days_before || ' ' || address) from timed) = array['now 1 phone-before'],
  'Now is claimed at its time, saying it''s for the day before (the server checks it''s due tomorrow)');
select pg_temp.check((select day from timed) = (now() at time zone 'Asia/Tokyo')::date, '...with today''s date there, as before');
select pg_temp.check((select array_agg(t order by t) from public.timed_tasks('g-before1') t) = array['later'],
  'Later, on the day, is left out of the reminder for all tasks; Now, the day before, isn''t, so it''s still reminded of on its day');

rollback;
