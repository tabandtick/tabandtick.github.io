-- Logging out of one phone or browser shouldn't log you out of the others: they all stay
-- logged in with the account's one Google token, which the server forgot unless a shared
-- list, a Siri key or reminders needed it. Now it's kept too while the account is logged in
-- somewhere else (functions/_shared/sign_out.ts asks this).
--
-- Only where it's been used in the last 30 days: a browser whose data was cleared, or a
-- phone that's gone, never logs out, and mustn't keep the token for ever.
create function public.logged_in_elsewhere(u uuid, this uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.sessions s
    where s.user_id = u and s.id is distinct from this
      and (s.not_after is null or s.not_after > now())
      and greatest(s.created_at, s.updated_at, s.refreshed_at at time zone 'utc') > now() - interval '30 days'
  );
$$;

revoke all on function public.logged_in_elsewhere(uuid, uuid) from public, anon, authenticated;
grant execute on function public.logged_in_elsewhere(uuid, uuid) to service_role;
