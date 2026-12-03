-- 0028_family_documents.sql — Family documents in Home (ADR-042).
--
-- People join homes and vehicles in household_assets (kind 'person'), so a
-- passport or driver's license is a renewal item like a plate sticker: a task
-- appears lead_days before it expires, the Upkeep and Chores Genies and the
-- morning briefing see it, and names stay unique per kind (0026).
--
-- Only the expiry date is kept: never a document number (never-store list).
--
--   1. household_assets.kind adds 'person'.
--   2. Longer terms and lead times: every_days up to 3650 (10-year passports),
--      lead_days up to 300 (a passport is flagged ~9 months ahead, because many
--      countries require 6 months' validity and renewal takes weeks).
--   3. home_maintenance_items.term_from_renewal: a new document's term starts
--      when it is renewed (passports, licenses), not at the old expiry
--      (stickers, policies). Completing its task sets next_due = done day + term.
--   4. Activity log says "person" for people.
--
-- Rollback (only while no person rows exist):
--   alter table public.home_maintenance_items drop column term_from_renewal;
--   restore the three checks below to their 0011 values and re-run 0011's
--   home_task_completed and 0021's household_assets_activity.

begin;

-- 1. People.
alter table public.household_assets drop constraint if exists household_assets_kind_check;
alter table public.household_assets add constraint household_assets_kind_check
  check (kind in ('place', 'vehicle', 'person'));

-- 2. Longer terms and lead times.
alter table public.home_maintenance_items drop constraint if exists home_maintenance_items_every_days_check;
alter table public.home_maintenance_items add constraint home_maintenance_items_every_days_check
  check (every_days between 7 and 3650);
alter table public.home_maintenance_items drop constraint if exists home_maintenance_items_lead_days_check;
alter table public.home_maintenance_items add constraint home_maintenance_items_lead_days_check
  check (lead_days between 7 and 300);

-- 3. Term from renewal.
alter table public.home_maintenance_items
  add column if not exists term_from_renewal boolean not null default false;

create or replace function public.home_task_completed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  done_day date := (coalesce(new.completed_at, now()) at time zone 'America/Chicago')::date;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if new.completed_at is not null then
    update public.home_maintenance_items i
       set last_done = done_day,
           next_due = case
             when i.is_renewal and not i.term_from_renewal
               then i.next_due + i.every_days * greatest(1, floor((done_day - i.next_due)::numeric / i.every_days)::int + 1)
             else done_day + i.every_days end,
           updated_at = now()
     where 'home:' || i.id = new.source_ref and i.household_id = new.household_id;
  else
    update public.home_maintenance_items i
       set next_due = coalesce((new.due_at at time zone 'UTC')::date, (now() at time zone 'America/Chicago')::date), updated_at = now()
     where 'home:' || i.id = new.source_ref and i.household_id = new.household_id and i.active;
  end if;
  return null;
end $$;
revoke all on function public.home_task_completed() from public, anon, authenticated;

-- 4. Activity: "added person “Lan”".
create or replace function public.household_assets_activity()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  what text := case new.kind when 'vehicle' then 'vehicle ' when 'person' then 'person ' else 'home ' end || public.gs_q(new.name);
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'INSERT' then
    perform public.gs_log_activity(new.household_id, 'home', 'added', 'added ' || what, new.id);
  elsif old.active and not new.active then
    perform public.gs_log_activity(new.household_id, 'home', 'removed', 'stopped tracking ' || what, new.id);
  elsif (old.name, old.description, old.usage, old.owner_label) is distinct from (new.name, new.description, new.usage, new.owner_label) then
    perform public.gs_log_activity(new.household_id, 'home', 'edited', 'edited ' || what, new.id);
  end if;
  return null;
end $$;
revoke all on function public.household_assets_activity() from public, anon, authenticated;

commit;
