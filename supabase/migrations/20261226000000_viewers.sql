-- Viewers: a shared list can be shared with someone to see, not change, as a Google Doc
-- can. Each person in a list is its owner, an editor (as everyone was before) or a
-- viewer. A viewer sees the list and its people, and has it in their Google Tasks, kept
-- one way: whatever they change there is put back at the next sync, and nothing of it
-- reaches anyone else (see supabase/functions/_shared/copies.ts). Only the owner says
-- who's which, and invites carry it from the start.
set local lock_timeout = '3s';

alter table public.list_members drop constraint list_members_role_check;
alter table public.list_members add constraint list_members_role_check check (role in ('owner', 'editor', 'viewer'));

-- Whether the copy was last synced as a viewer's. One that was is synced one way once
-- more after they're made an editor, so nothing they changed while a viewer is taken.
alter table public.google_copies add column view_only boolean not null default false;

-- ---- Who can change a list: its owner and editors

create function public.can_edit(l uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.list_members m where m.list_id = l and m.user_id = auth.uid() and m.role <> 'viewer');
$$;
revoke all on function public.can_edit(uuid) from public, anon;
grant execute on function public.can_edit(uuid) to authenticated;

drop policy "members rename" on public.lists;
create policy "editors rename" on public.lists for update to authenticated
  using (public.can_edit(id)) with check (public.can_edit(id));

drop policy "members add tasks" on public.tasks;
create policy "editors add tasks" on public.tasks for insert to authenticated
  with check (public.can_edit(list_id));
drop policy "members change tasks" on public.tasks;
create policy "editors change tasks" on public.tasks for update to authenticated
  using (public.can_edit(list_id)) with check (public.can_edit(list_id));

-- Editors invite people, as editors or viewers; viewers invite nobody
drop policy "members invite" on public.list_members;
create policy "editors invite" on public.list_members for insert to authenticated
  with check (public.can_edit(list_id) and role in ('editor', 'viewer') and user_id is null and invited_by = auth.uid());

-- ---- The owner says who's which. Someone made a viewer is given none of the list's open
-- tasks any more (they go back to nobody), in the same step; their own times for its
-- tasks go, as viewers aren't reminded of them. Their Google list follows at once.
create function public.set_role(l uuid, email text, role text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  was text;
  who uuid;
begin
  if not public.is_owner(l) then raise exception 'only the owner' using errcode = '42501'; end if;
  if set_role.role is null or set_role.role not in ('editor', 'viewer') then raise exception 'no such role' using errcode = '22023'; end if;
  select m.role, m.user_id into was, who from public.list_members m
  where m.list_id = l and m.email = lower(set_role.email) and m.role <> 'owner'
  for update;
  if not found then raise exception 'not in this list' using errcode = 'P0002'; end if;
  if was = set_role.role then return; end if;
  update public.list_members m set role = set_role.role where m.list_id = l and m.email = lower(set_role.email);
  if who is null then return; end if; -- invited, and not joined yet
  if set_role.role = 'viewer' then
    update public.tasks t set assignee = null where t.list_id = l and t.assignee = who and t.status = 'needsAction';
    delete from public.task_reminders r where r.user_id = who
      and r.tasklist = (select c.tasklist from public.google_copies c where c.list_id = l and c.user_id = who);
  end if;
  update public.google_copies c set dirty = true, next_try = null where c.list_id = l and c.user_id = who and c.wanted;
  if found then perform public.wake_copies(array[l]); end if;
end;
$$;
revoke all on function public.set_role(uuid, text, text) from public, anon;
grant execute on function public.set_role(uuid, text, text) to authenticated;

-- ---- Viewers can't be given tasks. Their place in the list is locked till the change is
-- saved (for share, not just key share as before), so they can't be made a viewer
-- meanwhile and keep it: set_role waits, and then gives it back.
create or replace function public.assignee_is_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.assignee is not null and (tg_op = 'INSERT' or new.assignee is distinct from old.assignee) then
    perform 1 from public.list_members m where m.list_id = new.list_id and m.user_id = new.assignee and m.role <> 'viewer' for share;
    if not found then raise exception 'not in this list, or only viewing it' using errcode = 'check_violation'; end if;
  end if;
  return new;
end;
$$;

-- ---- The sync never saves a viewer's changes (PT403), nor their name for the list, though
-- one began before they were made a viewer: it starts again, as one. Their place is locked
-- till the changes are saved, as above, so set_role can't come between.

create or replace function public.apply_copy_changes(l uuid, u uuid, rows jsonb)
returns table (id text, updated timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform 1 from public.list_members m where m.list_id = l and m.user_id = u and m.role <> 'viewer' for share;
  if not found then raise exception 'only viewing' using errcode = 'PT403'; end if;
  -- As in …_shared_deadlines.sql from here on
  perform 1 from public.tasks t
  where t.list_id = l and t.id in (select r.id from jsonb_to_recordset(rows) as r (id text))
  order by t.id for update;
  if exists (
    select 1 from jsonb_to_recordset(rows) as r (id text, seen timestamptz)
    join public.tasks t on t.list_id = l and t.id = r.id
    where r.seen is not null and t.updated <> r.seen
  ) then
    raise exception 'changed meanwhile' using errcode = 'PT409';
  end if;

  perform set_config('tabandtick.by', u::text, true);
  perform set_config('tabandtick.copy', u::text, true);
  return query
  insert into public.tasks as t (list_id, id, parent, title, notes, due, deadline, status, completed, position, deleted_at)
  select l, r.id, r.parent, coalesce(r.title, ''), r.notes, r.due, r.deadline, coalesce(r.status, 'needsAction'), r.completed, coalesce(r.position, '5'), r.deleted_at
  from jsonb_to_recordset(rows) as r (id text, parent text, title text, notes text, due text, deadline date, status text, completed text, position text, deleted_at timestamptz)
  on conflict (list_id, id) do update set
    parent = excluded.parent, title = excluded.title, notes = excluded.notes, due = excluded.due, deadline = excluded.deadline,
    status = excluded.status, completed = excluded.completed, position = excluded.position, deleted_at = excluded.deleted_at
  returning t.id, t.updated;
end;
$$;

create or replace function public.rename_from_copy(l uuid, u uuid, title text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform 1 from public.list_members m where m.list_id = l and m.user_id = u and m.role <> 'viewer' for share;
  if not found then raise exception 'only viewing' using errcode = 'PT403'; end if;
  perform set_config('tabandtick.copy', u::text, true);
  update public.lists set title = rename_from_copy.title where id = l;
end;
$$;

-- ---- Reminders on a task's day: as in …_assign_notice_limits.sql, a shared task given to
-- someone else is theirs to be reminded of; and nobody is reminded of the tasks of a list
-- they can only view, which they can't tick off.
create or replace function public.assigned_elsewhere(sub text) returns setof text
language sql stable security definer set search_path = '' as $$
  select ct.google_id from auth.identities i
  join public.google_copies g on g.user_id = i.user_id
  join public.google_copy_tasks ct on ct.list_id = g.list_id and ct.user_id = g.user_id
  join public.tasks t on t.list_id = ct.list_id and t.id = ct.task_id
  where i.provider = 'google' and i.provider_id = sub and ct.google_id is not null
    and ((t.assignee is not null and t.assignee <> ct.user_id
          and exists (select 1 from public.list_members m where m.list_id = t.list_id and m.user_id = t.assignee))
      or exists (select 1 from public.list_members m where m.list_id = g.list_id and m.user_id = g.user_id and m.role = 'viewer'));
$$;

revoke all on function public.assignee_is_member(), public.apply_copy_changes(uuid, uuid, jsonb), public.rename_from_copy(uuid, uuid, text),
  public.assigned_elsewhere(text) from public, anon, authenticated;
grant execute on function public.apply_copy_changes(uuid, uuid, jsonb), public.rename_from_copy(uuid, uuid, text),
  public.assigned_elsewhere(text) to service_role;
