-- Deadlines in shared lists: a task's second date, the day it must be done by, as in
-- Google Tasks (see supabase/functions/_shared/copies.ts). A real day, as Google
-- would refuse any other, and one it refuses would stop the list's sync for everyone.
alter table public.tasks add column deadline date check (deadline between '0001-01-01' and '9999-12-31');
grant update (deadline) on public.tasks to authenticated;

-- As in …_sync_starts_again.sql, with the deadline
create or replace function public.apply_copy_changes(l uuid, u uuid, rows jsonb)
returns table (id text, updated timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
begin
  -- Held until it's saved; in order, so that two syncs never each wait for the other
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
