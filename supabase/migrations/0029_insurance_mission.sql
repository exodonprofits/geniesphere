-- 0029_insurance_mission.sql — The first mission: car insurance renewal (ADR-043).
--
-- A mission is an errand a Genie runs over days (ADR-038): it notices, prepares,
-- reaches out, tracks, compares and closes out. Every step that touches the
-- outside world waits for a person. Owner decision 2026-12-03: outreach is a
-- draft the person approves and sends from their own Mail; GenieSphere never
-- sends anything to a third party.
--
--   * The Insurance Genie (agent 'insurance') looks once a day for vehicle
--     insurance renewals (Home renewal items, 0011) 7-45 days away. Vehicles
--     renewing on the same day are one policy, so one suggestion covers them:
--     "Shop car insurance before it renews Jan 15". Household-wide, owners and
--     adults, under the same 8-suggestion cap.
--   * Approving starts a mission (household_missions) through gs_mission_start.
--     The mission page keeps its own working state in `data` (quote packet,
--     requests to agents, quotes); people edit it with their own RLS.
--   * gs_mission_close records the choice and renews the vehicles' insurance
--     items from their renewal date (6 or 12 months), which closes their tasks.
--     gs_mission_cancel stops it. Both are logged in the activity log.
--   * Never stored: license numbers, VINs, policy numbers. The page refuses
--     them; `data` also refuses any run of 9+ digits (ids aside).
--
-- Rollback:
--   select cron.unschedule('missions-run');
--   drop table public.household_missions;
--   drop function public.gs_missions_scan(uuid), public.gs_mission_start(uuid),
--     public.gs_mission_close(uuid, jsonb), public.gs_mission_cancel(uuid);
--   restore 0027's suggestion checks and 0025's gs_agents_run_mine.

begin;

-- 1. The Insurance Genie's suggestion.
alter table public.household_suggestions drop constraint if exists household_suggestions_agent_check;
alter table public.household_suggestions add constraint household_suggestions_agent_check
  check (agent in ('upkeep', 'chores', 'finance', 'insurance'));
alter table public.household_suggestions drop constraint if exists household_suggestions_kind_check;
alter table public.household_suggestions add constraint household_suggestions_kind_check
  check (kind in ('upkeep.book_vendor', 'chores.assign', 'chores.rebalance', 'chores.routine', 'finance.credit_expiring',
                  'insurance.start_mission'));

-- 2. Missions.
create table if not exists public.household_missions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  kind text not null,
  due_date date not null,
  item_ids uuid[] not null default '{}',
  status text not null default 'active',
  data jsonb not null default '{}'::jsonb,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint household_missions_kind_check check (kind in ('insurance.auto_renewal')),
  constraint household_missions_status_check check (status in ('active', 'done', 'cancelled')),
  constraint household_missions_data_size check (octet_length(data::text) <= 20000),
  -- Never-store list: no SSN, card, license or policy numbers (9+ digits in a
  -- row), ids aside.
  constraint household_missions_data_numbers check (
    regexp_replace(data::text, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '', 'gi') !~ '[0-9]{9,}'),
  constraint household_missions_unique unique (household_id, kind, due_date)
);
create index if not exists household_missions_active_idx on public.household_missions (household_id) where status = 'active';

alter table public.household_missions enable row level security;
drop policy if exists "household_missions adult read" on public.household_missions;
create policy "household_missions adult read" on public.household_missions
  for select to authenticated using (public.is_household_adult(household_id));
drop policy if exists "household_missions adult update" on public.household_missions;
create policy "household_missions adult update" on public.household_missions
  for update to authenticated using (public.is_household_adult(household_id) and status = 'active')
  with check (public.is_household_adult(household_id) and status = 'active');
revoke all on public.household_missions from anon, authenticated;
grant select on public.household_missions to authenticated;
-- Only the working state; starting, finishing and stopping go through the functions below.
grant update (data, updated_at) on public.household_missions to authenticated;

-- 3. The Insurance Genie: vehicle insurance renewing 7-45 days from now.
create or replace function public.gs_missions_scan(p_household uuid default null)
returns integer language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Chicago')::date;
  added integer := 0;
  n integer;
  room integer;
  h record;
  r record;
begin
  -- A pending suggestion whose policy was renewed another way is resolved.
  update public.household_suggestions s set status = 'resolved', decided_at = now()
   where s.status = 'pending' and s.kind = 'insurance.start_mission'
     and (p_household is null or s.household_id = p_household)
     and not exists (select 1 from public.home_maintenance_items i
                      where i.id::text in (select jsonb_array_elements_text(s.payload->'itemIds'))
                        and i.active and i.next_due = (s.payload->>'due')::date);

  for h in select hh.id from public.households hh
            where (p_household is null or hh.id = p_household)
              and exists (select 1 from public.household_members m where m.household_id = hh.id and m.role in ('owner', 'adult'))
  loop
    room := 8 - (select count(*) from public.household_suggestions s
                  where s.household_id = h.id and s.status = 'pending' and s.for_user_id is null);
    continue when room <= 0;
    for r in
      select i.next_due as due, array_agg(i.id order by a.name) as ids, array_agg(a.name order by a.name) as names
        from public.home_maintenance_items i
        join public.household_assets a on a.id = i.asset_id and a.active and a.kind = 'vehicle'
       where i.household_id = h.id and i.active and i.is_renewal
         and (i.template_key = 'insurance' or i.title ilike '%insurance%')
         and i.next_due between today + 7 and today + 45
         and not exists (select 1 from public.household_missions m
                          where m.household_id = h.id and m.kind = 'insurance.auto_renewal' and m.due_date = i.next_due)
       group by i.next_due
       order by i.next_due
    loop
      exit when room <= 0;
      insert into public.household_suggestions (household_id, agent, kind, dedupe_key, title, detail, payload)
      values (h.id, 'insurance', 'insurance.start_mission', 'mission:auto_insurance:' || r.due,
              'Shop car insurance before it renews ' || to_char(r.due, 'Mon FMDD'),
              left(array_to_string(r.names, ', ') || '. I’ll put together a quote packet and draft requests to your agents; you send each one from your own Mail.', 300),
              jsonb_build_object('due', r.due, 'itemIds', to_jsonb(r.ids), 'vehicles', to_jsonb(r.names)))
      on conflict (household_id, dedupe_key) do nothing;
      get diagnostics n = row_count;
      added := added + n; room := room - n;
    end loop;
  end loop;
  return added;
end $$;
revoke all on function public.gs_missions_scan(uuid) from public, anon, authenticated;

-- The dashboard's "check again" runs both.
create or replace function public.gs_agents_run_mine(p_household uuid)
returns integer language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not public.is_household_adult(p_household) then
    raise exception 'Only an adult in the household can see suggestions.' using errcode = '42501';
  end if;
  return public.gs_agents_run(p_household) + public.gs_missions_scan(p_household);
end $$;

-- 4. Start: from the suggestion. Returns the mission (an existing one for the
-- same renewal if another adult started it first).
create or replace function public.gs_mission_start(p_suggestion uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  s record;
  mid uuid;
  ids uuid[];
begin
  select * into s from public.household_suggestions where id = p_suggestion;
  if not found or s.for_user_id is not null or not public.is_household_adult(s.household_id) then
    raise exception 'Only an adult in the household can start this.' using errcode = '42501';
  end if;
  if s.kind <> 'insurance.start_mission' then
    raise exception 'That suggestion is not a mission.' using errcode = '22023';
  end if;
  select coalesce(array_agg(x::uuid), '{}') into ids from jsonb_array_elements_text(s.payload->'itemIds') x;
  insert into public.household_missions (household_id, kind, due_date, item_ids, data)
  values (s.household_id, 'insurance.auto_renewal', (s.payload->>'due')::date, ids,
          jsonb_build_object('vehicles', s.payload->'vehicles', 'packet', '{}'::jsonb, 'requests', '[]'::jsonb))
  on conflict (household_id, kind, due_date) do nothing
  returning id into mid;
  if mid is null then
    select id into mid from public.household_missions
     where household_id = s.household_id and kind = 'insurance.auto_renewal' and due_date = (s.payload->>'due')::date;
  else
    perform public.gs_log_activity(s.household_id, 'home', 'started',
      'started a car insurance renewal mission (renews ' || to_char((s.payload->>'due')::date, 'Mon FMDD') || ')', mid);
  end if;
  update public.household_suggestions set status = 'approved', decided_by = auth.uid(), decided_at = now()
   where id = p_suggestion and status = 'pending';
  return mid;
end $$;

-- 5. Finish: p_choice { insurer, termDays (182|365), premiumCents?, kept? }.
-- Renews each vehicle's insurance item still on the mission's date.
create or replace function public.gs_mission_close(p_id uuid, p_choice jsonb)
returns boolean language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  m record;
  term integer := coalesce((p_choice->>'termDays')::integer, 0);
  next date;
  today date := (now() at time zone 'America/Chicago')::date;
  who text := left(btrim(coalesce(p_choice->>'insurer', '')), 80);
begin
  select * into m from public.household_missions where id = p_id;
  if not found or not public.is_household_adult(m.household_id) then
    raise exception 'Only an adult in the household can finish this.' using errcode = '42501';
  end if;
  if term not in (182, 365) or who = '' then
    raise exception 'Choose the insurer and a 6- or 12-month term.' using errcode = '22023';
  end if;
  if m.status <> 'active' then return false; end if;
  next := m.due_date + term;
  while next <= today loop next := next + term; end loop;
  update public.home_maintenance_items
     set every_days = term, next_due = next, last_done = today, updated_at = now()
   where id = any (m.item_ids) and household_id = m.household_id and active and next_due = m.due_date;
  update public.household_missions
     set status = 'done', closed_at = now(), updated_at = now(),
         data = data || jsonb_build_object('decision', jsonb_build_object(
           'insurer', who, 'termDays', term, 'kept', coalesce((p_choice->>'kept')::boolean, false),
           'premiumCents', case when (p_choice->>'premiumCents') ~ '^[0-9]{1,8}$' then (p_choice->>'premiumCents')::integer end,
           'decidedBy', auth.uid(), 'nextRenewal', next))
   where id = p_id;
  perform public.gs_log_activity(m.household_id, 'home', 'finished',
    'finished the car insurance renewal: ' || public.gs_q(who) || ' until ' || to_char(next, 'Mon FMDD, YYYY'), p_id);
  return true;
end $$;

create or replace function public.gs_mission_cancel(p_id uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  m record;
begin
  select * into m from public.household_missions where id = p_id;
  if not found or not public.is_household_adult(m.household_id) then
    raise exception 'Only an adult in the household can stop this.' using errcode = '42501';
  end if;
  update public.household_missions set status = 'cancelled', closed_at = now(), updated_at = now()
   where id = p_id and status = 'active';
  if found then
    perform public.gs_log_activity(m.household_id, 'home', 'stopped', 'stopped the car insurance renewal mission', p_id);
  end if;
  return found;
end $$;

revoke all on function public.gs_mission_start(uuid), public.gs_mission_close(uuid, jsonb), public.gs_mission_cancel(uuid) from public, anon;
grant execute on function public.gs_mission_start(uuid), public.gs_mission_close(uuid, jsonb), public.gs_mission_cancel(uuid) to authenticated;

-- 6. Daily, right after the household agents (10:40 UTC).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'missions-run';
    perform cron.schedule('missions-run', '42 10 * * *', 'select public.gs_missions_scan(null)');
  end if;
end $$;

commit;
