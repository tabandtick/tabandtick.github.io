-- The email telling someone a list has been shared with them (functions/_shared/invites.ts)
-- shows the picture of whoever shared it beside their name, as Google Docs' do: their Google
-- picture, as the list's people see it (list_people). So claim_share_notices also gives its
-- link (by_photo; '' if there's none, and the email shows their initial instead). Nothing
-- else about it changes: it's …_share_notices.sql's, with that one column more.
--
-- Its columns change, so it's made again: in this one transaction, so the reminders
-- function, which calls it each minute, never finds it missing. The function as deployed
-- before this takes no notice of the new column, so this can go first.

drop function public.claim_share_notices(integer, boolean);

create function public.claim_share_notices(how_many integer default 20, emails boolean default false)
returns table (notice bigint, list_id uuid, email text, role text, list_title text, by_name text, by_email text, by_photo text, emailed boolean, devices jsonb)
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
             coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', '') as name, coalesce(u.email, '') as address,
             coalesce(u.raw_user_meta_data->>'avatar_url', u.raw_user_meta_data->>'picture', '') as photo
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
      list_id := n.list_id; email := n.email; role := n.role; list_title := n.title; by_name := n.name; by_email := n.address; by_photo := n.photo;
      emailed := mail; devices := coalesce(phones, '[]'::jsonb);
      told := true;
      return next;
    end loop;
    delete from public.share_notices s where s.id = any (taken);
    if told then return; end if;
  end loop;
end;
$$;

-- The server's alone, as before (a new function can otherwise be run by anyone)
revoke all on function public.claim_share_notices(integer, boolean) from public, anon, authenticated;
grant execute on function public.claim_share_notices(integer, boolean) to service_role;
