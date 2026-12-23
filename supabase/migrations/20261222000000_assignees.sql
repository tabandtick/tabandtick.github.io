-- Assigning a task in a shared list to one of its people, as Google Chat does in a space.
-- Tab & Tick's own: Google Tasks can't be told who a task is for, so it's kept here and
-- shown only by Tab & Tick. The person is told (assign_notices, sent by functions/
-- reminders), and only they are reminded of it on its day (assigned_elsewhere).

alter table public.tasks add column assignee uuid references auth.users on delete set null;
grant update (assignee) on public.tasks to authenticated;
create index tasks_assignee on public.tasks (assignee) where assignee is not null;

-- Only someone in the list, who has joined it, can be given one of its tasks
create function public.assignee_is_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.assignee is not null and (tg_op = 'INSERT' or new.assignee is distinct from old.assignee)
     and not exists (select 1 from public.list_members m where m.list_id = new.list_id and m.user_id = new.assignee) then
    raise exception 'not in this list' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger assignee_is_member before insert or update of assignee on public.tasks
  for each row execute function public.assignee_is_member();

-- Someone who leaves, or is removed, has their tasks there given back to no one
create function public.unassign_leaver() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.user_id is not null then
    update public.tasks set assignee = null where list_id = old.list_id and assignee = old.user_id;
  end if;
  return null;
end;
$$;
create trigger unassign_leaver after delete on public.list_members
  for each row execute function public.unassign_leaver();

-- Google's copies aren't behind when only who a task is for has changed, as Google
-- doesn't have that: see …_google_copies.sql, whose copies_behind still marks them for
-- new tasks.
create function public.copies_behind_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare changed uuid[];
begin
  select array_agg(distinct n.list_id) into changed
  from new_rows n join old_rows o on o.list_id = n.list_id and o.id = n.id
  where (n.parent, n.title, n.notes, n.due, n.deadline, n.status, n.completed, n.position, n.deleted_at)
    is distinct from (o.parent, o.title, o.notes, o.due, o.deadline, o.status, o.completed, o.position, o.deleted_at);
  if changed is null then return null; end if;
  update public.google_copies set dirty = true
  where list_id = any (changed) and wanted
    and user_id is distinct from nullif(current_setting('tabandtick.copy', true), '')::uuid;
  if found then perform public.wake_copies(changed); end if;
  return null;
end;
$$;
drop trigger copies_behind_update on public.tasks;
create trigger copies_behind_update after update on public.tasks
  referencing old table as old_rows new table as new_rows for each statement execute function public.copies_behind_changed();

-- ---- Telling the person: a notice for each task given to them by someone else, sent
-- to their phones and browsers within a minute (claim_assign_notices)

create table public.assign_notices (
  id         bigint generated always as identity primary key,
  list_id    uuid not null,
  task_id    text not null,
  user_id    uuid not null references auth.users on delete cascade, -- who it's for
  by_user    uuid references auth.users on delete set null,          -- who gave it to them
  created_at timestamptz not null default now(),
  foreign key (list_id, task_id) references public.tasks on delete cascade
);
alter table public.assign_notices enable row level security;
revoke all on public.assign_notices from anon, authenticated;
grant all on public.assign_notices to service_role;

create function public.tell_assignee() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.assignee is not null and new.assignee is distinct from auth.uid()
     and (tg_op = 'INSERT' or new.assignee is distinct from old.assignee) then
    delete from public.assign_notices where list_id = new.list_id and task_id = new.id;
    insert into public.assign_notices (list_id, task_id, user_id, by_user) values (new.list_id, new.id, new.assignee, auth.uid());
    perform public.wake_reminders(); -- now, not at the next minute
  end if;
  return null;
end;
$$;
create trigger tell_assignee after insert or update of assignee on public.tasks
  for each row execute function public.tell_assignee();

-- The notices to send, each once, for every device of the person's that takes reminders
-- (none if they've turned reminders off). One whose task has since been given to someone
-- else, done or deleted is dropped, as is one more than ten minutes old. list and task are
-- as the person's page knows them: their Google list's, or the server's ('cloud:').
create function public.claim_assign_notices(how_many integer default 50)
returns table (notice bigint, device uuid, kind text, address text, keys jsonb, title text, list_title text, by_name text, list text, task text)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
begin
  return query
  with claimed as (
    delete from public.assign_notices n
    where n.id in (select x.id from public.assign_notices x order by x.id limit how_many for update skip locked)
    returning n.id, n.list_id, n.task_id, n.user_id, n.by_user, n.created_at
  )
  select c.id, d.id, d.kind, d.address, d.keys, t.title, l.title,
         coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', ''),
         case when g.tasklist is not null and g.wanted and g.state = 'on' then g.tasklist else 'cloud:' || c.list_id::text end,
         case when g.tasklist is not null and g.wanted and g.state = 'on' then ct.google_id else c.task_id end
  from claimed c
  join public.tasks t on t.list_id = c.list_id and t.id = c.task_id
  join public.lists l on l.id = c.list_id
  join public.reminder_devices d on d.user_id = c.user_id
  left join public.reminder_settings s on s.user_id = c.user_id
  left join auth.users u on u.id = c.by_user
  left join public.google_copies g on g.list_id = c.list_id and g.user_id = c.user_id
  left join public.google_copy_tasks ct on ct.list_id = c.list_id and ct.user_id = c.user_id and ct.task_id = c.task_id
  where t.assignee = c.user_id and t.deleted_at is null and t.status = 'needsAction'
    and c.created_at > now() - interval '10 minutes'
    and coalesce(s.turned_on, true);
end;
$$;

-- ---- Reminders on a task's day go to the person it's for, if it's for someone: the
-- ids, in that account's Google lists, of shared tasks given to someone else
create function public.assigned_elsewhere(sub text) returns setof text
language sql stable security definer set search_path = '' as $$
  select ct.google_id from public.google_copy_tasks ct
  join auth.identities i on i.user_id = ct.user_id and i.provider = 'google'
  join public.tasks t on t.list_id = ct.list_id and t.id = ct.task_id
  where i.provider_id = sub and ct.google_id is not null
    and t.assignee is not null and t.assignee <> ct.user_id;
$$;

revoke all on function public.assignee_is_member(), public.unassign_leaver(), public.copies_behind_changed(), public.tell_assignee(),
  public.claim_assign_notices(integer), public.assigned_elsewhere(text) from public, anon, authenticated;
grant execute on function public.claim_assign_notices(integer), public.assigned_elsewhere(text) to service_role;
