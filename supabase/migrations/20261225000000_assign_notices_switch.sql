-- Two switches, not one. Until now, turning reminders off (reminder_settings.turned_on)
-- also stopped you being told when someone assigns you a task in a shared list. Now that
-- has a switch of its own, tell_assigned, under Reminders in the account menu, and each
-- works without the other: reminders on a task's day and at its own time follow turned_on
-- alone (claim_reminders, claim_task_reminders, unchanged), being told follows
-- tell_assigned alone (claim_assign_notices, below).
--
-- Nobody notices a change: whoever had turned reminders off had silenced these too, so
-- their tell_assigned starts off; everyone else's, and anyone new's, starts on, as before.
-- A page or function from before this leaves tell_assigned as it is.

-- Quick (a column with a fixed default changes no rows on disk), but it waits for the
-- table, and what's after it waits too: if it's busy for long, this stops, and can be run
-- again.
set local lock_timeout = '3s';

alter table public.reminder_settings add column tell_assigned boolean not null default true;

update public.reminder_settings set tell_assigned = false where not turned_on;

-- ---- As in …_assign_notice_limits.sql, but for the person's tell_assigned, not turned_on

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

revoke all on function public.claim_assign_notices(integer) from public, anon, authenticated;
grant execute on function public.claim_assign_notices(integer) to service_role;
