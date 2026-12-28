-- Someone you've just shared a list with is shown by their name and picture straight
-- away, as in Google Docs, if they already use Tab & Tick: until now only their email
-- was, until they opened it. They're still shown as not having joined (joined false, no
-- user ID). Someone is taken to use Tab & Tick by the same rule join_lists() goes by: a
-- Google sign-in whose email, verified by Google, is the invite's (identities.email is
-- lower(identity_data->>'email'), kept so by Supabase's auth). Nothing more is said of an
-- email nobody uses Tab & Tick with. Still for the list's members only, and otherwise as
-- in …_list_people_ids.sql.
create or replace function public.list_people(l uuid)
returns table (email text, name text, photo text, role text, joined boolean, user_id uuid)
language sql stable security definer set search_path = '' as $$
  select m.email,
         coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', ''),
         coalesce(u.raw_user_meta_data->>'avatar_url', u.raw_user_meta_data->>'picture', ''),
         m.role, m.user_id is not null, m.user_id
  from public.list_members m
  left join lateral (
    select i.user_id from auth.identities i
    where m.user_id is null and i.email = m.email and i.provider = 'google'
      and coalesce((i.identity_data->>'email_verified')::boolean, false)
    order by i.last_sign_in_at desc nulls last, i.created_at desc
    limit 1
  ) invited on true
  left join auth.users u on u.id = coalesce(m.user_id, invited.user_id)
  where m.list_id = l and public.is_member(l)
  order by m.role = 'owner' desc, m.created_at;
$$;
revoke all on function public.list_people(uuid) from public, anon;
grant execute on function public.list_people(uuid) to authenticated;
