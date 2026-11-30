-- 0013_benefits.sql — Benefits & Memberships (ADR-027, docs/BENEFITS-SPEC.md)
--
-- Target: GenieSphere project (nxgtefbqizvihwikqnaw, ADR-015). Additive only.
-- Not yet applied: tested on local Postgres (tests/db/run.sh), waiting on
-- owner approval before it is applied to the project.
--
-- Owner-private by design. Household membership grants nothing here: every
-- user table carries owner_user_id and RLS allows only that user. A spouse,
-- an assistant or another household cannot read, write or count these rows.
-- Nothing here feeds household tasks, notifications, digests or Genie.
--
--   benefits_card_catalog     products (2 seeded, identity only)
--   benefits_catalog_versions versioned benefit terms; seeded UNVERIFIED with
--                             no amounts (spec §6); writes only by migration
--   benefits_user_cards       a person's cards: nickname, fee, renewal date.
--                             No card number, last 4, CVV or login, ever.
--   benefits_card_benefits    per-card custom benefits and owner-confirmed
--                             overrides of catalog terms
--   benefits_enrollments      enrolled / not / unknown, reminder opt-out
--   benefits_periods          one row per benefit period; allowance is a
--                             snapshot and never rewritten
--   benefits_usage            redemptions and reversals; never deleted,
--                             idempotent, over-cap entries rejected
--
-- Deferred (spec allows): benefits_card_shares (sharing) and
-- benefits_reminder_log (reminders stay inside the module for the MVP).
--
-- Rollback: remove the module's entry points; keep the tables and data.
-- Dropping tables needs explicit owner approval and a backup:
--   drop table public.benefits_usage, public.benefits_periods,
--     public.benefits_enrollments, public.benefits_card_benefits,
--     public.benefits_user_cards, public.benefits_catalog_versions,
--     public.benefits_card_catalog;
--   drop function public.benefits_guard_card_number(text),
--     public.benefits_owner_guard(), public.benefits_cards_guard(),
--     public.benefits_periods_guard(), public.benefits_usage_guard(),
--     public.benefits_touch_updated_at();

begin;

-- 0. Helpers ------------------------------------------------------------------

-- Free text must never hold a card or account number: reject 12+ digits
-- (spaces and dashes allowed between them).
create or replace function public.benefits_guard_card_number(t text)
returns boolean
language sql
immutable
as $$ select t is null or t !~ '([0-9][ -]?){12,}' $$;

create or replace function public.benefits_touch_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

-- Owner can never be changed on any benefits row.
create or replace function public.benefits_owner_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.owner_user_id is distinct from old.owner_user_id then
    raise exception 'Owner cannot be changed.' using errcode = '42501';
  end if;
  return new;
end
$$;

-- 1. Catalog ------------------------------------------------------------------

create table if not exists public.benefits_card_catalog (
  id uuid primary key default gen_random_uuid(),
  product_key text not null unique check (product_key ~ '^[a-z0-9_]{3,60}$'),
  issuer text not null check (length(btrim(issuer)) between 1 and 60),
  country text not null default 'US' check (country ~ '^[A-Z]{2}$'),
  variant text check (variant is null or length(variant) <= 60),
  display_name text not null check (length(btrim(display_name)) between 1 and 80),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.benefits_catalog_versions (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.benefits_card_catalog(id) on delete restrict,
  benefit_key text not null check (benefit_key ~ '^[a-z0-9_]{2,60}$'),
  version integer not null default 1 check (version >= 1),
  effective_from date,
  effective_to date,                      -- exclusive
  title text not null check (length(btrim(title)) between 1 and 80),
  kind text not null check (kind in ('credit', 'access', 'status', 'membership', 'protection', 'other')),
  cap_cents integer check (cap_cents is null or cap_cents between 0 and 100000000),
  currency text not null default 'USD' check (currency = 'USD'),
  cadence text check (cadence is null or cadence in
    ('month', 'quarter', 'half_year', 'calendar_year', 'card_year', 'one_time', 'per_trip', 'none')),
  enrollment_required boolean,            -- null = unknown
  eligibility text check (eligibility is null or length(eligibility) <= 400),
  terms_summary text check (terms_summary is null or length(terms_summary) <= 600),
  source_url text check (source_url is null or source_url ~ '^https://[^ ]+$'),
  verified_on date,
  verification text not null default 'unverified' check (verification in ('verified', 'unverified')),
  created_at timestamptz not null default now(),
  unique (product_id, benefit_key, version),
  check (effective_to is null or effective_from is null or effective_to > effective_from),
  -- "Verified" needs its source and date; amounts and cadence only when verified.
  check (verification = 'unverified' or (source_url is not null and verified_on is not null)),
  check (verification = 'verified' or cap_cents is null)
);
create index if not exists benefits_catalog_versions_product_idx
  on public.benefits_catalog_versions (product_id, benefit_key);

alter table public.benefits_card_catalog enable row level security;
alter table public.benefits_catalog_versions enable row level security;
create policy "benefits catalog read" on public.benefits_card_catalog
  for select to authenticated using (true);
create policy "benefits catalog versions read" on public.benefits_catalog_versions
  for select to authenticated using (true);
revoke all on public.benefits_card_catalog, public.benefits_catalog_versions from anon, authenticated;
grant select on public.benefits_card_catalog, public.benefits_catalog_versions to authenticated;

-- Seed: products, and benefit names from the spec's candidate list. Every
-- term is UNVERIFIED with no amount and no cadence until confirmed from the
-- issuer's official terms (spec §6). Changes arrive as new versions.
insert into public.benefits_card_catalog (product_key, issuer, country, variant, display_name)
values
  ('amex_platinum_us', 'American Express', 'US', 'Personal (consumer)', 'The Platinum Card from American Express'),
  ('chase_united_club_business_us', 'Chase', 'US', 'Business', 'United Club Business Card')
on conflict (product_key) do nothing;

insert into public.benefits_catalog_versions (product_id, benefit_key, title, kind)
select c.id, b.key, b.title, b.kind
  from public.benefits_card_catalog c
  join (values
    ('amex_platinum_us', 'uber_cash', 'Uber Cash', 'credit'),
    ('amex_platinum_us', 'uber_one', 'Uber One membership', 'membership'),
    ('amex_platinum_us', 'digital_entertainment', 'Digital entertainment credit', 'credit'),
    ('amex_platinum_us', 'hotel_credit', 'Hotel credit', 'credit'),
    ('amex_platinum_us', 'airline_incidental', 'Airline incidental credit', 'credit'),
    ('amex_platinum_us', 'resy', 'Resy credit', 'credit'),
    ('amex_platinum_us', 'lululemon', 'lululemon credit', 'credit'),
    ('amex_platinum_us', 'walmart_plus', 'Walmart+ membership', 'membership'),
    ('amex_platinum_us', 'clear_plus', 'CLEAR+ membership', 'membership'),
    ('amex_platinum_us', 'lounge_access', 'Airport lounge access', 'access'),
    ('amex_platinum_us', 'hotel_status', 'Hotel elite status', 'status'),
    ('chase_united_club_business_us', 'united_club', 'United Club membership', 'access'),
    ('chase_united_club_business_us', 'rideshare', 'Rideshare credit', 'credit'),
    ('chase_united_club_business_us', 'instacart', 'Instacart benefits', 'credit'),
    ('chase_united_club_business_us', 'hotel_benefits', 'Hotel benefits', 'other'),
    ('chase_united_club_business_us', 'rental_car', 'Rental car benefits', 'other'),
    ('chase_united_club_business_us', 'travel_credits', 'FareLock and travel credits', 'credit'),
    ('chase_united_club_business_us', 'checked_bags', 'Free checked bags', 'access'),
    ('chase_united_club_business_us', 'premier_access', 'Premier Access', 'access'),
    ('chase_united_club_business_us', 'pqp_milestones', 'PQP and spending milestones', 'other')
  ) as b(product_key, key, title, kind) on b.product_key = c.product_key
on conflict (product_id, benefit_key, version) do nothing;

-- 2. Cards --------------------------------------------------------------------

create table if not exists public.benefits_user_cards (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete set null,   -- context only, never access
  product_id uuid references public.benefits_card_catalog(id) on delete restrict,   -- null = custom card
  nickname text not null check (length(btrim(nickname)) between 1 and 60),
  variant text check (variant is null or length(variant) <= 60),
  usage text not null default 'personal' check (usage in ('personal', 'business')),
  business_label text check (business_label is null or length(business_label) <= 80),
  annual_fee_cents integer check (annual_fee_cents is null or annual_fee_cents between 0 and 10000000),
  currency text not null default 'USD' check (currency = 'USD'),
  renewal_date date,
  opened_on date,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_user_id),
  check (usage = 'business' or business_label is null),
  constraint benefits_user_cards_no_card_number check (public.benefits_guard_card_number(nickname)
    and public.benefits_guard_card_number(variant) and public.benefits_guard_card_number(business_label))
);
create index if not exists benefits_user_cards_owner_idx on public.benefits_user_cards (owner_user_id);

-- 3. Per-card benefits: custom ones, and owner-confirmed overrides -------------

create table if not exists public.benefits_card_benefits (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null,
  owner_user_id uuid not null default auth.uid(),
  benefit_key text not null check (benefit_key ~ '^[a-z0-9_]{2,60}$'),
  catalog_version_id uuid references public.benefits_catalog_versions(id) on delete restrict,
  title text check (title is null or length(btrim(title)) between 1 and 80),
  kind text check (kind is null or kind in ('credit', 'access', 'status', 'membership', 'protection', 'other')),
  cap_cents integer check (cap_cents is null or cap_cents between 0 and 100000000),
  currency text not null default 'USD' check (currency = 'USD'),
  cadence text check (cadence is null or cadence in
    ('month', 'quarter', 'half_year', 'calendar_year', 'card_year', 'one_time', 'per_trip', 'none')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (card_id, owner_user_id) references public.benefits_user_cards (id, owner_user_id) on delete cascade,
  unique (card_id, benefit_key),
  -- A custom benefit (no catalog row) needs its own title and kind.
  check (catalog_version_id is not null or (title is not null and kind is not null)),
  constraint benefits_card_benefits_no_card_number check (public.benefits_guard_card_number(title))
);

-- 4. Enrollment ----------------------------------------------------------------

create table if not exists public.benefits_enrollments (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null,
  owner_user_id uuid not null default auth.uid(),
  benefit_key text not null check (benefit_key ~ '^[a-z0-9_]{2,60}$'),
  state text not null default 'unknown' check (state in ('unknown', 'enrolled', 'not_enrolled', 'not_required')),
  enrolled_on date,
  reminders_off boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (card_id, owner_user_id) references public.benefits_user_cards (id, owner_user_id) on delete cascade,
  unique (card_id, benefit_key)
);

-- 5. Periods -------------------------------------------------------------------

create table if not exists public.benefits_periods (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null,
  owner_user_id uuid not null default auth.uid(),
  benefit_key text not null check (benefit_key ~ '^[a-z0-9_]{2,60}$'),
  period_start date not null,
  period_end date not null,               -- exclusive
  allowance_cents integer check (allowance_cents is null or allowance_cents between 0 and 100000000),  -- null = unknown
  source text not null check (source in ('catalog', 'override', 'custom')),
  catalog_version_id uuid references public.benefits_catalog_versions(id) on delete restrict,
  eligibility text not null default 'unknown' check (eligibility in ('eligible', 'not_eligible', 'unknown')),
  created_at timestamptz not null default now(),
  foreign key (card_id, owner_user_id) references public.benefits_user_cards (id, owner_user_id) on delete cascade,
  unique (card_id, benefit_key, period_start),
  unique (id, card_id, owner_user_id),
  check (period_end > period_start)
);
create index if not exists benefits_periods_card_idx on public.benefits_periods (card_id, period_end);

-- 6. Usage ---------------------------------------------------------------------

create table if not exists public.benefits_usage (
  id uuid primary key default gen_random_uuid(),
  period_id uuid not null,
  card_id uuid not null,
  owner_user_id uuid not null default auth.uid(),
  entry text not null default 'use' check (entry in ('use', 'reversal')),
  reversal_of uuid references public.benefits_usage(id) on delete restrict,
  used_on date not null,
  credited_cents integer not null check (credited_cents between 1 and 100000000),
  realized_value_cents integer check (realized_value_cents is null or realized_value_cents between 0 and 100000000),
  status text not null default 'confirmed' check (status in ('pending', 'confirmed', 'cancelled')),
  note text check (note is null or length(note) <= 140),
  idempotency_key text not null check (idempotency_key ~ '^[A-Za-z0-9_-]{8,80}$'),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  foreign key (period_id, card_id, owner_user_id)
    references public.benefits_periods (id, card_id, owner_user_id) on delete cascade,
  unique (card_id, idempotency_key),
  check ((entry = 'reversal') = (reversal_of is not null)),
  check (entry = 'use' or status = 'confirmed'),
  constraint benefits_usage_no_card_number check (public.benefits_guard_card_number(note))
);
create index if not exists benefits_usage_period_idx on public.benefits_usage (period_id);

-- 7. Guards --------------------------------------------------------------------

create or replace function public.benefits_cards_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- A household on a card is context for the owner, so it must be theirs.
  if new.household_id is not null
     and (tg_op = 'INSERT' or new.household_id is distinct from old.household_id)
     and not public.is_household_member(new.household_id) then
    raise exception 'Not a member of that household.' using errcode = '42501';
  end if;
  return new;
end
$$;

-- Periods: the allowance and dates are a snapshot. Only eligibility changes.
create or replace function public.benefits_periods_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if (new.card_id, new.benefit_key, new.period_start, new.period_end,
      new.allowance_cents, new.source, new.catalog_version_id)
     is distinct from
     (old.card_id, old.benefit_key, old.period_start, old.period_end,
      old.allowance_cents, old.source, old.catalog_version_id) then
    raise exception 'A benefit period cannot be rewritten.' using errcode = '42501';
  end if;
  return new;
end
$$;

-- Usage: dates inside the period, reversals bounded, confirmed totals within
-- the allowance. Rejected, never truncated. Updates only move a pending entry
-- to confirmed or cancelled.
create or replace function public.benefits_usage_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  p record;
  orig record;
  reversed integer;
  confirmed integer;
begin
  if tg_op = 'UPDATE' then
    if (new.period_id, new.card_id, new.entry, new.reversal_of, new.used_on, new.credited_cents,
        new.realized_value_cents, new.note, new.idempotency_key, new.created_by, new.created_at)
       is distinct from
       (old.period_id, old.card_id, old.entry, old.reversal_of, old.used_on, old.credited_cents,
        old.realized_value_cents, old.note, old.idempotency_key, old.created_by, old.created_at)
       or not (old.status = 'pending' and new.status in ('confirmed', 'cancelled')) then
      raise exception 'Only a pending entry can be confirmed or cancelled. Use a reversal to correct a confirmed one.'
        using errcode = '42501';
    end if;
    if new.status <> 'confirmed' then
      return new;
    end if;
  end if;

  -- Lock the period so two entries can't pass the cap check at once.
  select * into p from public.benefits_periods where id = new.period_id for update;
  if not found then
    raise exception 'Unknown benefit period.' using errcode = '42501';
  end if;

  if new.entry = 'reversal' then
    -- Refunds can post after the period ends, never before it starts.
    if new.used_on < p.period_start then
      raise exception 'A reversal cannot be dated before its period starts.' using errcode = '23514';
    end if;
    select * into orig from public.benefits_usage where id = new.reversal_of;
    if not found or orig.period_id <> new.period_id or orig.entry <> 'use' or orig.status <> 'confirmed' then
      raise exception 'Only a confirmed entry in the same period can be reversed.' using errcode = '23514';
    end if;
    select coalesce(sum(credited_cents), 0) into reversed
      from public.benefits_usage
     where reversal_of = new.reversal_of and entry = 'reversal' and status = 'confirmed';
    if reversed + new.credited_cents > orig.credited_cents then
      raise exception 'A reversal cannot exceed the original entry.' using errcode = '23514';
    end if;
    return new;
  end if;

  if new.used_on < p.period_start or new.used_on >= p.period_end then
    raise exception 'That date is outside this benefit period (% to %).', p.period_start, p.period_end - 1
      using errcode = '23514';
  end if;

  if new.status = 'confirmed' and p.allowance_cents is not null then
    select coalesce(sum(case when entry = 'use' then credited_cents else -credited_cents end), 0)
      into confirmed
      from public.benefits_usage
     where period_id = new.period_id and status = 'confirmed' and id <> new.id;
    if confirmed + new.credited_cents > p.allowance_cents then
      raise exception 'That is more than the % cents left in this period.', greatest(p.allowance_cents - confirmed, 0)
        using errcode = '23514';
    end if;
  end if;
  return new;
end
$$;

drop trigger if exists benefits_user_cards_guard on public.benefits_user_cards;
create trigger benefits_user_cards_guard before insert or update on public.benefits_user_cards
  for each row execute function public.benefits_cards_guard();
drop trigger if exists benefits_periods_guard on public.benefits_periods;
create trigger benefits_periods_guard before update on public.benefits_periods
  for each row execute function public.benefits_periods_guard();
drop trigger if exists benefits_usage_guard on public.benefits_usage;
create trigger benefits_usage_guard before insert or update on public.benefits_usage
  for each row execute function public.benefits_usage_guard();

do $$
declare t text;
begin
  foreach t in array array['benefits_user_cards', 'benefits_card_benefits', 'benefits_enrollments',
                           'benefits_periods', 'benefits_usage'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_owner', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.benefits_owner_guard()',
                   t || '_owner', t);
  end loop;
  foreach t in array array['benefits_user_cards', 'benefits_card_benefits', 'benefits_enrollments'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_touch', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.benefits_touch_updated_at()',
                   t || '_touch', t);
  end loop;
end
$$;

-- 8. RLS: owner only, every command --------------------------------------------

do $$
declare t text;
begin
  foreach t in array array['benefits_user_cards', 'benefits_card_benefits', 'benefits_enrollments',
                           'benefits_periods', 'benefits_usage'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (owner_user_id = auth.uid())',
                   t || ' owner select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (owner_user_id = auth.uid())',
                   t || ' owner insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (owner_user_id = auth.uid()) with check (owner_user_id = auth.uid())',
                   t || ' owner update', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end
$$;

-- Cards are archived, never deleted from the browser, so their periods and
-- usage history stay. Periods and usage are history too (corrections are
-- reversals). Custom benefits and enrollments can be removed by their owner.
create policy "benefits_card_benefits owner delete" on public.benefits_card_benefits
  for delete to authenticated using (owner_user_id = auth.uid());
create policy "benefits_enrollments owner delete" on public.benefits_enrollments
  for delete to authenticated using (owner_user_id = auth.uid());

grant select, insert, update on public.benefits_user_cards to authenticated;
grant select, insert, update, delete on public.benefits_card_benefits to authenticated;
grant select, insert, update, delete on public.benefits_enrollments to authenticated;
grant select, insert on public.benefits_periods to authenticated;
grant update (eligibility) on public.benefits_periods to authenticated;
grant select, insert on public.benefits_usage to authenticated;
grant update (status) on public.benefits_usage to authenticated;

revoke all on function public.benefits_guard_card_number(text) from public, anon;
grant execute on function public.benefits_guard_card_number(text) to authenticated, service_role;

commit;
