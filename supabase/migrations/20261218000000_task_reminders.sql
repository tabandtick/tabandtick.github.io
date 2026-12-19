-- A reminder at a time of your own for one task, on the day it's due, in place of the
-- one at the time you chose for all tasks. Google's API has no time for a task, so the
-- time is kept here: with Google's ids for the task and its list, and nothing else of
-- the task. When the time comes, the task is read from Google Tasks, to see that it's
-- still due that day and not done, and for its title (functions/reminders).

create table public.task_reminders (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users on delete cascade,
  tasklist   text not null check (length(tasklist) between 1 and 200),
  task       text not null check (length(task) between 1 and 200),
  at_minute  smallint not null check (at_minute between 0 and 1439), -- after midnight
  updated_at timestamptz not null default now(),
  constraint task_reminders_user_id_task_key unique (user_id, task)
);

-- Which devices have had which, and on what day there: once a day each
create table public.task_reminders_sent (
  reminder_id uuid not null references public.task_reminders on delete cascade,
  device_id   uuid not null references public.reminder_devices on delete cascade,
  day         date not null,
  primary key (reminder_id, device_id)
);

alter table public.task_reminders enable row level security;
alter table public.task_reminders_sent enable row level security;
revoke all on public.task_reminders, public.task_reminders_sent from anon, authenticated;
grant select (tasklist, task, at_minute) on public.task_reminders to authenticated;
grant select, insert, update, delete on public.task_reminders, public.task_reminders_sent to service_role;
create policy "your own times" on public.task_reminders for select to authenticated using (user_id = (select auth.uid()));

-- Sets a task's time (minutes after midnight), or with no time takes it off
create function public.set_task_reminder(tasklist text, task text, at_minute integer default null) returns void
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
  if at_minute not between 0 and 1439 or coalesce(length(tasklist), 0) not between 1 and 200 or coalesce(length(task), 0) not between 1 and 200 then
    raise exception 'bad_time';
  end if;
  if (select count(*) from public.task_reminders r where r.user_id = me) >= 2000 then raise exception 'too_many'; end if;
  insert into public.task_reminders (user_id, tasklist, task, at_minute)
  values (me, tasklist, task, at_minute)
  on conflict on constraint task_reminders_user_id_task_key do update set tasklist = excluded.tasklist, at_minute = excluded.at_minute, updated_at = now()
  returning id into kept;
  delete from public.task_reminders_sent s where s.reminder_id = kept; -- a new time today is for today too
end;
$$;

-- Takes the task reminders whose time has come today, on each device of their account,
-- there, and marks them sent there today, so no other run takes them. As claim_reminders:
-- up to two hours late still counts, and only time zones Postgres knows.
create function public.claim_task_reminders(how_many integer default 50)
returns table (reminder uuid, id uuid, google_sub text, tasklist text, task text, at_minute smallint, kind text, address text, keys jsonb, day date)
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
  select r.id, d.id, public.google_sub_of(r.user_id), r.tasklist, r.task, r.at_minute, d.kind, d.address, d.keys, m.day
  from marked m
  join public.task_reminders r on r.id = m.reminder_id
  join public.reminder_devices d on d.id = m.device_id;
end;
$$;

-- The tasks of that Google account that have a time of their own: left out of the
-- reminder for all tasks, so they aren't reminded of twice
create function public.timed_tasks(sub text) returns setof text
language sql stable security definer set search_path = '' as $$
  select r.task from public.task_reminders r
  join auth.identities i on i.user_id = r.user_id and i.provider = 'google'
  where i.provider_id = sub;
$$;

revoke all on function public.set_task_reminder(text, text, integer), public.claim_task_reminders(integer), public.timed_tasks(text) from public, anon, authenticated;
grant execute on function public.set_task_reminder(text, text, integer) to authenticated;
grant execute on function public.claim_task_reminders(integer), public.timed_tasks(text) to service_role;

-- A time unchanged for over a year is for a task long done with
select cron.schedule(
  'forget-old-task-reminders',
  '50 3 * * *',
  $$delete from public.task_reminders where updated_at < now() - interval '13 months'$$
);
