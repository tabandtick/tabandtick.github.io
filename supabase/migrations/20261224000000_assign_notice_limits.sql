-- Telling someone of tasks given to them, without a flood. …_assignees.sql made a notice
-- and woke the reminders function for every task given, so one change giving someone 200
-- tasks, or one task given back and forth, sent them a push each time. Now:
-- - the function is woken once for each change, however many tasks it gives;
-- - a task given to someone else, or nobody, before its notice went takes the notice with
--   it: the first person isn't told, and there's only ever one notice for each task;
-- - each person is told at most once a minute, and tasks given together by the same person
--   in the same list go as one push ("Wash up and 11 more"): claim_assign_notices.
-- Also: someone can't leave a list just as a task in it is given to them and keep it, and
-- in case they did before, nobody who has left is told, nor holds back others' reminders.

-- The old trigger goes first, as dropping it takes tasks to itself: a task being given
-- meanwhile finishes before this starts, rather than the two waiting on each other. Not
-- for long: if tasks is busy, this stops, and can be run again.
set local lock_timeout = '10s';
drop trigger tell_assignee on public.tasks;

-- ---- One notice for each task, found by its task (deleting a task deletes its notice)

delete from public.assign_notices a using public.assign_notices b
where a.list_id = b.list_id and a.task_id = b.task_id and a.id < b.id;
create unique index assign_notices_task on public.assign_notices (list_id, task_id);

-- When each person was last told, so they're told at most once a minute
create table public.assign_notices_sent (
  user_id uuid primary key references auth.users on delete cascade,
  sent_at timestamptz not null
);
alter table public.assign_notices_sent enable row level security;
revoke all on public.assign_notices_sent from anon, authenticated;
grant select, insert, update, delete on public.assign_notices_sent to service_role;

-- ---- Only someone in the list can be given one of its tasks, as before. Their place in
-- it is now locked till the change is saved, so they can't leave meanwhile and keep the
-- task: leaving waits, and then unassign_leaver sees the task as theirs and gives it back.

create or replace function public.assignee_is_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.assignee is not null and (tg_op = 'INSERT' or new.assignee is distinct from old.assignee) then
    perform 1 from public.list_members m where m.list_id = new.list_id and m.user_id = new.assignee for key share;
    if not found then raise exception 'not in this list' using errcode = 'check_violation'; end if;
  end if;
  return new;
end;
$$;

-- Tasks left with someone who had left the list, as could happen before: nobody's, as
-- unassign_leaver would have made them
update public.tasks t set assignee = null
where t.assignee is not null
  and not exists (select 1 from public.list_members m where m.list_id = t.list_id and m.user_id = t.assignee);

-- ---- A notice for each task given to someone by someone else, made once for each change
-- (for the statement, not each row). The reminders function is woken at once, unless the
-- person was told in the last minute: then the next minute's run tells them of it all.

create or replace function public.tell_assignee() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  given uuid[];
begin
  if tg_op = 'UPDATE' then
    -- Most changes aren't to who a task is for
    if not exists (select 1 from new_rows n join old_rows o on o.list_id = n.list_id and o.id = n.id
                   where n.assignee is distinct from o.assignee) then
      return null;
    end if;
    -- Given to someone else, or nobody, before its notice went: that notice goes
    delete from public.assign_notices a
    using new_rows n join old_rows o on o.list_id = n.list_id and o.id = n.id
    where a.list_id = n.list_id and a.task_id = n.id and n.assignee is distinct from o.assignee;
    with added as (
      insert into public.assign_notices (list_id, task_id, user_id, by_user)
      select n.list_id, n.id, n.assignee, me
      from new_rows n join old_rows o on o.list_id = n.list_id and o.id = n.id
      where n.assignee is not null and n.assignee is distinct from me and n.assignee is distinct from o.assignee
      on conflict (list_id, task_id) do update set user_id = excluded.user_id, by_user = excluded.by_user, created_at = excluded.created_at
      returning user_id
    )
    select array_agg(distinct added.user_id) into given from added;
  else
    with added as (
      insert into public.assign_notices (list_id, task_id, user_id, by_user)
      select n.list_id, n.id, n.assignee, me
      from new_rows n
      where n.assignee is not null and n.assignee is distinct from me
      on conflict (list_id, task_id) do update set user_id = excluded.user_id, by_user = excluded.by_user, created_at = excluded.created_at
      returning user_id
    )
    select array_agg(distinct added.user_id) into given from added;
  end if;
  if exists (select 1 from unnest(given) g(user_id)
             where not exists (select 1 from public.assign_notices_sent s where s.user_id = g.user_id and s.sent_at > now() - interval '50 seconds')) then
    perform public.wake_reminders(); -- now, not at the next minute
  end if;
  return null;
end;
$$;

create trigger tell_assignee_insert after insert on public.tasks
  referencing new table as new_rows for each statement execute function public.tell_assignee();
create trigger tell_assignee_update after update on public.tasks
  referencing old table as old_rows new table as new_rows for each statement execute function public.tell_assignee();

-- ---- The notices to send: everything waiting for up to how_many people not told in the
-- last minute (one run at a time, so nobody is told twice in it), one for each list and
-- person who gave them, naming the newest task and how many there are (tasks; task_id is
-- the newest's id here, which stays the same once their Google list has it). For every
-- device of the person's that takes reminders, as before: none if they've turned reminders
-- off, and one is dropped if its task has since been given to someone else, done or
-- deleted, if it's more than ten minutes old, or if the person has left the list. Notices
-- none of whose people can be told are dropped, and the next ones are looked at, so this
-- answers none only when there's nothing more to send now. list and task are as the
-- person's page knows them: their Google list's, or the server's ('cloud:').

drop function public.claim_assign_notices(integer);

create function public.claim_assign_notices(how_many integer default 20)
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
    where coalesce(rs.turned_on, true);
    if found then return; end if;
  end loop;
end;
$$;

-- ---- Reminders on a task's day go to the person it's for, if they're still in its list
-- (if not, it's everyone's again). Found through the account's copies of shared lists,
-- which are kept by person, so no index on google_copy_tasks by person alone is needed.

create or replace function public.assigned_elsewhere(sub text) returns setof text
language sql stable security definer set search_path = '' as $$
  select ct.google_id from auth.identities i
  join public.google_copies g on g.user_id = i.user_id
  join public.google_copy_tasks ct on ct.list_id = g.list_id and ct.user_id = g.user_id
  join public.tasks t on t.list_id = ct.list_id and t.id = ct.task_id
  where i.provider = 'google' and i.provider_id = sub and ct.google_id is not null
    and t.assignee is not null and t.assignee <> ct.user_id
    and exists (select 1 from public.list_members m where m.list_id = t.list_id and m.user_id = t.assignee);
$$;

revoke all on function public.assignee_is_member(), public.tell_assignee(), public.claim_assign_notices(integer), public.assigned_elsewhere(text)
  from public, anon, authenticated;
grant execute on function public.claim_assign_notices(integer), public.assigned_elsewhere(text) to service_role;
