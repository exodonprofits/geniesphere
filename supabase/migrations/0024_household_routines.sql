-- 0024_household_routines.sql — Recurring household tasks ("routines", ADR-035).
--
-- A routine is a schedule ("Trash out every Tuesday", "Pay the pool service
-- on the 1st") that puts one ordinary household task on the list on its due
-- day. Owner decisions 2026-12-01:
--   * appears on the due day (not ahead), so the list stays short and the
--     morning briefing shows it that morning;
--   * one open at a time: an undone routine task stays overdue; finishing it
--     schedules the next occurrence after the day it was done (no pile-up);
--   * owners and adults create, change and stop routines; everyone in the
--     household sees them and completes the tasks (RLS);
--   * schedules: every day; weekly on chosen weekdays; every 2 weeks on chosen
--     weekdays; monthly on a date 1-28 or the last day.
--
-- Tasks carry source_module 'routine', source_ref 'routine:<id>', like Home
-- upkeep (0009). routine_sync() creates due tasks: on every routine change
-- and daily by pg_cron at 10:01 UTC (before 6 AM Chicago, so the morning
-- briefing includes them). Completing a routine task advances the routine;
-- undoing puts it back. A new routine task notifies nobody (the assignee
-- expects it; the briefing shows it), but reassigning it does, as any task.
--
-- Rollback:
--   select cron.unschedule('routine-sync');
--   drop trigger household_routine_task_done on public.household_tasks;
--   drop table public.household_routines;
--   drop function public.gs_routine_next(text, smallint[], smallint, date, date),
--     public.routine_sync(uuid), public.household_routines_before(),
--     public.household_routines_after(), public.household_routine_task_done(),
--     public.household_routines_activity();
--   restore notify_task_assigned from 0019.

begin;

create table if not exists public.household_routines (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  title text not null,
  assigned_to uuid,
  kind text not null,
  weekdays smallint[],
  month_day smallint,
  anchor_on date not null default ((now() at time zone 'America/Chicago')::date),
  next_due date,
  active boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint household_routines_title_check check (length(btrim(title)) between 1 and 120),
  constraint household_routines_kind_check check (kind in ('daily', 'weekly', 'biweekly', 'monthly')),
  constraint household_routines_weekdays_check check (
    (kind in ('weekly', 'biweekly') and weekdays is not null and cardinality(weekdays) between 1 and 7
       and weekdays <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[])
    or (kind not in ('weekly', 'biweekly') and weekdays is null)),
  constraint household_routines_month_day_check check (
    (kind = 'monthly' and month_day between 0 and 28) or (kind <> 'monthly' and month_day is null)),
  constraint household_routines_assignee_fkey foreign key (household_id, assigned_to)
    references public.household_members (household_id, user_id) on delete set null (assigned_to)
);
create index if not exists household_routines_due_idx on public.household_routines (next_due) where active;

-- The first occurrence strictly after `after`. weekdays: 0 = Sunday … 6 =
-- Saturday. biweekly counts weeks from the Monday of anchor_on. month_day 0 =
-- the last day of the month.
create or replace function public.gs_routine_next(p_kind text, p_weekdays smallint[], p_month_day smallint, p_after date, p_anchor date)
returns date language plpgsql immutable set search_path = public, pg_temp
as $$
declare
  d date;
  anchor_monday date := p_anchor - ((extract(isodow from p_anchor)::int - 1));
  m date;
  candidate date;
begin
  if p_kind = 'daily' then
    return p_after + 1;
  elsif p_kind in ('weekly', 'biweekly') then
    for i in 1..21 loop
      d := p_after + i;
      if extract(dow from d)::smallint = any (p_weekdays)
         and (p_kind = 'weekly' or (((d - anchor_monday) / 7) % 2) = 0) then
        return d;
      end if;
    end loop;
    return null;
  elsif p_kind = 'monthly' then
    m := date_trunc('month', p_after + 1)::date;
    for i in 0..1 loop
      candidate := case when p_month_day = 0
                        then (m + interval '1 month' - interval '1 day')::date
                        else m + (p_month_day - 1) end;
      if candidate > p_after then return candidate; end if;
      m := (m + interval '1 month')::date;
    end loop;
  end if;
  return null;
end $$;

-- New routine, or a changed schedule: due on the next occurrence from today.
create or replace function public.household_routines_before()
returns trigger language plpgsql set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Chicago')::date;
begin
  if tg_op = 'UPDATE' and new.household_id <> old.household_id then
    raise exception 'A routine can''t be moved to another household.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' or (new.kind, new.weekdays, new.month_day) is distinct from (old.kind, old.weekdays, old.month_day) then
    if tg_op = 'UPDATE' then new.anchor_on := today; end if;
    new.next_due := public.gs_routine_next(new.kind, new.weekdays, new.month_day, today - 1, new.anchor_on);
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists household_routines_before on public.household_routines;
create trigger household_routines_before before insert or update on public.household_routines
  for each row execute function public.household_routines_before();

-- Puts each due routine's task on the list, once (one open task per routine).
create or replace function public.routine_sync(p_household uuid default null)
returns integer language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Chicago')::date;
  created integer := 0;
begin
  delete from public.household_tasks t
   using public.household_routines r
   where t.source_ref = 'routine:' || r.id and t.completed_at is null
     and not r.active and (p_household is null or r.household_id = p_household);
  insert into public.household_tasks (household_id, title, due_at, status, source_module, source_ref, assigned_to, created_by)
  select r.household_id, r.title, (r.next_due + time '12:00') at time zone 'UTC', 'todo', 'routine', 'routine:' || r.id,
         r.assigned_to, r.created_by
    from public.household_routines r
   where r.active and r.next_due is not null and r.next_due <= today
     and (p_household is null or r.household_id = p_household)
     and not exists (select 1 from public.household_tasks t where t.source_ref = 'routine:' || r.id and t.completed_at is null)
  on conflict do nothing;
  get diagnostics created = row_count;
  return created;
end $$;

-- After a routine changes: its open task follows the title and assignee; a
-- new schedule replaces the open task; then due tasks are created.
create or replace function public.household_routines_after()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    if (new.kind, new.weekdays, new.month_day) is distinct from (old.kind, old.weekdays, old.month_day) then
      delete from public.household_tasks where source_ref = 'routine:' || new.id and completed_at is null;
    else
      update public.household_tasks set title = new.title, assigned_to = new.assigned_to, updated_at = now()
       where source_ref = 'routine:' || new.id and completed_at is null
         and (title, assigned_to) is distinct from (new.title, new.assigned_to);
    end if;
  end if;
  perform public.routine_sync(new.household_id);
  return null;
end $$;
drop trigger if exists household_routines_after on public.household_routines;
create trigger household_routines_after after insert or update on public.household_routines
  for each row execute function public.household_routines_after();

-- Finishing a routine task schedules the next one after the day it was done;
-- undoing it puts the routine back on that task's due day.
create or replace function public.household_routine_task_done()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  done_day date := (coalesce(new.completed_at, now()) at time zone 'America/Chicago')::date;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if new.completed_at is not null then
    update public.household_routines r
       set next_due = public.gs_routine_next(r.kind, r.weekdays, r.month_day, greatest(done_day, (new.due_at at time zone 'UTC')::date), r.anchor_on)
     where 'routine:' || r.id = new.source_ref and r.household_id = new.household_id;
  else
    update public.household_routines r
       set next_due = coalesce((new.due_at at time zone 'UTC')::date, (now() at time zone 'America/Chicago')::date)
     where 'routine:' || r.id = new.source_ref and r.household_id = new.household_id and r.active;
  end if;
  return null;
end $$;
drop trigger if exists household_routine_task_done on public.household_tasks;
create trigger household_routine_task_done after update of completed_at on public.household_tasks
  for each row when (((old.completed_at is null) <> (new.completed_at is null)) and new.source_ref like 'routine:%')
  execute function public.household_routine_task_done();

-- A routine's task appearing notifies nobody; everything else as in 0019.
create or replace function public.notify_task_assigned()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  who text;
begin
  if new.assigned_to is null or new.completed_at is not null then return null; end if;
  if new.assigned_to = auth.uid() then return null; end if;
  if tg_op = 'INSERT' and new.source_module = 'routine' then return null; end if;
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

-- Activity log (0021): routines added, changed and stopped.
create or replace function public.household_routines_activity()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'INSERT' then
    perform public.gs_log_activity(new.household_id, 'tasks', 'routine_added', 'added routine ' || public.gs_q(new.title), new.id);
  elsif old.active and not new.active then
    perform public.gs_log_activity(new.household_id, 'tasks', 'routine_removed', 'stopped routine ' || public.gs_q(new.title), new.id);
  elsif (old.title, old.assigned_to, old.kind, old.weekdays, old.month_day) is distinct from (new.title, new.assigned_to, new.kind, new.weekdays, new.month_day) then
    perform public.gs_log_activity(new.household_id, 'tasks', 'routine_edited', 'changed routine ' || public.gs_q(new.title), new.id);
  end if;
  return null;
end $$;
drop trigger if exists household_routines_activity on public.household_routines;
create trigger household_routines_activity after insert or update on public.household_routines
  for each row execute function public.household_routines_activity();

alter table public.household_routines enable row level security;
drop policy if exists "household_routines member read" on public.household_routines;
create policy "household_routines member read" on public.household_routines
  for select to authenticated using (public.is_household_member(household_id));
drop policy if exists "household_routines adult insert" on public.household_routines;
create policy "household_routines adult insert" on public.household_routines
  for insert to authenticated with check (public.is_household_adult(household_id) and active);
drop policy if exists "household_routines adult update" on public.household_routines;
create policy "household_routines adult update" on public.household_routines
  for update to authenticated
  using (public.is_household_adult(household_id)) with check (public.is_household_adult(household_id));
revoke all on public.household_routines from anon, authenticated;
grant select, insert, update on public.household_routines to authenticated;

-- gs_routine_next stays callable: the schedule trigger runs as the signed-in
-- person, and it is a pure date calculation.
revoke all on function public.routine_sync(uuid), public.household_routines_after(),
  public.household_routine_task_done(), public.household_routines_activity()
  from public, anon, authenticated;

-- Daily, before the morning briefing (pg_cron where installed: production).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'routine-sync';
    perform cron.schedule('routine-sync', '1 10 * * *', 'select public.routine_sync(null)');
  end if;
end $$;

commit;
