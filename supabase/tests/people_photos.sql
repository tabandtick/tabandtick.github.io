-- Names and pictures before someone opens a list (…_people_photos.sql): Alex shares Party
-- with Sam, who uses Tab & Tick, and with Pat, Kim and Lee, as far as Tab & Tick can tell
-- don't: nobody has Pat's email; Kim's is on Eve's Google sign-in, but not verified, and
-- on an email sign-in of Eve's; Lee's is an account's with no Google sign-in. Alex sees
-- Sam's name and picture at once, still as not having joined, and nothing more of the
-- others; Eve, not in it, sees none of it.
-- Run against the local database (supabase db start), which it leaves unchanged:
--   docker exec -i supabase_db_tabandtick psql -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null < supabase/tests/people_photos.sql
begin;

create function pg_temp.be(who text) returns void language plpgsql as $$
declare id uuid := case who when 'alex' then '70000000-0000-0000-0000-000000000001'
                            when 'sam'  then '70000000-0000-0000-0000-000000000002'
                            when 'eve'  then '70000000-0000-0000-0000-000000000003' end;
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated', 'email', who || '@photos.example')::text, true);
end $$;

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAILED: %', what; end if;
  raise notice 'ok: %', what;
end $$;

grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('70000000-0000-0000-0000-000000000001', 'alex@photos.example', '{"full_name":"Alex","avatar_url":"https://x/alex.png"}', 'authenticated', 'authenticated'),
  ('70000000-0000-0000-0000-000000000002', 'sam@photos.example',  '{"full_name":"Sam","avatar_url":"https://x/sam.png"}', 'authenticated', 'authenticated'),
  ('70000000-0000-0000-0000-000000000003', 'eve@photos.example',  '{"full_name":"Eve","avatar_url":"https://x/eve.png"}', 'authenticated', 'authenticated'),
  ('70000000-0000-0000-0000-000000000004', 'lee@photos.example',  '{"full_name":"Lee","avatar_url":"https://x/lee.png"}', 'authenticated', 'authenticated');
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('g-p-alex', '70000000-0000-0000-0000-000000000001', '{"email":"alex@photos.example","email_verified":true}', 'google'),
  ('g-p-sam',  '70000000-0000-0000-0000-000000000002', '{"email":"Sam@Photos.example","email_verified":true}', 'google'),
  ('g-p-eve',  '70000000-0000-0000-0000-000000000003', '{"email":"kim@photos.example","email_verified":false}', 'google'),
  ('e-p-eve',  '70000000-0000-0000-0000-000000000003', '{"email":"kim@photos.example","email_verified":true}', 'email');

-- Alex makes Party, and shares it with Sam (by Sam's email in lower case, as the page sends
-- it), Pat and Kim to change, and Lee to view
select pg_temp.be('alex');
insert into public.lists (id, title) values ('71000000-0000-0000-0000-000000000001', 'Party');
insert into public.list_members (list_id, email) values
  ('71000000-0000-0000-0000-000000000001', 'sam@photos.example'),
  ('71000000-0000-0000-0000-000000000001', 'pat@photos.example'),
  ('71000000-0000-0000-0000-000000000001', 'kim@photos.example');
insert into public.list_members (list_id, email, role) values ('71000000-0000-0000-0000-000000000001', 'lee@photos.example', 'viewer');
create temp view people as select * from public.list_people('71000000-0000-0000-0000-000000000001');
grant select on people to authenticated;
select pg_temp.check((select name || ' ' || photo from people where email = 'sam@photos.example') = 'Sam https://x/sam.png',
  'Alex sees Sam''s name and picture before Sam has opened it');
select pg_temp.check((select not joined and user_id is null and role = 'editor' from people where email = 'sam@photos.example'),
  '...still as not having joined, with no user ID');
select pg_temp.check((select string_agg(email || ' [' || name || '] [' || photo || '] ' || joined || ' ' || coalesce(user_id::text, '-') || ' ' || role, ', ' order by email) from people where email <> 'sam@photos.example')
  = 'alex@photos.example [Alex] [https://x/alex.png] true 70000000-0000-0000-0000-000000000001 owner, '
    'kim@photos.example [] [] false - editor, lee@photos.example [] [] false - viewer, pat@photos.example [] [] false - editor',
  'and nothing more of Pat, Kim or Lee (nor of Eve, by Kim''s email), and Alex as before');
reset role;

-- Eve, not in it, sees no one in it
select pg_temp.be('eve');
select pg_temp.check((select count(*) from people) = 0, 'Eve sees nobody in Party');
reset role;

-- Sam opens it: the same name and picture, joined now
select pg_temp.be('sam');
select pg_temp.check(public.join_lists() = 1, 'Sam joins Party');
reset role;
select pg_temp.be('alex');
select pg_temp.check((select name || ' ' || photo || ' ' || joined || ' ' || user_id from people where email = 'sam@photos.example')
  = 'Sam https://x/sam.png true 70000000-0000-0000-0000-000000000002', 'Alex sees Sam has joined, with the same name and picture');
reset role;

rollback;
