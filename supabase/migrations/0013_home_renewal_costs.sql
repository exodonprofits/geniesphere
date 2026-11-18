-- 0013_home_renewal_costs.sql — Premiums and fees on renewals (ADR-027)
--
-- Renewal dates already live on home_maintenance_items (is_renewal, next_due
-- = expiry). This adds what a renewal costs, for the Home page's yearly
-- totals: "Insurance renewal · F-150 · $640 every 6 months · State Farm".
--
--   * One row per renewal item: amount per period (cents) and provider name.
--   * Owners and adults only. Assistants see the renewal and its date, never
--     the amount (separate table, so RLS can hide it; ADR-026).
--   * Not sent to AI: gs-ai-gateway reads items, not this table.
--   * No policy numbers, account numbers or logins (research "never store").
-- Removing an item (active = false) keeps the row; deleting it cascades.

begin;

-- Items get a (id, household_id) key so a cost can't point across households.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'home_maintenance_items_id_household_key') then
    alter table public.home_maintenance_items
      add constraint home_maintenance_items_id_household_key unique (id, household_id);
  end if;
end $$;

create table if not exists public.home_renewal_costs (
  item_id uuid primary key,
  household_id uuid not null references public.households(id) on delete cascade,
  amount_cents integer check (amount_cents is null or amount_cents between 0 and 100000000),
  provider text check (provider is null or length(btrim(provider)) between 1 and 60),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  check (amount_cents is not null or provider is not null),
  constraint home_renewal_costs_item_fk foreign key (item_id, household_id)
    references public.home_maintenance_items (id, household_id) on delete cascade
);
create index if not exists home_renewal_costs_household_idx on public.home_renewal_costs (household_id);

alter table public.home_renewal_costs enable row level security;
drop policy if exists "home_renewal_costs adult access" on public.home_renewal_costs;
create policy "home_renewal_costs adult access" on public.home_renewal_costs
  for all to authenticated
  using (public.is_household_adult(household_id))
  with check (public.is_household_adult(household_id));
revoke all on public.home_renewal_costs from anon, authenticated;
grant select, insert, update, delete on public.home_renewal_costs to authenticated;

commit;
