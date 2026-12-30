-- Muting one shared list, as Mute notifications does in Google Chat: in a shared list's menu,
-- "Mute notifications" stops what Tab & Tick sends you because of that list, and only that
-- list, on your phones and browsers:
-- - being told someone assigned you a task in it (claim_assign_notices);
-- - being told you've been made its owner (claim_owner_notices);
-- - the reminder on a task's day, and on its deadline's (assigned_elsewhere, which leaves
--   them out, as it does a list you can only view; the extension leaves them out too).
-- A reminder at a time you set yourself on one of its tasks still comes: you asked for that
-- one. Nobody else in the list is told you've muted it, and it changes nothing for them.
-- "Unmute notifications" puts it back. Leaving the list forgets it, so being invited again
-- starts unmuted. Your other lists, and your switches under Reminders, are as they were.

-- Quick: one new table, and functions replaced, but the trigger waits for list_members: if
-- it's busy for long, this stops, and can be run again.
set local lock_timeout = '3s';

create table public.list_mutes (
  list_id    uuid not null references public.lists on delete cascade,
  user_id    uuid not null references auth.users on delete cascade,
  created_at timestamptz not null default now(),
  primary key (list_id, user_id)
);
create index list_mutes_user on public.list_mutes (user_id);
alter table public.list_mutes enable row level security;
-- Each person sees only their own: whether you've muted a list is yours alone. It's changed
-- only through set_list_muted, below.
revoke all on public.list_mutes from anon, authenticated;
grant select on public.list_mutes to authenticated;
grant select, insert, update, delete on public.list_mutes to service_role;
create policy "your own mutes" on public.list_mutes for select to authenticated using (user_id = (select auth.uid()));

-- Mutes the list for you (muted true), or unmutes it: only a list you're in
create function public.set_list_muted(l uuid, muted boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'signed_out' using errcode = '42501'; end if;
  if muted is null then raise exception 'say which' using errcode = '22023'; end if;
  if not muted then
    delete from public.list_mutes x where x.list_id = l and x.user_id = me;
    return;
  end if;
  perform 1 from public.list_members m where m.list_id = l and m.user_id = me for share; -- not leaving meanwhile
  if not found then raise exception 'not in this list' using errcode = 'P0002'; end if;
  insert into public.list_mutes (list_id, user_id) values (l, me) on conflict do nothing;
end;
$$;

-- Leaving a list, or being taken out of it, forgets that you'd muted it
create function public.forget_mute() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.list_mutes x using old_rows o where x.list_id = o.list_id and x.user_id = o.user_id;
  return null;
end;
$$;
create trigger forget_mute after delete on public.list_members
  referencing old table as old_rows for each statement execute function public.forget_mute();

-- ---- What's sent, as before, but nothing for a list its person has muted. As in
-- …_assign_notices_switch.sql:
create or replace function public.claim_assign_notices(how_many integer default 20)
returns table (notice bigint, device uuid, kind text, address text, keys jsonb, title text, list_title text, by_name text, list text, task text,
               by_user uuid, tasks integer, task_id text)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare taken bigint[];
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('public.claim_assign_notices'));
  delete from public.assign_notices_sent s where s.sent_at < now() - interval '1 hour';
  loop
    select array_agg(x.id) into taken from (
      select n.id from public.assign_notices n
      where n.user_id in (
        select w.user_id from public.assign_notices w
        where not exists (select 1 from public.assign_notices_sent s where s.user_id = w.user_id and s.sent_at > now() - interval '50 seconds')
        group by w.user_id order by min(w.id) limit how_many)
      for update skip locked) x;
    if taken is null then return; end if;
    return query
    with claimed as (
      delete from public.assign_notices n where n.id = any (taken)
      returning n.id, n.list_id, n.task_id, n.user_id, n.by_user, n.created_at
    ), still as (
      select c.id, c.list_id, c.task_id, c.user_id, c.by_user, t.title
      from claimed c
      join public.tasks t on t.list_id = c.list_id and t.id = c.task_id
      where t.assignee = c.user_id and t.deleted_at is null and t.status = 'needsAction'
        and c.created_at > now() - interval '10 minutes'
        and exists (select 1 from public.list_members m where m.list_id = c.list_id and m.user_id = c.user_id)
        and not exists (select 1 from public.list_mutes x where x.list_id = c.list_id and x.user_id = c.user_id)
    ), together as (
      select s.user_id, s.by_user, s.list_id, max(s.id) as newest, count(*)::integer as many
      from still s group by s.user_id, s.by_user, s.list_id
    ), told as (
      insert into public.assign_notices_sent (user_id, sent_at)
      select distinct g.user_id, now() from together g
      on conflict (user_id) do update set sent_at = excluded.sent_at
    )
    select g.newest, d.id, d.kind, d.address, d.keys, s.title, l.title,
           coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', ''),
           case when gc.tasklist is not null and gc.wanted and gc.state = 'on' then gc.tasklist else 'cloud:' || g.list_id::text end,
           case when gc.tasklist is not null and gc.wanted and gc.state = 'on' then ct.google_id else s.task_id end,
           g.by_user, g.many, s.task_id
    from together g
    join still s on s.id = g.newest
    join public.lists l on l.id = g.list_id
    join public.reminder_devices d on d.user_id = g.user_id
    left join public.reminder_settings rs on rs.user_id = g.user_id
    left join auth.users u on u.id = g.by_user
    left join public.google_copies gc on gc.list_id = g.list_id and gc.user_id = g.user_id
    left join public.google_copy_tasks ct on ct.list_id = g.list_id and ct.user_id = g.user_id and ct.task_id = s.task_id
    where coalesce(rs.tell_assigned, true);
    if found then return; end if;
  end loop;
end;
$$;

-- As in …_make_owner.sql:
create or replace function public.claim_owner_notices(how_many integer default 20)
returns table (notice bigint, list_id uuid, list_title text, by_name text, by_email text, devices jsonb)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare taken bigint[];
begin
  loop
    select array_agg(x.id) into taken from (
      select n.id from public.owner_notices n order by n.id limit how_many for update skip locked) x;
    if taken is null then return; end if;
    return query
    with claimed as (
      delete from public.owner_notices n where n.id = any (taken)
      returning n.id, n.list_id, n.user_id, n.by_user, n.created_at
    )
    select c.id, c.list_id, l.title,
           coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', ''), coalesce(u.email, '')::text,
           d.devices
    from claimed c
    join public.lists l on l.id = c.list_id and l.owner = c.user_id
    left join public.reminder_settings rs on rs.user_id = c.user_id
    left join auth.users u on u.id = c.by_user
    cross join lateral (
      select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'address', r.address, 'keys', r.keys) order by r.id) as devices
      from public.reminder_devices r where r.user_id = c.user_id
    ) d
    where c.created_at > now() - interval '10 minutes' and coalesce(rs.tell_shared, true) and d.devices is not null
      and not exists (select 1 from public.list_mutes x where x.list_id = c.list_id and x.user_id = c.user_id)
    order by c.id;
    if found then return; end if;
  end loop;
end;
$$;

-- As in …_viewers.sql: a task given to someone else, or in a list you can only view, and
-- now any task in a list you've muted, isn't reminded of on its day:
create or replace function public.assigned_elsewhere(sub text) returns setof text
language sql stable security definer set search_path = '' as $$
  select ct.google_id from auth.identities i
  join public.google_copies g on g.user_id = i.user_id
  join public.google_copy_tasks ct on ct.list_id = g.list_id and ct.user_id = g.user_id
  join public.tasks t on t.list_id = ct.list_id and t.id = ct.task_id
  where i.provider = 'google' and i.provider_id = sub and ct.google_id is not null
    and ((t.assignee is not null and t.assignee <> ct.user_id
          and exists (select 1 from public.list_members m where m.list_id = t.list_id and m.user_id = t.assignee))
      or exists (select 1 from public.list_members m where m.list_id = g.list_id and m.user_id = g.user_id and m.role = 'viewer')
      or exists (select 1 from public.list_mutes x where x.list_id = g.list_id and x.user_id = g.user_id));
$$;

revoke all on function public.set_list_muted(uuid, boolean), public.forget_mute(), public.claim_assign_notices(integer),
  public.claim_owner_notices(integer), public.assigned_elsewhere(text) from public, anon, authenticated;
grant execute on function public.set_list_muted(uuid, boolean) to authenticated;
grant execute on function public.claim_assign_notices(integer), public.claim_owner_notices(integer), public.assigned_elsewhere(text) to service_role;
