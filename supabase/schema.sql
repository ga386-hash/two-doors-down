-- Two Doors Down: database schema for Supabase
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- Safe to run once on a new project.

-- ============ Settings ============
-- One row of restaurant settings. Change host_code to your own secret before sharing the site:
-- a new host account needs this code to sign up.
create table if not exists public.settings (
  id int primary key default 1 check (id = 1),
  restaurant_name text not null default 'Marlowe''s',
  host_code text not null default 'CHANGE-ME-2026'
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

-- ============ Tables ============
create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique,
  role text not null check (role in ('host','bar')),
  venue_id text,
  created_at timestamptz not null default now()
);

create table if not exists public.venues (
  id text primary key,
  owner uuid not null unique references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  kind text not null default 'Bar' check (char_length(kind) <= 40),
  walk_min int not null default 3 check (walk_min between 0 and 30),
  color text not null default '#c2410c' check (color ~ '^#[0-9a-fA-F]{6}$'),
  accepting boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.menu_items (
  id uuid primary key default gen_random_uuid(),
  venue_id text not null references public.venues(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  price numeric(8,2) not null check (price >= 0 and price <= 9999),
  on_list boolean not null default true,
  pct numeric(5,2) not null default 15 check (pct >= 0 and pct <= 100),
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists menu_items_venue on public.menu_items(venue_id);

create table if not exists public.parties (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 40),
  size int not null check (size between 1 and 20),
  phone text not null default '' check (char_length(phone) <= 20),
  quote int not null check (quote between 1 and 240),
  status text not null default 'waiting' check (status in ('waiting','ready','seated','left')),
  venue_id text references public.venues(id) on delete set null,
  lines jsonb,
  subtotal numeric(8,2) not null default 0,
  discount numeric(8,2) not null default 0,
  total numeric(8,2) not null default 0,
  held boolean not null default false,
  created_at timestamptz not null default now(),
  landed_at timestamptz, explored_at timestamptz, viewed_at timestamptz, chose_at timestamptz,
  paid_at timestamptz, arrived_at timestamptz, ready_at timestamptz, on_way_at timestamptz, seated_at timestamptz
);
create index if not exists parties_created on public.parties(created_at desc);
create index if not exists parties_venue on public.parties(venue_id);

-- ============ Helpers ============
create or replace function public.is_host() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where user_id = auth.uid() and role = 'host');
$$;

create or replace function public.my_venue() returns text
language sql stable security definer set search_path = public as $$
  select venue_id from profiles where user_id = auth.uid() and role = 'bar';
$$;

-- ============ Row level security ============
alter table public.settings enable row level security;
alter table public.profiles enable row level security;
alter table public.venues enable row level security;
alter table public.menu_items enable row level security;
alter table public.parties enable row level security;

-- Settings: nobody reads them directly (the host code stays secret). The restaurant name comes from a function.
-- Profiles: you can read your own.
drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles for select to authenticated using (user_id = auth.uid());

-- Venues: everyone (diners too) can see partner bars. Only the bar's own account can change it.
drop policy if exists "venues readable" on public.venues;
create policy "venues readable" on public.venues for select to anon, authenticated using (true);
drop policy if exists "bar updates own venue" on public.venues;
create policy "bar updates own venue" on public.venues for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());

-- Menu items: everyone can read. Only the owning bar can add, edit or delete.
drop policy if exists "menu readable" on public.menu_items;
create policy "menu readable" on public.menu_items for select to anon, authenticated using (true);
drop policy if exists "bar inserts own menu" on public.menu_items;
create policy "bar inserts own menu" on public.menu_items for insert to authenticated with check (venue_id = public.my_venue());
drop policy if exists "bar updates own menu" on public.menu_items;
create policy "bar updates own menu" on public.menu_items for update to authenticated
  using (venue_id = public.my_venue()) with check (venue_id = public.my_venue());
drop policy if exists "bar deletes own menu" on public.menu_items;
create policy "bar deletes own menu" on public.menu_items for delete to authenticated using (venue_id = public.my_venue());

-- Parties: hosts see and manage all of them. A bar sees only guests headed to it.
-- Diners never read the table directly: they use get_party / diner_action with their private link.
drop policy if exists "host reads parties" on public.parties;
create policy "host reads parties" on public.parties for select to authenticated using (public.is_host());
drop policy if exists "bar reads its guests" on public.parties;
create policy "bar reads its guests" on public.parties for select to authenticated using (venue_id = public.my_venue());
drop policy if exists "host inserts parties" on public.parties;
create policy "host inserts parties" on public.parties for insert to authenticated with check (public.is_host());
drop policy if exists "host updates parties" on public.parties;
create policy "host updates parties" on public.parties for update to authenticated using (public.is_host()) with check (public.is_host());
drop policy if exists "host deletes parties" on public.parties;
create policy "host deletes parties" on public.parties for delete to authenticated using (public.is_host());

-- ============ Functions the app calls ============
create or replace function public.restaurant_name() returns text
language sql stable security definer set search_path = public as $$
  select restaurant_name from settings where id = 1;
$$;

-- A new bar account creates its profile and its venue in one step.
create or replace function public.register_bar(p_username text, p_name text, p_kind text, p_walk int, p_color text)
returns text language plpgsql security definer set search_path = public as $$
declare v_id text; v_base text;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if exists (select 1 from profiles where user_id = auth.uid()) then raise exception 'This account is already set up'; end if;
  v_base := trim(both '-' from regexp_replace(lower(coalesce(p_name,'bar')), '[^a-z0-9]+', '-', 'g'));
  if v_base = '' then v_base := 'bar'; end if;
  v_id := left(v_base, 24) || '-' || substr(md5(random()::text), 1, 5);
  insert into venues (id, owner, name, kind, walk_min, color)
    values (v_id, auth.uid(), trim(p_name), coalesce(nullif(trim(p_kind),''), 'Bar'), coalesce(p_walk, 3), coalesce(p_color, '#c2410c'));
  insert into profiles (user_id, username, role, venue_id) values (auth.uid(), lower(trim(p_username)), 'bar', v_id);
  return v_id;
end $$;

-- A new host account needs the restaurant's host code.
create or replace function public.claim_host(p_username text, p_code text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if exists (select 1 from profiles where user_id = auth.uid()) then raise exception 'This account is already set up'; end if;
  if p_code is distinct from (select host_code from settings where id = 1) then raise exception 'Wrong host code'; end if;
  insert into profiles (user_id, username, role) values (auth.uid(), lower(trim(p_username)), 'host');
  return true;
end $$;

-- What a diner sees with their private link. Never includes the phone number.
create or replace function public.get_party(p_id uuid)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'id', id, 'name', name, 'size', size, 'quote', quote, 'status', status, 'venue_id', venue_id,
    'lines', lines, 'subtotal', subtotal, 'discount', discount, 'total', total,
    'created_at', created_at, 'landed_at', landed_at, 'explored_at', explored_at, 'viewed_at', viewed_at,
    'chose_at', chose_at, 'paid_at', paid_at, 'ready_at', ready_at, 'on_way_at', on_way_at, 'seated_at', seated_at)
  from parties where id = p_id;
$$;

-- Everything a diner can do. Prices are worked out here from the bar's menu, so a diner can't change them.
create or replace function public.diner_action(p_id uuid, p_action text, p_venue text default null, p_cart jsonb default null)
returns json language plpgsql security definer set search_path = public as $$
declare p parties; v_sub numeric := 0; v_total numeric := 0; v_lines jsonb := '[]'::jsonb; r record;
begin
  select * into p from parties where id = p_id for update;
  if not found then raise exception 'Not found'; end if;
  if p.status in ('seated','left') and p_action <> 'land' then return public.get_party(p_id); end if;
  if p_action = 'land' then
    update parties set landed_at = coalesce(landed_at, now()) where id = p_id;
  elsif p_action = 'explore' then
    update parties set explored_at = coalesce(explored_at, now()) where id = p_id;
  elsif p_action = 'view' then
    update parties set viewed_at = coalesce(viewed_at, now()) where id = p_id;
  elsif p_action = 'choose' then
    if p.paid_at is not null then raise exception 'Already paid'; end if;
    if not exists (select 1 from venues where id = p_venue and accepting) then raise exception 'That spot is not taking guests right now'; end if;
    update parties set venue_id = p_venue, chose_at = now() where id = p_id;
  elsif p_action = 'unchoose' then
    if p.paid_at is not null then raise exception 'Already paid'; end if;
    update parties set venue_id = null, chose_at = null where id = p_id;
  elsif p_action = 'pay' then
    if p.paid_at is not null then raise exception 'Already paid'; end if;
    if not exists (select 1 from venues where id = p_venue and accepting) then raise exception 'That spot is not taking guests right now'; end if;
    for r in
      select m.name, m.price, m.pct, least(greatest((c.value)::int, 0), 50) as qty
      from jsonb_each_text(coalesce(p_cart, '{}'::jsonb)) c
      join menu_items m on m.id::text = c.key and m.venue_id = p_venue and m.on_list
    loop
      if r.qty > 0 then
        v_sub := v_sub + r.price * r.qty;
        v_total := v_total + round(r.price * (100 - r.pct) / 100, 2) * r.qty;
        v_lines := v_lines || jsonb_build_object('name', r.name, 'qty', r.qty, 'price', r.price, 'sale', round(r.price * (100 - r.pct) / 100, 2));
      end if;
    end loop;
    if v_total <= 0 then raise exception 'Your order is empty'; end if;
    update parties set venue_id = p_venue, chose_at = coalesce(chose_at, now()), lines = v_lines,
      subtotal = v_sub, discount = v_sub - v_total, total = v_total, paid_at = now() where id = p_id;
  elsif p_action = 'onway' then
    update parties set on_way_at = coalesce(on_way_at, now()) where id = p_id;
  else
    raise exception 'Unknown action';
  end if;
  return public.get_party(p_id);
end $$;

-- What a bar can do to a guest headed its way.
create or replace function public.bar_action(p_id uuid, p_action text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if public.my_venue() is null then raise exception 'Not a bar account'; end if;
  if not exists (select 1 from parties where id = p_id and venue_id = public.my_venue()) then raise exception 'Not your guest'; end if;
  if p_action = 'arrive' then update parties set arrived_at = coalesce(arrived_at, now()) where id = p_id;
  elsif p_action = 'hold' then update parties set held = true where id = p_id;
  elsif p_action = 'left' then update parties set on_way_at = coalesce(on_way_at, now()) where id = p_id;
  else raise exception 'Unknown action'; end if;
  return true;
end $$;

-- Who can call what
revoke all on function public.register_bar(text,text,text,int,text) from public, anon;
revoke all on function public.claim_host(text,text) from public, anon;
revoke all on function public.bar_action(uuid,text) from public, anon;
grant execute on function public.register_bar(text,text,text,int,text) to authenticated;
grant execute on function public.claim_host(text,text) to authenticated;
grant execute on function public.bar_action(uuid,text) to authenticated;
grant execute on function public.get_party(uuid) to anon, authenticated;
grant execute on function public.diner_action(uuid,text,text,jsonb) to anon, authenticated;
grant execute on function public.restaurant_name() to anon, authenticated;

-- Remembers which automatic texts went out (used by api/notify.js)
alter table public.parties add column if not exists texted_at timestamptz;
alter table public.parties add column if not exists ready_texted_at timestamptz;
alter table public.parties add column if not exists text_error text;

-- Table access for the website (the security rules above still decide which rows each person can touch)
grant usage on schema public to anon, authenticated;
grant select on public.venues, public.menu_items to anon, authenticated;
grant update on public.venues to authenticated;
grant insert, update, delete on public.menu_items to authenticated;
grant select, insert, update, delete on public.parties to authenticated;
grant select on public.profiles to authenticated;

-- ============ Live updates ============
-- Hosts and bars get changes the moment they happen (each person only receives rows they're allowed to read).
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.parties; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.venues; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.menu_items; exception when duplicate_object then null; end;
  end if;
end $$;
