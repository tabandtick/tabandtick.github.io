-- Handing a shared list over, as in Google Docs: its owner chooses Make owner by the name of
-- someone who has opened it (not an invite still waiting), and, once they've said they're
-- sure, that person is its owner, and the owner who was is an editor. Nobody else can do it,
-- and only the owner can be made one this way. The new owner is told on the phones and
-- browsers that take their reminders, as when a list is shared with them, unless they've
-- turned that off (reminder_settings.tell_shared): see functions/reminders and
-- supabase/functions/_shared/invites.ts. No email.
--
-- The list is then the new owner's in every way: only they say who can do what, and only
-- they can delete it; it goes with their account, not the old owner's (forget_account
-- deletes the lists whose owner is the one deleted). Someone made the owner who was a viewer
-- can change it from then on, and their Google list is put right, then kept both ways (as
-- when set_role makes a viewer an editor). The old owner, an editor now, keeps theirs as it
-- is. Tasks given to people stay theirs: a viewer has none, and an editor can have them.

-- Quick, but it waits for lists, whose owner_notices refer to it: if it's busy for long,
-- this stops, and can be run again.
set local lock_timeout = '3s';

-- ---- A list's owner changes only through make_owner. As before, touch() keeps the owner of
-- a list as it was whatever an update says, unless make_owner has said which list goes to
-- whom, for that one change (a setting of this transaction alone, which nobody else can set:
-- the API sets none but its own request.*, and people can't change lists.owner anyway).
-- Tasks as in …_google_copies.sql.

create or replace function public.touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'tasks' then
    new.updated := now();
    new.updated_by := coalesce(auth.uid(), nullif(current_setting('tabandtick.by', true), '')::uuid);
    if tg_op = 'UPDATE' then new.list_id := old.list_id; new.id := old.id; end if;
  else
    new.updated_at := now();
    if tg_op = 'UPDATE' then
      if new.owner is distinct from old.owner
         and current_setting('tabandtick.make_owner', true) is distinct from (old.id::text || ' ' || new.owner::text) then
        new.owner := old.owner;
      end if;
      new.created_at := old.created_at;
    end if;
  end if;
  return new;
end;
$$;

-- ---- Telling the new owner: one notice for each list (a newer one replaces it), sent within
-- a minute by functions/reminders (claim_owner_notices). It goes with the list, and with
-- the person it's for.

create table public.owner_notices (
  id         bigint generated always as identity primary key,
  list_id    uuid not null unique references public.lists on delete cascade,
  user_id    uuid not null references auth.users on delete cascade, -- the new owner
  by_user    uuid references auth.users on delete set null,          -- who made them it
  created_at timestamptz not null default now()
);
alter table public.owner_notices enable row level security;
revoke all on public.owner_notices from anon, authenticated;
grant select, insert, update, delete on public.owner_notices to service_role;

-- ---- The owner makes someone in the list who has opened it its owner, by their email, and
-- is an editor from then on. Both their places in the list are locked first, so the person
-- can't leave meanwhile, then the list, so two at once (from two of the owner's devices,
-- say) go one after the other, and the second finds it's no longer theirs to give. In that
-- order because the sync, renaming a list from someone's Google list, locks their place and
-- then the list (rename_from_copy), and the other way round they could wait on each other.

create function public.make_owner(l uuid, email text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  was text;
  who uuid;
begin
  if not public.is_owner(l) then raise exception 'only the owner' using errcode = '42501'; end if;
  perform 1 from public.list_members m where m.list_id = l and (m.role = 'owner' or m.email = lower(make_owner.email))
  order by m.email for update;
  perform 1 from public.lists x where x.id = l and x.owner = me for update;
  if not found then raise exception 'only the owner' using errcode = '42501'; end if; -- not any more
  select m.role, m.user_id into was, who from public.list_members m
  where m.list_id = l and m.email = lower(make_owner.email);
  if not found then raise exception 'not in this list' using errcode = 'P0002'; end if;
  if who is null then raise exception 'not joined yet' using errcode = '55000'; end if; -- invited, and hasn't opened it
  if who = me then return; end if; -- theirs already
  update public.list_members m set role = 'editor' where m.list_id = l and m.role = 'owner';
  update public.list_members m set role = 'owner' where m.list_id = l and m.email = lower(make_owner.email);
  perform set_config('tabandtick.make_owner', l::text || ' ' || who::text, true);
  update public.lists x set owner = who where x.id = l;
  perform set_config('tabandtick.make_owner', '', true);
  -- A viewer's Google list is synced one way once more, so nothing they changed while a
  -- viewer is taken, and named as the list; then both ways (see …_viewers.sql)
  if was = 'viewer' then
    update public.google_copies c set dirty = true, next_try = null where c.list_id = l and c.user_id = who and c.wanted;
    if found then perform public.wake_copies(array[l]); end if;
  end if;
  insert into public.owner_notices (list_id, user_id, by_user) values (l, who, me)
  on conflict (list_id) do update set user_id = excluded.user_id, by_user = excluded.by_user, created_at = excluded.created_at;
  perform public.wake_reminders(); -- now, not at the next minute
end;
$$;

-- ---- The notices to send now, each once: for each, who made them the owner, the list's
-- name, and the phones and browsers that take the new owner's reminders. One is dropped if
-- it's more than ten minutes old, if they're no longer the owner, if they've turned being
-- told of shared lists off, or if they have nowhere to be told; then the next ones are
-- looked at, so this answers none only when there's nothing more to send now.

create function public.claim_owner_notices(how_many integer default 20)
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
    order by c.id;
    if found then return; end if;
  end loop;
end;
$$;

revoke all on function public.make_owner(uuid, text) from public, anon;
grant execute on function public.make_owner(uuid, text) to authenticated;
revoke all on function public.claim_owner_notices(integer) from public, anon, authenticated;
grant execute on function public.claim_owner_notices(integer) to service_role;

-- Anything left waiting (the function didn't run) goes after a day. Daily at 03:55.
select cron.schedule(
  'forget-old-owner-notices',
  '55 3 * * *',
  $$delete from public.owner_notices where created_at < now() - interval '1 day'$$
);
