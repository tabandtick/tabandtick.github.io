-- Telling someone a list has been shared with them. Until now nobody was: whoever shared it
-- had to send the link. Now each new invite is told of within a minute, by
-- functions/reminders (see supabase/functions/_shared/invites.ts), unless whoever shared it
-- unticked Notify people (list_members.notify):
-- - by email, to the address, through Resend, once the function has its key
--   (RESEND_API_KEY). Until then none is sent, and none is kept to send later, so setting
--   the key doesn't send a pile of old ones;
-- - and, if they use Tab & Tick already (a Google sign-in whose verified email is the
--   address, as join_lists() goes by), on the phones and browsers that take their
--   reminders, as when someone assigns them a task, unless they've turned that off
--   (reminder_settings.tell_shared).
-- Only new invites are: not someone's role changed, nor someone added who's in already
-- (that insert fails). And not too many, so nobody can use it to flood anyone: an invite to
-- a list is told of at most once a day for each address, each person's invites at most 20
-- a day, and emails stop for the day at 90 for everyone, short of Resend's free plan's 100.
-- Over a limit, nothing is sent, and whoever shared it isn't told so. What was told of is
-- kept 30 days (share_notices_sent), for the limits, then deleted.

-- Quick (columns with fixed defaults change no rows on disk), but they wait for their
-- tables: if those are busy for long, this stops, and can be run again.
set local lock_timeout = '3s';

-- Notify people, ticked to start, as in Google Docs. A page from before it (the extension
-- 1.1.32 and earlier) doesn't say, so the people it adds are told.
alter table public.list_members add column notify boolean not null default true;

-- Its own switch under Reminders, on to start, as being told of tasks given to you is. Off
-- for anyone who'd turned both of those off, so nobody who had silenced Tab & Tick is
-- suddenly sent something new.
alter table public.reminder_settings add column tell_shared boolean not null default true;
update public.reminder_settings set tell_shared = false where not turned_on and not tell_assigned;

-- ---- Invites waiting to be told of. One goes with its invite, if that's taken back first,
-- and with its list.

create table public.share_notices (
  id         bigint generated always as identity primary key,
  list_id    uuid not null,
  email      text not null,
  by_user    uuid not null references auth.users on delete cascade, -- who shared it
  created_at timestamptz not null default now(),
  unique (list_id, email),
  foreign key (list_id, email) references public.list_members on delete cascade
);
create index share_notices_by on public.share_notices (by_user);
alter table public.share_notices enable row level security;
revoke all on public.share_notices from anon, authenticated;
grant select, insert, update, delete on public.share_notices to service_role;

-- Each invite told of, for the limits. emailed: an email went too (set back to false if
-- Resend didn't take it). The list's id stays after it's deleted, so deleting and sharing
-- again doesn't get round the limits.
create table public.share_notices_sent (
  id      bigint generated always as identity primary key,
  list_id uuid not null,
  email   text not null,
  by_user uuid references auth.users on delete set null,
  emailed boolean not null,
  sent_at timestamptz not null default now()
);
create index share_notices_sent_to on public.share_notices_sent (list_id, email, sent_at);
create index share_notices_sent_by on public.share_notices_sent (by_user, sent_at);
create index share_notices_sent_at on public.share_notices_sent (sent_at);
alter table public.share_notices_sent enable row level security;
revoke all on public.share_notices_sent from anon, authenticated;
grant select, insert, update, delete on public.share_notices_sent to service_role;

-- ---- A notice for each new invite with Notify people ticked, made once for each change (for
-- the statement, not each row), and the reminders function woken at once. Not one that
-- couldn't be sent anyway, as it was told of today, or its sharer has 20 told or waiting.

create function public.tell_invitee() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.share_notices (list_id, email, by_user)
  select n.list_id, n.email, n.invited_by from new_rows n
  where n.notify and n.user_id is null and n.role <> 'owner' and n.invited_by is not null
    and not exists (select 1 from public.share_notices_sent t
                    where t.list_id = n.list_id and t.email = n.email and t.sent_at > now() - interval '24 hours')
    and (select count(*) from public.share_notices_sent t where t.by_user = n.invited_by and t.sent_at > now() - interval '24 hours')
      + (select count(*) from public.share_notices q where q.by_user = n.invited_by) < 20;
  if found then perform public.wake_reminders(); end if; -- now, not at the next minute
  return null;
end;
$$;
create trigger tell_invitee after insert on public.list_members
  referencing new table as new_rows for each statement execute function public.tell_invitee();

-- ---- The invites to tell of now, each once (one run at a time), with the limits above:
-- for each, the phones and browsers that take reminders of anyone whose verified Google
-- email is the address and who hasn't turned this off (none, if nobody uses Tab & Tick with
-- it), and whether to email it too (emails: the function can, as it has Resend's key). One
-- that's more than ten minutes old, or whose person has joined the list meanwhile (they've
-- seen it), is dropped; so is one over a limit, or with nowhere to go. Each one sent is
-- kept, for the limits. Answers none only when there's nothing more to send now.

create function public.claim_share_notices(how_many integer default 20, emails boolean default false)
returns table (notice bigint, list_id uuid, email text, role text, list_title text, by_name text, by_email text, emailed boolean, devices jsonb)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare
  taken bigint[];
  n record;
  phones jsonb;
  mail boolean;
  told boolean := false;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('public.claim_share_notices'));
  loop
    select array_agg(x.id) into taken from (
      select s.id from public.share_notices s order by s.id limit how_many for update skip locked) x;
    if taken is null then return; end if;
    for n in
      select s.id, s.list_id, s.email, s.by_user, m.role, l.title,
             coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', '') as name, coalesce(u.email, '') as address
      from public.share_notices s
      join public.list_members m on m.list_id = s.list_id and m.email = s.email
      join public.lists l on l.id = s.list_id
      join auth.users u on u.id = s.by_user
      where s.id = any (taken) and s.created_at > now() - interval '10 minutes'
        and m.user_id is null and m.role <> 'owner'
      order by s.id
    loop
      if exists (select 1 from public.share_notices_sent t where t.list_id = n.list_id and t.email = n.email and t.sent_at > now() - interval '24 hours')
         or (select count(*) from public.share_notices_sent t where t.by_user = n.by_user and t.sent_at > now() - interval '24 hours') >= 20 then
        continue;
      end if;
      select jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'address', d.address, 'keys', d.keys) order by d.id) into phones
      from public.reminder_devices d
      left join public.reminder_settings rs on rs.user_id = d.user_id
      where coalesce(rs.tell_shared, true) and d.user_id <> n.by_user
        and d.user_id in (select i.user_id from auth.identities i
                          where i.provider = 'google' and coalesce((i.identity_data->>'email_verified')::boolean, false)
                            and lower(i.identity_data->>'email') = n.email);
      mail := emails and (select count(*) from public.share_notices_sent t where t.emailed and t.sent_at > now() - interval '24 hours') < 90;
      if phones is null and not mail then continue; end if;
      insert into public.share_notices_sent (list_id, email, by_user, emailed) values (n.list_id, n.email, n.by_user, mail)
      returning id into notice;
      list_id := n.list_id; email := n.email; role := n.role; list_title := n.title; by_name := n.name; by_email := n.address;
      emailed := mail; devices := coalesce(phones, '[]'::jsonb);
      told := true;
      return next;
    end loop;
    delete from public.share_notices s where s.id = any (taken);
    if told then return; end if;
  end loop;
end;
$$;

-- ---- Deleting your account (…_delete_account.sql) deletes the record of invites to your
-- address too; those you sent stay, without you, for the limits, till they're deleted.
create or replace function public.forget_account(u uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  mail text;
  sub text;
begin
  select lower(email) into mail from auth.users where id = u;
  sub := public.google_sub_of(u);
  delete from public.lists where owner = u;
  delete from public.list_members where user_id = u or (user_id is null and email = mail);
  delete from public.google_tokens where user_id = u or google_sub = sub;
  delete from public.voice_keys where user_id = u;
  delete from public.google_copies_to_remove where user_id = u;
  delete from public.share_notices_sent where email = mail;
end;
$$;

revoke all on function public.tell_invitee(), public.claim_share_notices(integer, boolean), public.forget_account(uuid) from public, anon, authenticated;
grant execute on function public.claim_share_notices(integer, boolean), public.forget_account(uuid) to service_role;

-- What was told of goes after 30 days, and anything left waiting (the function didn't run)
-- after a day: one statement. Daily at 03:50.
select cron.schedule(
  'forget-old-share-notices',
  '50 3 * * *',
  $$with waiting as (delete from public.share_notices where created_at < now() - interval '1 day')
    delete from public.share_notices_sent where sent_at < now() - interval '30 days'$$
);
