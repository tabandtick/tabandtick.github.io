-- The order you've put your lists in, so it's the same on every phone and browser you
-- use: Google Tasks gives no order of its own. Only the lists' ids, in order: no names,
-- and no tasks.

create table public.list_orders (
  user_id    uuid primary key references auth.users on delete cascade,
  list_ids   text[] not null,
  updated_at timestamptz not null default now()
);

alter table public.list_orders enable row level security;
revoke all on public.list_orders from anon, authenticated;
grant select on public.list_orders to authenticated;
grant select, insert, update, delete on public.list_orders to service_role;
create policy "your own order" on public.list_orders for select to authenticated using (user_id = (select auth.uid()));

-- Keeps your order, and answers when it was kept: a device that has that time has this
-- order, and one that doesn't takes it.
create function public.set_list_order(ids text[]) returns timestamptz
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  kept timestamptz;
begin
  if me is null then raise exception 'signed_out'; end if;
  if ids is null or cardinality(ids) > 2000 or exists (select 1 from unnest(ids) i where i is null or length(i) > 200) then
    raise exception 'bad_order';
  end if;
  insert into public.list_orders (user_id, list_ids) values (me, ids)
  on conflict (user_id) do update set list_ids = excluded.list_ids, updated_at = clock_timestamp()
  returning updated_at into kept;
  return kept;
end;
$$;

revoke all on function public.set_list_order(text[]) from public, anon;
grant execute on function public.set_list_order(text[]) to authenticated;
