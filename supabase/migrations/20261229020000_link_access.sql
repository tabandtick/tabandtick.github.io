-- Anyone with the link can join, as Google Docs' "General access": in the share dialog, a
-- list's owner chooses between Restricted (as until now, and to start: only people added
-- can open it) and Anyone with the link, as an editor or a viewer. Then someone who opens
-- the link, logged in with Google, joins the list as that, as if they'd been added by their
-- Google account's email (verified by Google, as join_lists goes by). The list's people see
-- that they joined with the link.
--
-- The link has a key of its own, a random secret, as well as the list's id: the link
-- without it still only opens the list for its people, as before. A new key is made each
-- time the owner turns it on, so turning it off and on again makes a new link, and the old
-- one no longer lets anyone join. Changing the role keeps the key. Turning it off stops
-- new joins; nobody who joined is taken out. The list's people can see the key, to copy
-- the link, as in Google Docs; nobody else can, and a wrong key, a link turned off and a
-- list that doesn't exist look the same, so the link says nothing of the list before
-- joining.
--
-- Against abuse: each person can join 20 lists a day with links, and 50 people a day can
-- join any one list with its link; a list with 100 people (invites included) takes no one
-- more by its link. The record of who joined what with a link, kept for those limits, is
-- deleted after two days.

-- Quick: new tables, a new column with a default, and functions, but list_members is
-- waited for: if it's busy for long, this stops, and can be run again.
set local lock_timeout = '3s';

create table public.list_links (
  list_id    uuid primary key references public.lists on delete cascade,
  role       text not null check (role in ('editor', 'viewer')),
  key        text not null unique check (length(key) between 20 and 64),
  created_at timestamptz not null default now()
);
alter table public.list_links enable row level security;
revoke all on public.list_links from anon, authenticated;
grant select on public.list_links to authenticated;
grant select, insert, update, delete on public.list_links to service_role;
create policy "members see the link" on public.list_links for select to authenticated using (public.is_member(list_id));

create table public.link_joins (
  id      bigint generated always as identity primary key,
  list_id uuid not null references public.lists on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  at      timestamptz not null default now()
);
create index link_joins_user on public.link_joins (user_id, at);
create index link_joins_list on public.link_joins (list_id, at);
alter table public.link_joins enable row level security;
revoke all on public.link_joins from anon, authenticated;
grant select, insert, update, delete on public.link_joins to service_role;

-- Who joined with the link, for the list's people to see: only someone who has joined (so
-- not an invite a page adds)
alter table public.list_members add column via_link boolean not null default false
  constraint list_members_via_link check (not via_link or user_id is not null);

-- ---- The owner turns it on, as an editor or a viewer (role), or off (null): the key, or null
create function public.set_link_access(l uuid, role text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare kept text;
begin
  if not public.is_owner(l) then raise exception 'only the owner' using errcode = '42501'; end if;
  if set_link_access.role is null then
    delete from public.list_links k where k.list_id = l;
    return null;
  end if;
  if set_link_access.role not in ('editor', 'viewer') then raise exception 'editor or viewer' using errcode = '22023'; end if;
  insert into public.list_links as k (list_id, role, key) values (l, set_link_access.role, replace(gen_random_uuid()::text, '-', ''))
  on conflict (list_id) do update set role = excluded.role
  returning k.key into kept;
  return kept;
end;
$$;

-- ---- Joining with the link: your role in the list, as it is now. Someone in it already,
-- or invited by their email, is as they were (an invite is taken up, as join_lists does).
-- One link join at a time for each list, so its limits hold.
create function public.join_by_link(l uuid, key text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  mail text;
  joins text;
  was_role text;
  was_user uuid;
begin
  if me is null then raise exception 'signed out' using errcode = 'PT401'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('public.join_by_link'), pg_catalog.hashtext(l::text));
  select k.role into joins from public.list_links k where k.list_id = l and k.key = join_by_link.key;
  if not found then raise exception 'no such link' using errcode = 'PT404'; end if;
  select lower(i.identity_data->>'email') into mail from auth.identities i
  where i.user_id = me and i.provider = 'google' and coalesce((i.identity_data->>'email_verified')::boolean, false)
  order by i.last_sign_in_at desc nulls last, i.created_at desc
  limit 1;
  if mail is null then raise exception 'needs a Google sign-in' using errcode = 'PT403'; end if;
  select m.role, m.user_id into was_role, was_user from public.list_members m
  where m.list_id = l and (m.user_id = me or m.email = mail)
  order by m.user_id = me desc nulls last
  limit 1;
  if found then
    if was_user is null then
      update public.list_members m set user_id = me where m.list_id = l and m.email = mail and m.user_id is null;
    elsif was_user <> me then
      raise exception 'that email is someone else''s here' using errcode = 'PT409';
    end if;
    return was_role;
  end if;
  if (select count(*) from public.link_joins j where j.user_id = me and j.at > now() - interval '1 day') >= 20
     or (select count(*) from public.link_joins j where j.list_id = l and j.at > now() - interval '1 day') >= 50 then
    raise exception 'too many joins' using errcode = 'PT429';
  end if;
  if (select count(*) from public.list_members m where m.list_id = l) >= 100 then raise exception 'full' using errcode = 'PT409'; end if;
  insert into public.list_members (list_id, email, user_id, role, invited_by, notify, via_link)
  values (l, mail, me, joins, null, false, true);
  insert into public.link_joins (list_id, user_id) values (l, me);
  return joins;
end;
$$;

-- ---- A list's people, as in …_people_photos.sql, and whether each joined with the link
drop function public.list_people(uuid);
create function public.list_people(l uuid)
returns table (email text, name text, photo text, role text, joined boolean, user_id uuid, via_link boolean)
language sql stable security definer set search_path = '' as $$
  select m.email,
         coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', ''),
         coalesce(u.raw_user_meta_data->>'avatar_url', u.raw_user_meta_data->>'picture', ''),
         m.role, m.user_id is not null, m.user_id, m.via_link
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

revoke all on function public.set_link_access(uuid, text), public.join_by_link(uuid, text), public.list_people(uuid) from public, anon, authenticated;
grant execute on function public.set_link_access(uuid, text), public.join_by_link(uuid, text), public.list_people(uuid) to authenticated;

select cron.schedule(
  'forget-old-link-joins',
  '40 3 * * *',
  $$delete from public.link_joins where at < now() - interval '2 days'$$
);
