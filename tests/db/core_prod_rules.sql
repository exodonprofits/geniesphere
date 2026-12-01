-- Core household rules as they are in production (GenieSphere project), read
-- from the live catalog on 2026-11-30 after migration 0016: helper
-- functions, triggers, RLS policies and grants. Load after
-- core_prod_tables.sql. Migrations under test (0013+) run on top.

create or replace function public.is_household_member(h uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $$ select exists (select 1 from public.household_members where household_id = h and user_id = auth.uid()) $$;

create or replace function public.is_household_adult(h uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $$ select exists (select 1 from public.household_members
                     where household_id = h and user_id = auth.uid() and role in ('owner', 'adult')) $$;

create or replace function public.is_household_owner(h uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $$ select exists (select 1 from public.household_members
                     where household_id = h and user_id = auth.uid() and role = 'owner') $$;

create or replace function public.is_geniesphere_member()
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $$ select exists (select 1 from public.household_members where user_id = auth.uid()) $$;

revoke all on function public.is_household_member(uuid), public.is_household_adult(uuid),
  public.is_household_owner(uuid), public.is_geniesphere_member() from public, anon;
grant execute on function public.is_household_member(uuid), public.is_household_adult(uuid),
  public.is_household_owner(uuid), public.is_geniesphere_member() to authenticated, service_role;

create or replace function public.households_add_owner_member()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp'
as $$
begin
  insert into public.household_members (household_id, user_id, role, email)
  values (new.id, new.owner_id, 'owner', (select lower(email) from auth.users where id = new.owner_id))
  on conflict (household_id, user_id) do nothing;
  return new;
end $$;

create or replace function public.household_members_role_guard()
returns trigger language plpgsql set search_path to 'public', 'pg_temp'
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
  end if;
  if new.role not in ('adult', 'assistant') then
    raise exception 'A member can be an adult or an assistant.' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.home_items_assistant_guard()
returns trigger language plpgsql set search_path to 'public', 'pg_temp'
as $$
begin
  if current_user <> 'authenticated' or public.is_household_adult(old.household_id) then
    return new;
  end if;
  if (new.household_id, new.asset_id, new.template_key, new.title, new.every_days, new.is_renewal, new.lead_days, new.active)
     is distinct from
     (old.household_id, old.asset_id, old.template_key, old.title, old.every_days, old.is_renewal, old.lead_days, old.active) then
    raise exception 'Assistants can mark upkeep done, but not change the schedule.' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.home_sync_tasks(p_household uuid default null)
returns integer language plpgsql security definer set search_path to 'public', 'pg_temp'
as $$
declare
  today date := (now() at time zone 'America/Chicago')::date;
  created integer := 0;
begin
  delete from public.household_tasks t
   using public.home_maintenance_items i
   where t.source_ref = 'home:' || i.id and t.completed_at is null
     and not i.active and (p_household is null or i.household_id = p_household);
  update public.household_tasks t
     set status = 'done', completed_at = now(), updated_at = now()
    from public.home_maintenance_items i
   where t.source_ref = 'home:' || i.id and t.completed_at is null
     and i.active and i.next_due > today + i.lead_days and (p_household is null or i.household_id = p_household);
  insert into public.household_tasks (household_id, title, due_at, status, source_module, source_ref, created_by)
  select i.household_id, i.title || coalesce(' · ' || a.name, ''), (i.next_due + time '12:00') at time zone 'UTC',
         'todo', 'home', 'home:' || i.id, i.created_by
    from public.home_maintenance_items i
    left join public.household_assets a on a.id = i.asset_id
   where i.active and i.next_due <= today + i.lead_days and (p_household is null or i.household_id = p_household)
     and not exists (select 1 from public.household_tasks t where t.source_ref = 'home:' || i.id and t.completed_at is null)
  on conflict do nothing;
  get diagnostics created = row_count;
  return created;
end $$;

create or replace function public.home_items_after_change()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp'
as $$
begin
  perform public.home_sync_tasks(new.household_id);
  return null;
end $$;

create or replace function public.home_task_completed()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp'
as $$
declare
  done_day date := (coalesce(new.completed_at, now()) at time zone 'America/Chicago')::date;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if new.completed_at is not null then
    update public.home_maintenance_items i
       set last_done = done_day,
           next_due = case when i.is_renewal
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

create or replace function public.home_asset_removed()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp'
as $$
begin
  update public.home_maintenance_items set active = false, updated_at = now()
   where asset_id = new.id and household_id = new.household_id and active;
  return null;
end $$;

create or replace function public.notify_task_assigned()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp'
as $$
declare
  who text;
begin
  if new.assigned_to is null or new.completed_at is not null then return null; end if;
  if new.assigned_to = auth.uid() then return null; end if;
  if tg_op = 'UPDATE' and old.assigned_to is not distinct from new.assigned_to then return null; end if;
  if not exists (select 1 from public.household_members m where m.household_id = new.household_id and m.user_id = new.assigned_to) then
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

CREATE UNIQUE INDEX household_tasks_open_source_ref_idx ON public.household_tasks USING btree (household_id, source_ref) WHERE ((completed_at IS NULL) AND (source_ref IS NOT NULL));
CREATE UNIQUE INDEX household_notifications_user_ref_idx ON public.household_notifications USING btree (user_id, ref) WHERE (ref IS NOT NULL);

CREATE TRIGGER home_items_assistant_guard BEFORE UPDATE ON public.home_maintenance_items FOR EACH ROW EXECUTE FUNCTION home_items_assistant_guard();
CREATE TRIGGER home_items_sync AFTER INSERT OR UPDATE ON public.home_maintenance_items FOR EACH ROW EXECUTE FUNCTION home_items_after_change();
CREATE TRIGGER home_task_done AFTER UPDATE OF completed_at ON public.household_tasks FOR EACH ROW WHEN ((((old.completed_at IS NULL) <> (new.completed_at IS NULL)) AND (new.source_ref ~~ 'home:%'::text))) EXECUTE FUNCTION home_task_completed();
CREATE TRIGGER household_assets_removed AFTER UPDATE OF active ON public.household_assets FOR EACH ROW WHEN ((old.active AND (NOT new.active))) EXECUTE FUNCTION home_asset_removed();
CREATE TRIGGER household_members_role_guard BEFORE INSERT OR UPDATE ON public.household_members FOR EACH ROW EXECUTE FUNCTION household_members_role_guard();
CREATE TRIGGER household_tasks_notify_assigned AFTER INSERT OR UPDATE OF assigned_to ON public.household_tasks FOR EACH ROW EXECUTE FUNCTION notify_task_assigned();
CREATE TRIGGER households_add_owner_member AFTER INSERT ON public.households FOR EACH ROW EXECUTE FUNCTION households_add_owner_member();

alter table public.gs_ai_usage enable row level security;
alter table public.home_maintenance_items enable row level security;
alter table public.household_assets enable row level security;
alter table public.household_invites enable row level security;
alter table public.household_meal_plans enable row level security;
alter table public.household_members enable row level security;
alter table public.household_notifications enable row level security;
alter table public.household_nutrition_prefs enable row level security;
alter table public.household_tasks enable row level security;
alter table public.households enable row level security;
alter table public.notification_prefs enable row level security;
alter table public.shopping_items enable row level security;
alter table public.shopping_lists enable row level security;
alter table public.user_household_context enable row level security;

create policy "gs_ai_usage member read" on public.gs_ai_usage as PERMISSIVE for SELECT to authenticated using (is_household_member(household_id));
create policy "home_maintenance_items adult delete" on public.home_maintenance_items as PERMISSIVE for DELETE to authenticated using (is_household_adult(household_id));
create policy "home_maintenance_items adult insert" on public.home_maintenance_items as PERMISSIVE for INSERT to authenticated with check (is_household_adult(household_id));
create policy "home_maintenance_items member read" on public.home_maintenance_items as PERMISSIVE for SELECT to authenticated using (is_household_member(household_id));
create policy "home_maintenance_items member update" on public.home_maintenance_items as PERMISSIVE for UPDATE to authenticated using (is_household_member(household_id)) with check (is_household_member(household_id));
create policy "household_assets adult delete" on public.household_assets as PERMISSIVE for DELETE to authenticated using (is_household_adult(household_id));
create policy "household_assets adult insert" on public.household_assets as PERMISSIVE for INSERT to authenticated with check (is_household_adult(household_id));
create policy "household_assets adult update" on public.household_assets as PERMISSIVE for UPDATE to authenticated using (is_household_adult(household_id)) with check (is_household_adult(household_id));
create policy "household_assets member read" on public.household_assets as PERMISSIVE for SELECT to authenticated using (is_household_member(household_id));
create policy "household_invites owner read" on public.household_invites as PERMISSIVE for SELECT to authenticated using (is_household_owner(household_id));
create policy "household_meal_plans adult write" on public.household_meal_plans as PERMISSIVE for ALL to authenticated using (is_household_adult(household_id)) with check (is_household_adult(household_id));
create policy "household_meal_plans member read" on public.household_meal_plans as PERMISSIVE for SELECT to authenticated using (is_household_member(household_id));
create policy "members can read household_members" on public.household_members as PERMISSIVE for SELECT to authenticated using (is_household_member(household_id));
create policy "owners can add members" on public.household_members as PERMISSIVE for INSERT to authenticated with check (is_household_owner(household_id));
create policy "owners can delete members" on public.household_members as PERMISSIVE for DELETE to authenticated using (is_household_owner(household_id));
create policy "owners can update members" on public.household_members as PERMISSIVE for UPDATE to authenticated using (is_household_owner(household_id)) with check (is_household_owner(household_id));
create policy "notifications mark read" on public.household_notifications as PERMISSIVE for UPDATE to authenticated using ((is_household_member(household_id) AND ((user_id IS NULL) OR (user_id = auth.uid())))) with check ((is_household_member(household_id) AND ((user_id IS NULL) OR (user_id = auth.uid()))));
create policy "notifications read" on public.household_notifications as PERMISSIVE for SELECT to authenticated using ((is_household_member(household_id) AND ((user_id IS NULL) OR (user_id = auth.uid()))));
create policy "household_nutrition_prefs adult write" on public.household_nutrition_prefs as PERMISSIVE for ALL to authenticated using (is_household_adult(household_id)) with check (is_household_adult(household_id));
create policy "household_nutrition_prefs member read" on public.household_nutrition_prefs as PERMISSIVE for SELECT to authenticated using (is_household_member(household_id));
create policy "household_tasks adult or creator delete" on public.household_tasks as PERMISSIVE for DELETE to authenticated using ((is_household_adult(household_id) OR ((created_by = auth.uid()) AND is_household_member(household_id))));
create policy "household_tasks member insert" on public.household_tasks as PERMISSIVE for INSERT to authenticated with check (is_household_member(household_id));
create policy "household_tasks member read" on public.household_tasks as PERMISSIVE for SELECT to authenticated using (is_household_member(household_id));
create policy "household_tasks member update" on public.household_tasks as PERMISSIVE for UPDATE to authenticated using (is_household_member(household_id)) with check (is_household_member(household_id));
create policy "households delete by owner" on public.households as PERMISSIVE for DELETE to authenticated using (is_household_owner(id));
create policy "households insert by member" on public.households as PERMISSIVE for INSERT to authenticated with check (((owner_id = auth.uid()) AND is_geniesphere_member()));
create policy "households read by member" on public.households as PERMISSIVE for SELECT to authenticated using (((owner_id = auth.uid()) OR is_household_member(id)));
create policy "households update by owner" on public.households as PERMISSIVE for UPDATE to authenticated using (is_household_owner(id)) with check (is_household_owner(id));
create policy "notification_prefs own row" on public.notification_prefs as PERMISSIVE for ALL to authenticated using (((user_id = auth.uid()) AND is_household_member(household_id))) with check (((user_id = auth.uid()) AND is_household_member(household_id)));
create policy "shopping_items member access" on public.shopping_items as PERMISSIVE for ALL to authenticated using (is_household_member(household_id)) with check (is_household_member(household_id));
create policy "shopping_lists member access" on public.shopping_lists as PERMISSIVE for ALL to authenticated using (is_household_member(household_id)) with check (is_household_member(household_id));
create policy "context own row" on public.user_household_context as PERMISSIVE for ALL to authenticated using ((user_id = auth.uid())) with check (((user_id = auth.uid()) AND is_household_member(household_id)));

grant select, insert, update, delete on public.gs_ai_usage, public.home_maintenance_items, public.household_meal_plans,
  public.household_members, public.household_nutrition_prefs, public.household_tasks, public.households,
  public.shopping_items, public.shopping_lists, public.user_household_context to authenticated;
grant select, insert, update on public.household_assets to authenticated;
grant select on public.household_notifications, public.notification_prefs to authenticated;
grant select (id, household_id, email, display_name, role, created_by, created_at, expires_at, accepted_at, accepted_by, revoked_at)
  on public.household_invites to authenticated;
grant update (read_at) on public.household_notifications to authenticated;
grant insert (household_id, user_id, weekly_digest, assigned_email, updated_at),
      update (household_id, user_id, weekly_digest, assigned_email, updated_at) on public.notification_prefs to authenticated;
