-- Reminders on the day a task is due (functions/reminders). Each phone and browser you've
-- let show them is kept here, with its time zone, so the reminder comes at your time
-- there; and your choice, on or off and when (9:00 to start). Which tasks are due is read
-- from Google Tasks when it's time, and never kept.
--
-- As google_tokens: row-level security on with no policies, so only the server's
-- functions (the service role) can reach these.

create table public.reminder_settings (
  user_id    uuid primary key references auth.users on delete cascade,
  turned_on  boolean not null default true,
  at_minute  smallint not null default 540 check (at_minute between 0 and 1439), -- after midnight
  updated_at timestamptz not null default now()
);

create table public.reminder_devices (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users on delete cascade,
  kind         text not null check (kind in ('web', 'ios', 'android')),
  address      text not null, -- the browser's push address, or the phone's token from Apple or Google
  keys         jsonb,         -- a browser's: what its messages are encrypted for
  time_zone    text not null, -- the device's own, as Europe/London
  sent_on      date,          -- the last day it was reminded, there
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (user_id, kind, address)
);

alter table public.reminder_settings enable row level security;
alter table public.reminder_devices enable row level security;
revoke all on public.reminder_settings, public.reminder_devices from anon, authenticated;
grant select, insert, update, delete on public.reminder_settings, public.reminder_devices to service_role;

-- Takes the devices whose time has come today, there, and that haven't been reminded
-- today, and marks them reminded, so no other run takes them. Up to two hours late (the
-- device was off, or joined after its time) still counts; later waits for tomorrow.
create function public.claim_reminders(how_many integer default 50)
returns table (id uuid, google_sub text, kind text, address text, keys jsonb, day date)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
begin
  return query
  -- The time where each device is, from its zone's offset now. Only zones Postgres knows
  -- are joined, so one it doesn't can't stop the rest (at time zone would fail on it,
  -- whatever the where clause says, as Postgres may work it out first).
  with due as (
    select d.id, here.local_now::date as day
    from public.reminder_devices d
    join pg_catalog.pg_timezone_names z on z.name = d.time_zone
    cross join lateral (select (now() at time zone 'UTC') + z.utc_offset as local_now) here
    left join public.reminder_settings s on s.user_id = d.user_id
    where coalesce(s.turned_on, true)
      and extract(hour from here.local_now) * 60 + extract(minute from here.local_now)
        between coalesce(s.at_minute, 540) and coalesce(s.at_minute, 540) + 119
      and d.sent_on is distinct from here.local_now::date
    order by d.id
    limit how_many
    for update of d skip locked
  ), claimed as (
    update public.reminder_devices d set sent_on = due.day
    from due where d.id = due.id
    returning d.id, d.user_id, d.kind, d.address, d.keys, due.day
  )
  select c.id, public.google_sub_of(c.user_id), c.kind, c.address, c.keys, c.day from claimed c;
end;
$$;

-- The key the cron sends, so nobody else can start a run. Made here; nobody needs to see it.
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'reminders_key')
where not exists (select 1 from vault.secrets where name = 'reminders_key');

create function public.reminders_key() returns text
language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'reminders_key';
$$;

-- Asks the function to send what's due. Needs project_url in the vault, as wake_copies.
create function public.wake_reminders() returns void
language plpgsql security definer set search_path = '' as $$
declare url text;
begin
  select decrypted_secret into url from vault.decrypted_secrets where name = 'project_url';
  if url is null then return; end if;
  perform net.http_post(
    url := url || '/functions/v1/reminders',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-reminders-key', public.reminders_key()),
    timeout_milliseconds := 5000);
end;
$$;

revoke all on function public.claim_reminders(integer), public.reminders_key(), public.wake_reminders() from public, anon, authenticated;
grant execute on function public.claim_reminders(integer), public.reminders_key() to service_role;

select cron.schedule('reminders', '* * * * *', $$select public.wake_reminders()$$);

-- A phone or browser unseen for three months is forgotten (each one says it's still
-- there whenever Tab & Tick opens on it).
select cron.schedule(
  'forget-old-reminder-devices',
  '40 3 * * *',
  $$delete from public.reminder_devices where last_seen_at < now() - interval '3 months'$$
);
