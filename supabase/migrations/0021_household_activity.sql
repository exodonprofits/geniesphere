-- 0021_household_activity.sql — Household activity log (ADR-031).
--
-- Who did what, and when: tasks, people, invitations, homes and vehicles,
-- upkeep, vendors and staff. Written only by the triggers below (security
-- definer); there is no insert, update or delete grant, so no page, person,
-- Genie proposal or owner can add, change or remove an entry.
--
-- Read by the owner and adults (is_household_adult). Assistants and advisers
-- do not see it.
--
-- Not logged: grocery and meal plans (too frequent to be useful), Benefits
-- (owner-private, ADR-027), notifications, and reads (only changes are
-- recorded). Changes that follow automatically from a logged one (a task
-- closed because upkeep was marked done, upkeep stopped with its home, the
-- owner's own row when a household is created) are not logged again: the
-- triggers skip rows changed by another trigger (pg_trigger_depth() > 1).
-- Scheduled jobs with no signed-in person show as "GenieSphere" (actor null).
--
-- Entries are kept for a year: a daily pg_cron job deletes older ones.
--
-- Summaries name people by display name (else email) and things by title.
-- They never contain phone numbers, emails of vendors, or notes.
--
-- Rollback:
--   select cron.unschedule('gs-activity-retention');
--   drop trigger household_tasks_activity on public.household_tasks; (and the
--   other *_activity triggers below); drop table public.household_activity;
--   drop function public.gs_log_activity(uuid, text, text, text, uuid, uuid),
--     public.gs_member_name(uuid, uuid) and the *_activity() functions.

begin;

create table if not exists public.household_activity (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  actor_id uuid,
  actor_name text,
  area text not null,
  action text not null,
  summary text not null,
  ref uuid,
  created_at timestamptz not null default now(),
  constraint household_activity_area_check check (area in ('tasks', 'people', 'invites', 'home', 'vendors')),
  constraint household_activity_action_check check (action ~ '^[a-z_]{1,20}$'),
  constraint household_activity_summary_check check (length(summary) between 1 and 300)
);
create index if not exists household_activity_household_idx on public.household_activity (household_id, id desc);

alter table public.household_activity enable row level security;
drop policy if exists "household_activity adult read" on public.household_activity;
create policy "household_activity adult read" on public.household_activity
  for select to authenticated using (public.is_household_adult(household_id));
revoke all on public.household_activity from anon, authenticated;
grant select on public.household_activity to authenticated;

-- A member's name as the household sees it.
create or replace function public.gs_member_name(h uuid, u uuid)
returns text language sql stable security definer set search_path = public, pg_temp
as $$ select coalesce(nullif(btrim(m.display_name), ''), m.email, 'Someone')
        from public.household_members m where m.household_id = h and m.user_id = u $$;

-- Writes one entry. actor defaults to the signed-in person (null for jobs).
create or replace function public.gs_log_activity(h uuid, p_area text, p_action text, p_summary text, p_ref uuid, p_actor uuid default null)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  who uuid := coalesce(p_actor, auth.uid());
begin
  insert into public.household_activity (household_id, actor_id, actor_name, area, action, summary, ref)
  values (h, who, case when who is null then null else left(public.gs_member_name(h, who), 80) end,
          p_area, p_action, left(p_summary, 300), p_ref);
end $$;

revoke all on function public.gs_member_name(uuid, uuid), public.gs_log_activity(uuid, text, text, text, uuid, uuid)
  from public, anon, authenticated;

-- Quoted title for summaries.
create or replace function public.gs_q(t text)
returns text language sql immutable set search_path = public, pg_temp
as $$ select '“' || left(coalesce(btrim(t), ''), 120) || '”' $$;
revoke all on function public.gs_q(text) from public, anon, authenticated;

-- Tasks ---------------------------------------------------------------------------
create or replace function public.household_tasks_activity()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  r record;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  if tg_op = 'INSERT' then
    perform public.gs_log_activity(r.household_id, 'tasks', 'added', 'added task ' || public.gs_q(r.title) ||
      case when r.assigned_to is null then '' else ' for ' || coalesce(public.gs_member_name(r.household_id, r.assigned_to), 'someone') end, r.id);
  elsif tg_op = 'DELETE' then
    perform public.gs_log_activity(r.household_id, 'tasks', 'removed', 'removed task ' || public.gs_q(r.title), r.id);
  elsif (old.completed_at is null) <> (new.completed_at is null) then
    perform public.gs_log_activity(r.household_id, 'tasks', case when new.completed_at is null then 'reopened' else 'completed' end,
      case when new.completed_at is null then 'reopened ' else 'completed ' end || public.gs_q(r.title), r.id);
  elsif old.assigned_to is distinct from new.assigned_to then
    perform public.gs_log_activity(r.household_id, 'tasks', 'assigned',
      case when new.assigned_to is null then 'unassigned ' || public.gs_q(r.title)
           else 'assigned ' || public.gs_q(r.title) || ' to ' || coalesce(public.gs_member_name(r.household_id, new.assigned_to), 'someone') end, r.id);
  elsif (old.title, old.notes, old.due_at) is distinct from (new.title, new.notes, new.due_at) then
    perform public.gs_log_activity(r.household_id, 'tasks', 'edited', 'edited task ' || public.gs_q(r.title), r.id);
  end if;
  return null;
end $$;
drop trigger if exists household_tasks_activity on public.household_tasks;
create trigger household_tasks_activity after insert or update or delete on public.household_tasks
  for each row execute function public.household_tasks_activity();

-- People ----------------------------------------------------------------------------
create or replace function public.household_members_activity()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  role_name text;
  who text;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'INSERT' then
    role_name := case new.role when 'assistant' then 'an assistant' when 'adviser' then 'an adviser' || coalesce(' (' || new.adviser_label || ')', '')
                               when 'owner' then 'the owner' else 'an adult' end;
    -- Joining by invitation runs as the service role: the person joining is the actor.
    perform public.gs_log_activity(new.household_id, 'people', 'joined', 'joined as ' || role_name, new.user_id,
                                   coalesce(auth.uid(), new.user_id));
  elsif tg_op = 'DELETE' then
    who := coalesce(nullif(btrim(old.display_name), ''), old.email, 'someone');
    if auth.uid() is not distinct from old.user_id then
      perform public.gs_log_activity(old.household_id, 'people', 'left', 'left the household', old.user_id);
    else
      perform public.gs_log_activity(old.household_id, 'people', 'removed', 'removed ' || who || ' from the household', old.user_id);
    end if;
  else
    who := coalesce(nullif(btrim(new.display_name), ''), new.email, 'someone');
    if old.role is distinct from new.role then
      perform public.gs_log_activity(new.household_id, 'people', 'role', 'made ' || who || ' ' ||
        case new.role when 'assistant' then 'an assistant' when 'owner' then 'the owner' else 'an adult' end, new.user_id);
    elsif (old.adviser_label, old.can_view_homes, old.access_until) is distinct from (new.adviser_label, new.can_view_homes, new.access_until) then
      perform public.gs_log_activity(new.household_id, 'people', 'access', 'changed ' || who || '’s access: ' ||
        concat_ws(', ',
          case when old.can_view_homes is distinct from new.can_view_homes
               then case when new.can_view_homes then 'can view homes and vehicles' else 'no longer views homes and vehicles' end end,
          case when old.access_until is distinct from new.access_until
               then case when new.access_until is null then 'no end date' else 'ends ' || to_char(new.access_until, 'Mon FMDD, YYYY') end end,
          case when old.adviser_label is distinct from new.adviser_label then 'now ' || coalesce(new.adviser_label, 'Adviser') end),
        new.user_id);
    end if;
  end if;
  return null;
end $$;
drop trigger if exists household_members_activity on public.household_members;
create trigger household_members_activity after insert or update or delete on public.household_members
  for each row execute function public.household_members_activity();

-- Invitations (created and revoked by the invite function as the service role).
create or replace function public.household_invites_activity()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  who text := coalesce(nullif(btrim(new.display_name), ''), new.email);
  resent boolean := false;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'INSERT' then
    -- "Resend" revokes the old link and creates a new one: keep one entry.
    with gone as (
      delete from public.household_activity a
       where a.household_id = new.household_id and a.area = 'invites' and a.action = 'revoked'
         and a.created_at > now() - interval '2 minutes'
         and a.ref in (select i.id from public.household_invites i
                        where i.household_id = new.household_id and i.email = new.email and i.id <> new.id)
      returning 1)
    select exists (select 1 from gone) into resent;
    perform public.gs_log_activity(new.household_id, 'invites', 'invited',
      case when resent then 'sent ' || who || ' a new invitation' else 'invited ' || who || ' as ' ||
        case new.role when 'assistant' then 'an assistant' when 'adviser' then 'an adviser' || coalesce(' (' || new.adviser_label || ')', '') else 'an adult' end end,
      new.id, coalesce(auth.uid(), new.created_by));
  elsif old.revoked_at is null and new.revoked_at is not null then
    perform public.gs_log_activity(new.household_id, 'invites', 'revoked', 'revoked the invitation for ' || who, new.id,
      coalesce(auth.uid(), (select h.owner_id from public.households h where h.id = new.household_id)));
  end if;
  return null;
end $$;
drop trigger if exists household_invites_activity on public.household_invites;
create trigger household_invites_activity after insert or update of revoked_at on public.household_invites
  for each row execute function public.household_invites_activity();

-- Homes and vehicles ------------------------------------------------------------------
create or replace function public.household_assets_activity()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  what text := case new.kind when 'vehicle' then 'vehicle ' else 'home ' end || public.gs_q(new.name);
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
drop trigger if exists household_assets_activity on public.household_assets;
create trigger household_assets_activity after insert or update on public.household_assets
  for each row execute function public.household_assets_activity();

-- Upkeep. Setting up a home adds many items at once: one entry per statement.
create or replace function public.home_items_added_activity()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  g record;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  for g in
    select n.household_id, n.asset_id, count(*) as n, min(n.title) as first_title, (array_agg(n.id))[1] as any_id
      from new_items n group by n.household_id, n.asset_id
  loop
    perform public.gs_log_activity(g.household_id, 'home', 'upkeep_added',
      case when g.n = 1 then 'added upkeep ' || public.gs_q(g.first_title) else 'added ' || g.n || ' upkeep items' end ||
      coalesce(' · ' || (select a.name from public.household_assets a where a.id = g.asset_id), ''),
      coalesce(g.asset_id, g.any_id));
  end loop;
  return null;
end $$;
drop trigger if exists home_items_added_activity on public.home_maintenance_items;
create trigger home_items_added_activity after insert on public.home_maintenance_items
  referencing new table as new_items for each statement execute function public.home_items_added_activity();

create or replace function public.home_items_activity()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  what text := public.gs_q(new.title) || coalesce(' · ' || (select a.name from public.household_assets a where a.id = new.asset_id), '');
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if old.active and not new.active then
    perform public.gs_log_activity(new.household_id, 'home', 'upkeep_removed', 'stopped tracking ' || what, new.id);
  elsif old.last_done is distinct from new.last_done and new.last_done is not null then
    perform public.gs_log_activity(new.household_id, 'home', 'upkeep_done',
      case when new.is_renewal then 'renewed ' else 'marked done ' end || what, new.id);
  elsif old.vendor_id is distinct from new.vendor_id then
    perform public.gs_log_activity(new.household_id, 'home', 'upkeep_vendor',
      case when new.vendor_id is null then 'cleared who does ' || what
           else 'set ' || (select v.name from public.household_vendors v where v.id = new.vendor_id) || ' to do ' || what end, new.id);
  elsif (old.every_days, old.next_due, old.title) is distinct from (new.every_days, new.next_due, new.title) then
    perform public.gs_log_activity(new.household_id, 'home', 'upkeep_edited', 'changed the schedule of ' || what, new.id);
  end if;
  return null;
end $$;
drop trigger if exists home_items_activity on public.home_maintenance_items;
create trigger home_items_activity after update on public.home_maintenance_items
  for each row execute function public.home_items_activity();

-- Vendors and staff (0020) ------------------------------------------------------------
create or replace function public.household_vendors_activity()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  what text := case new.kind when 'staff' then 'staff ' else 'vendor ' end || public.gs_q(new.name) ||
               coalesce(' (' || new.trade || ')', '');
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'INSERT' then
    perform public.gs_log_activity(new.household_id, 'vendors', 'added', 'added ' || what, new.id);
  elsif old.active and not new.active then
    perform public.gs_log_activity(new.household_id, 'vendors', 'removed', 'removed ' || what, new.id);
  elsif not old.active and new.active then
    perform public.gs_log_activity(new.household_id, 'vendors', 'added', 'brought back ' || what, new.id);
  elsif (old.kind, old.name, old.trade, old.company, old.phone, old.email, old.notes)
        is distinct from (new.kind, new.name, new.trade, new.company, new.phone, new.email, new.notes) then
    perform public.gs_log_activity(new.household_id, 'vendors', 'edited', 'edited ' || what, new.id);
  end if;
  return null;
end $$;
drop trigger if exists household_vendors_activity on public.household_vendors;
create trigger household_vendors_activity after insert or update on public.household_vendors
  for each row execute function public.household_vendors_activity();

revoke all on function public.household_tasks_activity(), public.household_members_activity(),
  public.household_invites_activity(), public.household_assets_activity(), public.home_items_added_activity(),
  public.home_items_activity(), public.household_vendors_activity() from public, anon, authenticated;

-- Keep a year (pg_cron, where installed: production; not the local test database).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'gs-activity-retention';
    perform cron.schedule('gs-activity-retention', '17 9 * * *',
      'delete from public.household_activity where created_at < now() - interval ''365 days''');
  end if;
end $$;

commit;
