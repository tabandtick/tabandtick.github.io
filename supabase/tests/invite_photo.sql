-- The picture of whoever shared a list, for the email telling of it (…_invite_photo.sql):
-- claim_share_notices gives the link to their Google picture, as list_people does (Google's
-- avatar_url, or picture), or '' if they have none. Everything else it gives, and who can
-- claim, is as before (share_notices.sql tests the rest). The migration is run again first,
-- as on the live database, where the function is there already; nothing is kept.
-- Run against the local database, with the migration copied in first:
--   docker cp supabase/migrations/20261228020000_invite_photo.sql supabase_db_tabandtick:/tmp/invite_photo.sql
--   docker exec -i supabase_db_tabandtick psql -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null < supabase/tests/invite_photo.sql
begin;

create function pg_temp.be(who text) returns void language plpgsql as $$
declare id uuid := case who when 'alex' then 'e3000000-0000-0000-0000-000000000001'
                            when 'eve'  then 'e3000000-0000-0000-0000-000000000002'
                            when 'kit'  then 'e3000000-0000-0000-0000-000000000003' end;
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated', 'email', who || '@photo.example')::text, true);
end $$;

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAILED: %', what; end if;
  raise notice 'ok: %', what;
end $$;

grant execute on all functions in schema pg_temp to authenticated;

\i /tmp/invite_photo.sql

select pg_temp.check(not has_function_privilege('authenticated', 'public.claim_share_notices(integer, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.claim_share_notices(integer, boolean)', 'execute')
  and not has_function_privilege('public', 'public.claim_share_notices(integer, boolean)', 'execute')
  and has_function_privilege('service_role', 'public.claim_share_notices(integer, boolean)', 'execute'), 'still only the server claims invites to tell of');
select pg_temp.check(pg_get_function_result('public.claim_share_notices(integer, boolean)'::regprocedure)
  = 'TABLE(notice bigint, list_id uuid, email text, role text, list_title text, by_name text, by_email text, by_photo text, emailed boolean, devices jsonb)',
  'it gives the sharer''s picture as well as all it gave before');

-- wake_reminders asks the function through pg_net: here it does nothing
create or replace function public.wake_reminders() returns void language plpgsql security definer set search_path = '' as $$ begin end $$;

-- Alex's Google account gives avatar_url and picture (avatar_url first, as list_people
-- has it); Eve's only picture; Kit's neither
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('e3000000-0000-0000-0000-000000000001', 'alex@photo.example',
   '{"full_name":"Alex Morgan","avatar_url":"https://lh3.googleusercontent.com/a/alex=s96-c","picture":"https://lh3.googleusercontent.com/a/other"}', 'authenticated', 'authenticated'),
  ('e3000000-0000-0000-0000-000000000002', 'eve@photo.example', '{"name":"Eve","picture":"https://lh3.googleusercontent.com/a/eve=s96-c"}', 'authenticated', 'authenticated'),
  ('e3000000-0000-0000-0000-000000000003', 'kit@photo.example', '{"full_name":"Kit"}', 'authenticated', 'authenticated');

select pg_temp.be('alex');
insert into public.lists (id, title) values ('e4000000-0000-0000-0000-000000000001', 'Chores');
insert into public.list_members (list_id, email, role) values ('e4000000-0000-0000-0000-000000000001', 'sam@photo.example', 'viewer');
reset role;
select pg_temp.be('eve');
insert into public.lists (id, title) values ('e4000000-0000-0000-0000-000000000002', 'Garden');
insert into public.list_members (list_id, email) values ('e4000000-0000-0000-0000-000000000002', 'sam@photo.example');
reset role;
select pg_temp.be('kit');
insert into public.lists (id, title) values ('e4000000-0000-0000-0000-000000000003', 'Party');
insert into public.list_members (list_id, email) values ('e4000000-0000-0000-0000-000000000003', 'sam@photo.example');
reset role;

create temp table told as select * from public.claim_share_notices(20, true);
select pg_temp.check((select array_agg(by_name || ' ' || by_photo order by notice) from told)
  = array['Alex Morgan https://lh3.googleusercontent.com/a/alex=s96-c', 'Eve https://lh3.googleusercontent.com/a/eve=s96-c', 'Kit '],
  'each invite comes with its sharer''s Google picture (avatar_url, else picture), or none');
select pg_temp.check((select array_agg(role || ' ' || list_title || ' ' || by_email || ' ' || email || ' ' || emailed || ' ' || devices::text order by notice) from told)
  = array['viewer Chores alex@photo.example sam@photo.example true []', 'editor Garden eve@photo.example sam@photo.example true []', 'editor Party kit@photo.example sam@photo.example true []'],
  '...and all the rest as before');
select pg_temp.check((select count(*) from public.share_notices_sent where email = 'sam@photo.example') = 3 and not exists (select 1 from public.share_notices),
  '...each kept for the limits, once');

rollback;
