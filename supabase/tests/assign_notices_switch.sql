-- …_assign_notices_switch.sql on rows made before it, as the live database has: whoever
-- had turned reminders off isn't suddenly told of tasks given to them; everyone else is,
-- as before. The database is put back as it was before that migration (its column taken
-- away, in this transaction only), the migration is run again, and nothing is kept.
-- Run against the local database, with the migration copied in first:
--   docker cp supabase/migrations/20261225000000_assign_notices_switch.sql supabase_db_tabandtick:/tmp/assign_notices_switch.sql
--   docker exec -i supabase_db_tabandtick psql -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null < supabase/tests/assign_notices_switch.sql
begin;

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not ok then raise exception 'FAILED: %', what; end if;
  raise notice 'ok: %', what;
end $$;

-- Before: one switch
alter table public.reminder_settings drop column tell_assigned;

insert into auth.users (id, email, aud, role) values
  ('d0000000-0000-0000-0000-000000000001', 'switch-off@example.com', 'authenticated', 'authenticated'),
  ('d0000000-0000-0000-0000-000000000002', 'switch-on@example.com', 'authenticated', 'authenticated'),
  ('d0000000-0000-0000-0000-000000000003', 'switch-none@example.com', 'authenticated', 'authenticated');
insert into public.reminder_settings (user_id, turned_on, at_minute) values
  ('d0000000-0000-0000-0000-000000000001', false, 480),
  ('d0000000-0000-0000-0000-000000000002', true, 600);

\i /tmp/assign_notices_switch.sql

select pg_temp.check((select array_agg(turned_on::text || ' ' || at_minute || ' ' || tell_assigned::text order by user_id) from public.reminder_settings
  where user_id::text like 'd0000000-%') = array['false 480 false', 'true 600 true'],
  'reminders turned off: not told of given tasks either, as before; turned on: told; and reminders as they were');
insert into public.reminder_settings (user_id) values ('d0000000-0000-0000-0000-000000000003');
select pg_temp.check((select turned_on and tell_assigned from public.reminder_settings where user_id = 'd0000000-0000-0000-0000-000000000003'),
  'anyone new: both on');
update public.reminder_settings set turned_on = true where user_id = 'd0000000-0000-0000-0000-000000000001';
select pg_temp.check((select turned_on and not tell_assigned from public.reminder_settings where user_id = 'd0000000-0000-0000-0000-000000000001'),
  'reminders turned on again, as a page from before it would: being told stays off');
select pg_temp.check(not has_column_privilege('authenticated', 'public.reminder_settings', 'tell_assigned', 'select')
  and not has_column_privilege('anon', 'public.reminder_settings', 'tell_assigned', 'update')
  and has_column_privilege('service_role', 'public.reminder_settings', 'tell_assigned', 'update'),
  'only the server can see or change it');
select pg_temp.check(not has_function_privilege('authenticated', 'public.claim_assign_notices(integer)', 'execute')
  and not has_function_privilege('anon', 'public.claim_assign_notices(integer)', 'execute')
  and has_function_privilege('service_role', 'public.claim_assign_notices(integer)', 'execute'),
  'and only it can claim notices, as before');
select pg_temp.check((select prosrc from pg_proc where oid = 'public.claim_assign_notices(integer)'::regprocedure) like '%rs.tell_assigned%'
  and (select prosrc from pg_proc where oid = 'public.claim_assign_notices(integer)'::regprocedure) not like '%turned_on%',
  'notices follow being told, not reminders (shared_lists.sql tries it)');

rollback;
