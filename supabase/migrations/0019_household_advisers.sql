-- 0019_household_advisers.sql — Advisers: outside professionals with narrow,
-- owner-granted access (ADR-029).
--
-- An adviser (CPA, wealth manager, attorney, insurance broker, property
-- manager) is invited by the owner and can:
--   * see and complete the tasks assigned to them, nothing else in Tasks;
--   * see the household's name, the owner's name and their own membership;
--   * read their own notifications and choose their own email settings;
--   * if the owner ticked "Can view homes and vehicles": read homes,
--     vehicles and upkeep (read-only).
-- Nothing else: no grocery, meal plans, nutrition, Genie, AI usage, other
-- members, other people's notifications or tasks, Benefits (owner-private),
-- creating households or Benefits cards. Access ends on access_until (Chicago
-- date) if set; the database checks it on every request.
--
-- Deny by default: is_household_member() now means owner, adult or assistant
-- (any role but adviser), so every existing policy that grants "members"
-- leaves advisers out. Advisers get only the explicit policies below.
-- Advisers are added only by the invite function (service role); the browser
-- can edit an adviser's label, homes toggle and end date (owner only) but
-- can't turn anyone into or out of an adviser.
--
-- Rollback:
--   drop the "* adviser *" policies and triggers below; restore
--   is_household_member and is_geniesphere_member to the 0016 definitions
--   (no role filter); restore household_members_role_guard and
--   notify_task_assigned from tests/db/core_prod_rules.sql; set
--   household_invites_role_check back to ('adult', 'assistant'). The new
--   columns can stay.

begin;

-- 1. Columns -------------------------------------------------------------------
alter table public.household_members
  add column if not exists adviser_label text,
  add column if not exists can_view_homes boolean not null default false,
  add column if not exists access_until date;
alter table public.household_members drop constraint if exists household_members_adviser_fields_check;
alter table public.household_members add constraint household_members_adviser_fields_check check (
  (adviser_label is null or length(btrim(adviser_label)) between 1 and 40)
  and (role = 'adviser' or (adviser_label is null and not can_view_homes and access_until is null)));

alter table public.household_invites
  add column if not exists adviser_label text,
  add column if not exists can_view_homes boolean not null default false,
  add column if not exists access_until date;
alter table public.household_invites drop constraint if exists household_invites_role_check;
alter table public.household_invites add constraint household_invites_role_check
  check (role in ('adult', 'assistant', 'adviser'));
alter table public.household_invites drop constraint if exists household_invites_adviser_fields_check;
alter table public.household_invites add constraint household_invites_adviser_fields_check check (
  (adviser_label is null or length(btrim(adviser_label)) between 1 and 40)
  and (role = 'adviser' or (adviser_label is null and not can_view_homes and access_until is null)));
grant select (adviser_label, can_view_homes, access_until) on public.household_invites to authenticated;

-- 2. Who is who -----------------------------------------------------------------
-- Household people: everyone but advisers. Every existing "member" policy uses this.
create or replace function public.is_household_member(h uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select exists (select 1 from public.household_members
                     where household_id = h and user_id = auth.uid() and role <> 'adviser') $$;

-- An adviser whose access has not ended (Chicago date).
create or replace function public.is_household_adviser(h uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select exists (select 1 from public.household_members
                     where household_id = h and user_id = auth.uid() and role = 'adviser'
                       and (access_until is null or access_until >= (now() at time zone 'America/Chicago')::date)) $$;

create or replace function public.adviser_can_view_homes(h uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select exists (select 1 from public.household_members
                     where household_id = h and user_id = auth.uid() and role = 'adviser' and can_view_homes
                       and (access_until is null or access_until >= (now() at time zone 'America/Chicago')::date)) $$;

-- Creating households and Benefits cards (0016) stays with household people.
create or replace function public.is_geniesphere_member()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select exists (select 1 from public.household_members where user_id = auth.uid() and role <> 'adviser') $$;

revoke all on function public.is_household_adviser(uuid), public.adviser_can_view_homes(uuid) from public, anon;
grant execute on function public.is_household_adviser(uuid), public.adviser_can_view_homes(uuid) to authenticated, service_role;

-- 3. Guards ----------------------------------------------------------------------
-- Roles from the browser: adult or assistant as before; an adviser row may be
-- edited (label, homes toggle, end date) but no one becomes or stops being one.
create or replace function public.household_members_role_guard()
returns trigger language plpgsql set search_path = public, pg_temp
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.role = 'owner' and new.role <> 'owner' then
      raise exception 'The household owner''s role can''t be changed.' using errcode = '42501';
    end if;
    if old.role = 'owner' then
      return new;
    end if;
    if new.household_id <> old.household_id or new.user_id <> old.user_id then
      raise exception 'Members can''t be moved.' using errcode = '42501';
    end if;
    if (old.role = 'adviser') <> (new.role = 'adviser') then
      raise exception 'An adviser can''t become a household member, or the other way round. Invite them again instead.' using errcode = '42501';
    end if;
    if new.role = 'adviser' then
      return new;
    end if;
  end if;
  if new.role not in ('adult', 'assistant') then
    raise exception 'A member can be an adult or an assistant.' using errcode = '42501';
  end if;
  return new;
end $$;

-- An adviser may only mark their task done or not done.
create or replace function public.household_tasks_adviser_guard()
returns trigger language plpgsql set search_path = public, pg_temp
as $$
begin
  if current_user <> 'authenticated' or public.is_household_member(old.household_id) then
    return new;
  end if;
  if (new.household_id, new.title, new.notes, new.source_module, new.source_ref, new.assigned_to, new.due_at, new.created_by, new.created_at)
     is distinct from
     (old.household_id, old.title, old.notes, old.source_module, old.source_ref, old.assigned_to, old.due_at, old.created_by, old.created_at) then
    raise exception 'Advisers can mark their tasks done, but not change them.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists household_tasks_adviser_guard on public.household_tasks;
create trigger household_tasks_adviser_guard before update on public.household_tasks
  for each row execute function public.household_tasks_adviser_guard();

-- Assigning a task to an adviser whose access has ended notifies no one.
create or replace function public.notify_task_assigned()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  who text;
begin
  if new.assigned_to is null or new.completed_at is not null then return null; end if;
  if new.assigned_to = auth.uid() then return null; end if;
  if tg_op = 'UPDATE' and old.assigned_to is not distinct from new.assigned_to then return null; end if;
  if not exists (select 1 from public.household_members m where m.household_id = new.household_id and m.user_id = new.assigned_to
                   and (m.role <> 'adviser' or m.access_until is null
                        or m.access_until >= (now() at time zone 'America/Chicago')::date)) then
    return null;
  end if;
  select coalesce(nullif(btrim(m.display_name), ''), split_part(m.email, '@', 1))
    into who from public.household_members m
   where m.household_id = new.household_id and m.user_id = auth.uid();
  insert into public.household_notifications (household_id, user_id, source_module, kind, title, body, link, ref, email_status)
  values (new.household_id, new.assigned_to, coalesce(new.source_module, 'tasks'), 'task_assigned',
          left(coalesce(who, 'Someone'), 40) || ' assigned you: ' || left(new.title, 150),
          case when new.due_at is null then null
               else 'Due ' || to_char((new.due_at at time zone 'UTC')::date, 'Dy, Mon FMDD') end,
          '/core/tasks/index.html', 'assign:' || new.id, 'pending')
  on conflict (user_id, ref) where ref is not null do update
    set title = excluded.title, body = excluded.body, read_at = null, created_at = now(), email_status = 'pending';
  return null;
end $$;

-- 4. Adviser policies ------------------------------------------------------------
drop policy if exists "household_tasks adviser read assigned" on public.household_tasks;
create policy "household_tasks adviser read assigned" on public.household_tasks
  for select to authenticated using (assigned_to = auth.uid() and public.is_household_adviser(household_id));
drop policy if exists "household_tasks adviser complete assigned" on public.household_tasks;
create policy "household_tasks adviser complete assigned" on public.household_tasks
  for update to authenticated
  using (assigned_to = auth.uid() and public.is_household_adviser(household_id))
  with check (assigned_to = auth.uid() and public.is_household_adviser(household_id));

-- Own membership row always (so the app can say when access ended); the
-- owner's row while access lasts. Other members stay hidden.
drop policy if exists "household_members own row" on public.household_members;
create policy "household_members own row" on public.household_members
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "household_members adviser sees owner" on public.household_members;
create policy "household_members adviser sees owner" on public.household_members
  for select to authenticated using (role = 'owner' and public.is_household_adviser(household_id));

drop policy if exists "households adviser read" on public.households;
create policy "households adviser read" on public.households
  for select to authenticated using (public.is_household_adviser(id));

drop policy if exists "household_assets adviser read" on public.household_assets;
create policy "household_assets adviser read" on public.household_assets
  for select to authenticated using (public.adviser_can_view_homes(household_id));
drop policy if exists "home_maintenance_items adviser read" on public.home_maintenance_items;
create policy "home_maintenance_items adviser read" on public.home_maintenance_items
  for select to authenticated using (public.adviser_can_view_homes(household_id));

drop policy if exists "notifications adviser own read" on public.household_notifications;
create policy "notifications adviser own read" on public.household_notifications
  for select to authenticated using (user_id = auth.uid() and public.is_household_adviser(household_id));
drop policy if exists "notifications adviser own mark read" on public.household_notifications;
create policy "notifications adviser own mark read" on public.household_notifications
  for update to authenticated
  using (user_id = auth.uid() and public.is_household_adviser(household_id))
  with check (user_id = auth.uid() and public.is_household_adviser(household_id));

drop policy if exists "notification_prefs adviser own row" on public.notification_prefs;
create policy "notification_prefs adviser own row" on public.notification_prefs
  for all to authenticated
  using (user_id = auth.uid() and public.is_household_adviser(household_id))
  with check (user_id = auth.uid() and public.is_household_adviser(household_id));

drop policy if exists "context adviser row" on public.user_household_context;
create policy "context adviser row" on public.user_household_context
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.is_household_adviser(household_id));

commit;
