-- 0020_household_vendors.sql — Vendors & staff for Home Genie (ADR-030).
--
-- A household's own contact list of the people who look after its homes and
-- vehicles: plumber, HVAC, landscaper, pool service (vendor), and household
-- staff such as a housekeeper or nanny (staff). Staff who use GenieSphere are
-- members; this list is only how to reach someone.
--
-- Who can do what (RLS, enforced here):
--   owner, adult      read, add, edit, remove
--   assistant         read, add, edit (not remove), link upkeep to a vendor
--   adviser           read only, and only with "Can view homes and vehicles"
--                     (ADR-029); nothing while access has ended
-- Rows are never deleted from the browser: "remove" sets active = false, and
-- upkeep that named the vendor is unlinked.
--
-- Never-store list (CLAUDE.md): notes refuse anything that looks like an
-- alarm, gate, door or lock code, PIN or password followed by digits. The
-- page says so before saving; this check is the backstop.
--
-- Upkeep items can name who does them: home_maintenance_items.vendor_id,
-- same household only (composite foreign key).
--
-- Rollback:
--   alter table public.home_maintenance_items drop column vendor_id;
--   drop table public.household_vendors;
--   drop function public.household_vendors_guard(), public.household_vendor_removed();

begin;

create table if not exists public.household_vendors (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  kind text not null default 'vendor',
  name text not null,
  trade text,
  company text,
  phone text,
  email text,
  notes text,
  active boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint household_vendors_kind_check check (kind in ('vendor', 'staff')),
  constraint household_vendors_name_check check (length(btrim(name)) between 1 and 80),
  constraint household_vendors_trade_check check (trade is null or length(btrim(trade)) between 1 and 40),
  constraint household_vendors_company_check check (company is null or length(btrim(company)) between 1 and 80),
  constraint household_vendors_phone_check check (phone is null or (phone ~ '^[0-9+(). x-]{7,30}$' and phone ~ '[0-9].*[0-9].*[0-9].*[0-9].*[0-9].*[0-9].*[0-9]')),
  constraint household_vendors_email_check check (email is null or (length(email) <= 254 and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')),
  constraint household_vendors_notes_check check (notes is null or length(notes) <= 300),
  constraint household_vendors_notes_no_codes check (
    notes is null or notes !~* '(code|pin|passcode|password|combo|combination)[^0-9a-z]{0,4}[0-9]{3,}'),
  constraint household_vendors_id_household_key unique (id, household_id)
);
create index if not exists household_vendors_household_idx on public.household_vendors (household_id) where active;

alter table public.home_maintenance_items add column if not exists vendor_id uuid;
alter table public.home_maintenance_items drop constraint if exists home_maintenance_items_vendor_fkey;
alter table public.home_maintenance_items add constraint home_maintenance_items_vendor_fkey
  foreign key (vendor_id, household_id) references public.household_vendors (id, household_id);
create index if not exists home_maintenance_items_vendor_idx on public.home_maintenance_items (vendor_id) where vendor_id is not null;

-- Browser edits: nobody moves a vendor to another household; only owners and
-- adults remove (or bring back) one.
create or replace function public.household_vendors_guard()
returns trigger language plpgsql set search_path = public, pg_temp
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if new.household_id <> old.household_id then
    raise exception 'A vendor can''t be moved to another household.' using errcode = '42501';
  end if;
  if new.active is distinct from old.active and not public.is_household_adult(old.household_id) then
    raise exception 'Only an adult in the household can remove a vendor.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists household_vendors_guard on public.household_vendors;
create trigger household_vendors_guard before update on public.household_vendors
  for each row execute function public.household_vendors_guard();

-- Removing a vendor unlinks the upkeep that named them.
create or replace function public.household_vendor_removed()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.home_maintenance_items set vendor_id = null, updated_at = now()
   where vendor_id = new.id and household_id = new.household_id;
  return null;
end $$;
drop trigger if exists household_vendor_removed on public.household_vendors;
create trigger household_vendor_removed after update of active on public.household_vendors
  for each row when (old.active and not new.active) execute function public.household_vendor_removed();

alter table public.household_vendors enable row level security;

drop policy if exists "household_vendors read" on public.household_vendors;
create policy "household_vendors read" on public.household_vendors
  for select to authenticated
  using (public.is_household_member(household_id) or public.adviser_can_view_homes(household_id));
drop policy if exists "household_vendors member insert" on public.household_vendors;
create policy "household_vendors member insert" on public.household_vendors
  for insert to authenticated with check (public.is_household_member(household_id) and active);
drop policy if exists "household_vendors member update" on public.household_vendors;
create policy "household_vendors member update" on public.household_vendors
  for update to authenticated
  using (public.is_household_member(household_id)) with check (public.is_household_member(household_id));

revoke all on public.household_vendors from anon, authenticated;
grant select, insert, update on public.household_vendors to authenticated;
revoke all on function public.household_vendor_removed() from public, anon, authenticated;

commit;
