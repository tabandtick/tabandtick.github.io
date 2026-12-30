-- A task's own reminder on a day before its date, as "remind me the day before at 18:00":
-- beside the reminder time's chip, its day: on the day (as before), the day before, two
-- days before or a week before. It's kept as days before the date, not as a date, so it
-- moves with the date, as the time does. On the day, it's in place of the reminder at the
-- time for all tasks, as before; on a day before, the task is still reminded of on its day
-- with the rest. A reminder time is its setter's alone, in a shared list too: see
-- …_task_reminders.sql.

-- Quick, but it waits for task_reminders: if it's busy for long, this stops, and can be
-- run again.
set local lock_timeout = '3s';

alter table public.task_reminders add column days_before smallint not null default 0 check (days_before between 0 and 28);
grant select (days_before) on public.task_reminders to authenticated;

-- As before, with days_before: how many days before the task's date to remind of it (0 on
-- the day). Left out (as a page from before this does), a time already set keeps its day,
-- and a new one is on the day.
drop function public.set_task_reminder(text, text, integer);
create function public.set_task_reminder(tasklist text, task text, at_minute integer default null, days_before integer default null) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  kept uuid;
begin
  if me is null then raise exception 'signed_out'; end if;
  if at_minute is null then
    delete from public.task_reminders r where r.user_id = me and r.task = set_task_reminder.task;
    return;
  end if;
  if at_minute not between 0 and 1439 or coalesce(length(tasklist), 0) not between 1 and 200 or coalesce(length(task), 0) not between 1 and 200
     or set_task_reminder.days_before not between 0 and 28 then
    raise exception 'bad_time';
  end if;
  if (select count(*) from public.task_reminders r where r.user_id = me) >= 2000 then raise exception 'too_many'; end if;
  insert into public.task_reminders as r (user_id, tasklist, task, at_minute, days_before)
  values (me, tasklist, task, at_minute, coalesce(set_task_reminder.days_before, 0))
  on conflict on constraint task_reminders_user_id_task_key do update
    set tasklist = excluded.tasklist, at_minute = excluded.at_minute, days_before = coalesce(set_task_reminder.days_before, r.days_before), updated_at = now()
  returning r.id into kept;
  delete from public.task_reminders_sent s where s.reminder_id = kept; -- a new time today is for today too
end;
$$;

-- As before, saying how many days before its date each is (functions/reminders checks the
-- task is due that many days after the day it's sent)
drop function public.claim_task_reminders(integer);
create function public.claim_task_reminders(how_many integer default 50)
returns table (reminder uuid, id uuid, google_sub text, tasklist text, task text, at_minute smallint, kind text, address text, keys jsonb, day date, days_before smallint)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select r.id as rid, d.id as did, here.local_now::date as day
    from public.task_reminders r
    join public.reminder_devices d on d.user_id = r.user_id
    join pg_catalog.pg_timezone_names z on z.name = d.time_zone
    cross join lateral (select (now() at time zone 'UTC') + z.utc_offset as local_now) here
    left join public.reminder_settings s on s.user_id = r.user_id
    where coalesce(s.turned_on, true)
      and extract(hour from here.local_now) * 60 + extract(minute from here.local_now) between r.at_minute and r.at_minute + 119
      and not exists (select 1 from public.task_reminders_sent x where x.reminder_id = r.id and x.device_id = d.id and x.day = here.local_now::date)
    order by r.id, d.id
    limit how_many
  ), marked as (
    insert into public.task_reminders_sent as s (reminder_id, device_id, day)
    select due.rid, due.did, due.day from due
    on conflict (reminder_id, device_id) do update set day = excluded.day where s.day is distinct from excluded.day
    returning s.reminder_id, s.device_id, s.day
  )
  select r.id, d.id, public.google_sub_of(r.user_id), r.tasklist, r.task, r.at_minute, d.kind, d.address, d.keys, m.day, r.days_before
  from marked m
  join public.task_reminders r on r.id = m.reminder_id
  join public.reminder_devices d on d.id = m.device_id;
end;
$$;

-- The tasks reminded of at a time of their own on their day, left out of the reminder for
-- all tasks then. One reminded of on a day before is still reminded of on its day.
create or replace function public.timed_tasks(sub text) returns setof text
language sql stable security definer set search_path = '' as $$
  select r.task from public.task_reminders r
  join auth.identities i on i.user_id = r.user_id and i.provider = 'google'
  where i.provider_id = sub and r.days_before = 0;
$$;

revoke all on function public.set_task_reminder(text, text, integer, integer), public.claim_task_reminders(integer), public.timed_tasks(text) from public, anon, authenticated;
grant execute on function public.set_task_reminder(text, text, integer, integer) to authenticated;
grant execute on function public.claim_task_reminders(integer), public.timed_tasks(text) to service_role;
