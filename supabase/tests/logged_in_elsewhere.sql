-- Whether an account is logged in somewhere else (…_logged_in_elsewhere.sql), against a
-- local Supabase: as the other tests here. Nothing's kept.
begin;
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000e1', 'elsewhere-1@example.com'), ('00000000-0000-4000-8000-0000000000e2', 'elsewhere-2@example.com');
insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-0000000000e1', now(), now()),
  ('00000000-0000-4000-8000-0000000000f2', '00000000-0000-4000-8000-0000000000e2', now(), now());
set local role service_role;
do $$ begin
  assert not public.logged_in_elsewhere('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000f1'), 'only here: someone else''s session doesn''t count';
end $$;
reset role;
insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('00000000-0000-4000-8000-0000000000f3', '00000000-0000-4000-8000-0000000000e1', now() - interval '90 days', now() - interval '40 days');
do $$ begin
  assert not public.logged_in_elsewhere('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000f1'), 'one unused for 40 days doesn''t count';
  update auth.sessions set refreshed_at = (now() - interval '2 days') at time zone 'utc' where id = '00000000-0000-4000-8000-0000000000f3';
  assert public.logged_in_elsewhere('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000f1'), 'one used two days ago does';
  update auth.sessions set not_after = now() - interval '1 day' where id = '00000000-0000-4000-8000-0000000000f3';
  assert not public.logged_in_elsewhere('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000f1'), 'one that has ended doesn''t';
end $$;
do $$ begin
  assert not has_function_privilege('authenticated', 'public.logged_in_elsewhere(uuid, uuid)', 'execute'), 'nobody''s browser can ask';
  assert not has_function_privilege('anon', 'public.logged_in_elsewhere(uuid, uuid)', 'execute'), 'nobody''s browser can ask';
end $$;
rollback;
