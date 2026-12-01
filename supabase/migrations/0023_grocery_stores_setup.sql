-- 0023_grocery_stores_setup.sql — Stores for Grocery (ADR-033) and the
-- per-person "hide setup checklist" choice (ADR-034).
--
-- 1. household_stores: the household's own stores (Jewel-Osco, Costco…), name
--    plus an optional short note such as "Randall Rd". No addresses, place
--    IDs or map lookups. Everyone in the household (owner, adults, assistant)
--    adds, renames and removes; advisers see nothing (they never see Grocery).
--    Removing sets active = false; its items go back to "Any store".
-- 2. shopping_items.store_id: which store an item is for (null = any store),
--    same household only (composite foreign key).
-- 3. household_item_stores: remembers the last store per item name, so an
--    item added again (by a person, Genie or the meal planner) lands under
--    the same store. Written and read only by triggers here; no browser access.
--    Choosing "Any store" for an item forgets it.
-- 4. household_member_prefs: per person and household; setup_hidden_at hides
--    the dashboard setup checklist on every device.
--
-- Rollback:
--   alter table public.shopping_items drop column store_id;
--   drop table public.household_item_stores, public.household_stores, public.household_member_prefs;
--   drop function public.gs_item_key(text), public.shopping_items_store_default(),
--     public.shopping_items_store_remember(), public.household_store_removed(),
--     public.household_stores_guard();

begin;

-- 1. Stores ------------------------------------------------------------------
create table if not exists public.household_stores (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  name text not null,
  note text,
  position integer not null default 0,
  active boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint household_stores_name_check check (length(btrim(name)) between 1 and 60),
  constraint household_stores_note_check check (note is null or length(btrim(note)) between 1 and 60),
  constraint household_stores_id_household_key unique (id, household_id)
);
create unique index if not exists household_stores_name_idx
  on public.household_stores (household_id, lower(btrim(name))) where active;

create or replace function public.household_stores_guard()
returns trigger language plpgsql set search_path = public, pg_temp
as $$
begin
  if new.household_id <> old.household_id then
    raise exception 'A store can''t be moved to another household.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists household_stores_guard on public.household_stores;
create trigger household_stores_guard before update on public.household_stores
  for each row execute function public.household_stores_guard();

alter table public.household_stores enable row level security;
drop policy if exists "household_stores member read" on public.household_stores;
create policy "household_stores member read" on public.household_stores
  for select to authenticated using (public.is_household_member(household_id));
drop policy if exists "household_stores member insert" on public.household_stores;
create policy "household_stores member insert" on public.household_stores
  for insert to authenticated with check (public.is_household_member(household_id) and active);
drop policy if exists "household_stores member update" on public.household_stores;
create policy "household_stores member update" on public.household_stores
  for update to authenticated
  using (public.is_household_member(household_id)) with check (public.is_household_member(household_id));
revoke all on public.household_stores from anon, authenticated;
grant select, insert, update on public.household_stores to authenticated;

-- 2. Items name a store -----------------------------------------------------------
alter table public.shopping_items add column if not exists store_id uuid;
alter table public.shopping_items drop constraint if exists shopping_items_store_fkey;
alter table public.shopping_items add constraint shopping_items_store_fkey
  foreign key (store_id, household_id) references public.household_stores (id, household_id);
create index if not exists shopping_items_store_idx on public.shopping_items (store_id) where store_id is not null;

-- 3. Remember the last store per item name ------------------------------------------
create or replace function public.gs_item_key(t text)
returns text language sql immutable set search_path = public, pg_temp
as $$ select left(lower(regexp_replace(btrim(coalesce(t, '')), '\s+', ' ', 'g')), 200) $$;

create table if not exists public.household_item_stores (
  household_id uuid not null references public.households (id) on delete cascade,
  name_key text not null,
  store_id uuid not null,
  updated_at timestamptz not null default now(),
  primary key (household_id, name_key),
  constraint household_item_stores_store_fkey foreign key (store_id, household_id)
    references public.household_stores (id, household_id) on delete cascade
);
alter table public.household_item_stores enable row level security;
revoke all on public.household_item_stores from anon, authenticated;

-- New item with no store: use the remembered one, if that store is still active.
create or replace function public.shopping_items_store_default()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if new.store_id is null then
    select m.store_id into new.store_id
      from public.household_item_stores m
      join public.household_stores s on s.id = m.store_id and s.active
     where m.household_id = new.household_id and m.name_key = public.gs_item_key(new.name);
  end if;
  return new;
end $$;
drop trigger if exists shopping_items_store_default on public.shopping_items;
create trigger shopping_items_store_default before insert on public.shopping_items
  for each row execute function public.shopping_items_store_default();

-- A store chosen (or set to "Any store") is remembered (or forgotten).
create or replace function public.shopping_items_store_remember()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if new.store_id is not null then
    insert into public.household_item_stores (household_id, name_key, store_id, updated_at)
    values (new.household_id, public.gs_item_key(new.name), new.store_id, now())
    on conflict (household_id, name_key) do update set store_id = excluded.store_id, updated_at = now();
  elsif tg_op = 'UPDATE' and old.store_id is not null then
    delete from public.household_item_stores
     where household_id = new.household_id and name_key = public.gs_item_key(new.name);
  end if;
  return null;
end $$;
drop trigger if exists shopping_items_store_remember on public.shopping_items;
create trigger shopping_items_store_remember after insert or update of store_id on public.shopping_items
  for each row execute function public.shopping_items_store_remember();

-- Removing a store: its items go to "Any store" and it is forgotten.
create or replace function public.household_store_removed()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.shopping_items set store_id = null where store_id = new.id and household_id = new.household_id;
  delete from public.household_item_stores where store_id = new.id;
  return null;
end $$;
drop trigger if exists household_store_removed on public.household_stores;
create trigger household_store_removed after update of active on public.household_stores
  for each row when (old.active and not new.active) execute function public.household_store_removed();

revoke all on function public.gs_item_key(text), public.shopping_items_store_default(),
  public.shopping_items_store_remember(), public.household_store_removed() from public, anon, authenticated;

-- 4. Per-person, per-household preferences (setup checklist) ---------------------------
create table if not exists public.household_member_prefs (
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null default auth.uid(),
  setup_hidden_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (household_id, user_id)
);
alter table public.household_member_prefs enable row level security;
drop policy if exists "household_member_prefs own row" on public.household_member_prefs;
create policy "household_member_prefs own row" on public.household_member_prefs
  for all to authenticated
  using (user_id = auth.uid() and public.is_household_member(household_id))
  with check (user_id = auth.uid() and public.is_household_member(household_id));
revoke all on public.household_member_prefs from anon, authenticated;
grant select, insert, update on public.household_member_prefs to authenticated;

commit;
