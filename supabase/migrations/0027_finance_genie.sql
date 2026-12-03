-- 0027_finance_genie.sql — Finance Genie: private card-credit suggestions (ADR-041).
--
-- The third Genie. Benefits (ADR-027) is owner-private, so its suggestions are
-- private too: household_suggestions.for_user_id names the one person who
-- sees and decides it; suggestions without one stay household-wide for owners
-- and adults, as before (0025). Owner decisions 2026-12-03:
--   * finds credits about to expire only (Benefits lead times: monthly 5 days,
--     quarterly and half-yearly 15, yearly 30); renewals stay reminders;
--   * buttons: "I used it" (opens the card in Benefits to log the use),
--     "Remind me in 2 days" (snooze), "Dismiss" (not using it this time);
--   * the inbox replaces the in-app bell notification for an expiring credit;
--     the card owner's own morning briefing still lists it.
-- gs-notify (service role) creates and resolves them each morning, from the
-- same rules file the Benefits page uses; nothing here reads Benefits tables.
--
-- Rollback:
--   alter table public.household_suggestions drop column for_user_id, drop column snoozed_until;
--   restore the 0025 checks, read policy and gs_suggestion_decide;
--   restore gs_agents_run from 0025; drop function public.gs_finance_suggestions_expire(uuid), public.gs_suggestion_visible(uuid, uuid).

begin;

alter table public.household_suggestions
  add column if not exists for_user_id uuid references auth.users (id) on delete cascade,
  add column if not exists snoozed_until timestamptz;
alter table public.household_suggestions drop constraint if exists household_suggestions_agent_check;
alter table public.household_suggestions add constraint household_suggestions_agent_check
  check (agent in ('upkeep', 'chores', 'finance'));
alter table public.household_suggestions drop constraint if exists household_suggestions_kind_check;
alter table public.household_suggestions add constraint household_suggestions_kind_check
  check (kind in ('upkeep.book_vendor', 'chores.assign', 'chores.rebalance', 'chores.routine', 'finance.credit_expiring'));
-- Finance suggestions are always someone's own.
alter table public.household_suggestions drop constraint if exists household_suggestions_private_check;
alter table public.household_suggestions add constraint household_suggestions_private_check
  check ((agent = 'finance') = (for_user_id is not null));

-- Who sees a suggestion: its person, or (household-wide ones) owners and adults.
create or replace function public.gs_suggestion_visible(h uuid, u uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select case when u is not null then u = auth.uid() else public.is_household_adult(h) end $$;
revoke all on function public.gs_suggestion_visible(uuid, uuid) from public, anon;
grant execute on function public.gs_suggestion_visible(uuid, uuid) to authenticated;

drop policy if exists "household_suggestions adult read" on public.household_suggestions;
drop policy if exists "household_suggestions read" on public.household_suggestions;
create policy "household_suggestions read" on public.household_suggestions
  for select to authenticated using (public.gs_suggestion_visible(household_id, for_user_id));

-- Approve, dismiss or snooze ('snoozed': hidden for 2 days, then back).
create or replace function public.gs_suggestion_decide(p_id uuid, p_decision text)
returns boolean language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  s record;
begin
  if p_decision not in ('approved', 'dismissed', 'snoozed') then
    raise exception 'Unknown decision.' using errcode = '22023';
  end if;
  select household_id, for_user_id into s from public.household_suggestions where id = p_id;
  if not found or not public.gs_suggestion_visible(s.household_id, s.for_user_id) then
    raise exception 'Only an adult in the household can decide suggestions.' using errcode = '42501';
  end if;
  if p_decision = 'snoozed' then
    update public.household_suggestions set snoozed_until = now() + interval '2 days'
     where id = p_id and status = 'pending';
  else
    update public.household_suggestions
       set status = p_decision, decided_by = auth.uid(), decided_at = now()
     where id = p_id and status = 'pending';
  end if;
  return found;
end $$;

-- The household Genies' 8-suggestion cap counts household-wide ones only, and
-- an unused credit's suggestion expires once its last day has passed.
create or replace function public.gs_finance_suggestions_expire(p_household uuid default null)
returns void language sql security definer set search_path = public, pg_temp
as $$
  update public.household_suggestions set status = 'expired', decided_at = now()
   where status = 'pending' and kind = 'finance.credit_expiring'
     and (p_household is null or household_id = p_household)
     and (payload->>'lastDay')::date < (now() at time zone 'America/Chicago')::date
$$;
revoke all on function public.gs_finance_suggestions_expire(uuid) from public, anon, authenticated;

-- gs_agents_run as in 0025, except: the cap counts household-wide suggestions
-- only, and each run also expires finance suggestions past their last day.
create or replace function public.gs_agents_run(p_household uuid default null)
returns integer language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Chicago')::date;
  added integer := 0;
  n integer;
  h record;
  r record;
  who uuid;
  room integer;
  heavy record;
  light record;
  days date[];
  gaps integer[];
  gap integer;
  wd smallint;
  k text;
  md smallint;
  label text;
  dnames text[] := array['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
begin
  -- 1. Close pending suggestions that no longer apply.
  perform public.gs_finance_suggestions_expire(p_household);
  update public.household_suggestions s set status = 'resolved', decided_at = now()
   where s.status = 'pending' and (p_household is null or s.household_id = p_household)
     and s.kind in ('chores.assign', 'chores.rebalance')
     and not exists (select 1 from public.household_tasks t
                      where t.id = (s.payload->>'taskId')::uuid and t.completed_at is null
                        and t.assigned_to is not distinct from nullif(s.payload->>'fromUserId', '')::uuid);
  update public.household_suggestions s set status = 'resolved', decided_at = now()
   where s.status = 'pending' and (p_household is null or s.household_id = p_household)
     and s.kind = 'chores.routine'
     and exists (select 1 from public.household_routines ro
                  where ro.household_id = s.household_id and ro.active
                    and lower(btrim(ro.title)) = lower(btrim(s.payload->>'title')));
  update public.household_suggestions s set status = 'expired', decided_at = now()
   where s.status = 'pending' and (p_household is null or s.household_id = p_household)
     and (s.created_at < now() - interval '14 days'
          or (s.kind = 'upkeep.book_vendor' and not exists (
                select 1 from public.home_maintenance_items i
                  join public.household_vendors v on v.id = i.vendor_id and v.active
                 where i.id = (s.payload->>'itemId')::uuid and i.active
                   and i.next_due = (s.payload->>'due')::date and v.id = (s.payload->>'vendorId')::uuid)));

  for h in select hh.id from public.households hh
            where (p_household is null or hh.id = p_household)
              and exists (select 1 from public.household_members m where m.household_id = hh.id and m.role in ('owner', 'adult'))
  loop
    room := 8 - (select count(*) from public.household_suggestions s where s.household_id = h.id and s.status = 'pending' and s.for_user_id is null);
    continue when room <= 0;

    -- 2. Upkeep agent: book the vendor for upkeep coming due.
    for r in
      select i.id, i.title, i.next_due, i.asset_id, v.id as vendor_id, v.name as vendor_name, a.name as asset_name
        from public.home_maintenance_items i
        join public.household_vendors v on v.id = i.vendor_id and v.active and (v.phone is not null or v.email is not null)
        left join public.household_assets a on a.id = i.asset_id
       where i.household_id = h.id and i.active and not i.is_renewal
         and i.next_due between today - 30 and today + 14
       order by i.next_due
    loop
      exit when room <= 0;
      insert into public.household_suggestions (household_id, agent, kind, dedupe_key, title, detail, payload)
      values (h.id, 'upkeep', 'upkeep.book_vendor', 'book:' || r.id || ':' || r.next_due,
              left('Book ' || r.vendor_name || ': ' || r.title, 200),
              (case when r.next_due < today then (today - r.next_due) || ' days overdue'
                    when r.next_due = today then 'Due today'
                    else 'Due ' || to_char(r.next_due, 'Dy, Mon FMDD') end)
                || coalesce(' · ' || r.asset_name, ''),
              jsonb_build_object('itemId', r.id, 'vendorId', r.vendor_id, 'due', r.next_due))
      on conflict (household_id, dedupe_key) do nothing;
      get diagnostics n = row_count;
      added := added + n; room := room - n;
    end loop;

    -- Who can take chores: everyone but advisers.
    create temp table if not exists pg_temp.gs_agent_load (user_id uuid primary key, open_n integer, week_n integer, joined timestamptz) on commit drop;
    truncate pg_temp.gs_agent_load;
    insert into pg_temp.gs_agent_load
      select m.user_id,
             (select count(*) from public.household_tasks t where t.household_id = h.id and t.assigned_to = m.user_id and t.completed_at is null),
             (select count(*) from public.household_tasks t where t.household_id = h.id and t.assigned_to = m.user_id and t.completed_at is null
                and t.due_at is not null and (t.due_at at time zone 'UTC')::date <= today + 7),
             m.created_at
        from public.household_members m
       where m.household_id = h.id and m.user_id is not null and m.role <> 'adviser';

    if (select count(*) from pg_temp.gs_agent_load) >= 2 then
      -- 3. Chores agent: overdue tasks nobody has.
      n := 0;
      for r in
        select t.id, t.title, (t.due_at at time zone 'UTC')::date as due
          from public.household_tasks t
         where t.household_id = h.id and t.completed_at is null and t.assigned_to is null
           and t.due_at is not null and (t.due_at at time zone 'UTC')::date < today - 1
         order by t.due_at
         limit 3
      loop
        exit when room <= 0;
        select l.user_id into who from pg_temp.gs_agent_load l order by l.open_n, l.joined limit 1;
        insert into public.household_suggestions (household_id, agent, kind, dedupe_key, title, detail, payload)
        values (h.id, 'chores', 'chores.assign', 'assign:' || r.id,
                left('Give “' || left(r.title, 120) || '” to ' || public.gs_first_name(h.id, who), 200),
                (today - r.due) || ' days overdue and nobody has it. ' || public.gs_first_name(h.id, who) || ' has the fewest open tasks.',
                jsonb_build_object('taskId', r.id, 'userId', who, 'fromUserId', ''))
        on conflict (household_id, dedupe_key) do nothing;
        get diagnostics n = row_count;
        if n > 0 then update pg_temp.gs_agent_load set open_n = open_n + 1 where user_id = who; end if;
        added := added + n; room := room - n;
      end loop;

      -- 4. Chores agent: one person carrying the week.
      select * into heavy from pg_temp.gs_agent_load order by week_n desc, joined limit 1;
      select * into light from pg_temp.gs_agent_load where user_id <> heavy.user_id order by week_n, open_n, joined limit 1;
      if room > 0 and heavy.week_n >= 6 and light.week_n <= heavy.week_n - 4 then
        select t.id, t.title into r
          from public.household_tasks t
         where t.household_id = h.id and t.assigned_to = heavy.user_id and t.completed_at is null
           and t.due_at is not null and (t.due_at at time zone 'UTC')::date <= today + 7
           and coalesce(t.source_module, '') not in ('routine', 'home')
         order by t.due_at desc limit 1;
        if found then
          insert into public.household_suggestions (household_id, agent, kind, dedupe_key, title, detail, payload)
          values (h.id, 'chores', 'chores.rebalance', 'rebalance:' || r.id,
                  left('Move “' || left(r.title, 120) || '” to ' || public.gs_first_name(h.id, light.user_id), 200),
                  public.gs_first_name(h.id, heavy.user_id) || ' has ' || heavy.week_n || ' tasks due this week; '
                    || public.gs_first_name(h.id, light.user_id) || ' has ' || light.week_n || '.',
                  jsonb_build_object('taskId', r.id, 'userId', light.user_id, 'fromUserId', heavy.user_id))
          on conflict (household_id, dedupe_key) do nothing;
          get diagnostics n = row_count;
          added := added + n; room := room - n;
        end if;
      end if;
    end if;

    -- 5. Chores agent: a manual task done again and again becomes a routine.
    for r in
      select lower(btrim(t.title)) as key,
             (array_agg(t.title order by t.completed_at desc))[1] as title,
             (array_agg(t.assigned_to order by t.completed_at desc))[1] as assignee,
             array_agg(distinct (t.completed_at at time zone 'America/Chicago')::date) as done_days
        from public.household_tasks t
       where t.household_id = h.id and t.completed_at is not null and t.source_module is null
         and t.completed_at > now() - interval '90 days'
       group by lower(btrim(t.title))
      having count(distinct (t.completed_at at time zone 'America/Chicago')::date) >= 3
    loop
      exit when room <= 0;
      continue when exists (select 1 from public.household_routines ro where ro.household_id = h.id and ro.active and lower(btrim(ro.title)) = r.key);
      select array_agg(d order by d) into days from unnest(r.done_days) d;
      select array_agg(days[i + 1] - days[i] order by i) into gaps from generate_series(1, cardinality(days) - 1) i;
      select percentile_disc(0.5) within group (order by g) into gap from unnest(gaps) g;
      select extract(dow from d)::smallint into wd from unnest(days) d group by 1 order by count(*) desc, max(d) desc limit 1;
      k := null; md := null;
      if gap <= 2 then k := 'daily'; label := 'Every day';
      elsif gap between 5 and 9 then k := 'weekly'; label := 'Every ' || dnames[wd + 1];
      elsif gap between 12 and 16 then k := 'biweekly'; label := 'Every 2 weeks on ' || dnames[wd + 1];
      elsif gap between 25 and 35 then
        k := 'monthly';
        md := extract(day from days[cardinality(days)])::smallint;
        if md > 28 then md := 0; end if;
        label := case when md = 0 then 'Monthly on the last day'
                      else 'Monthly on the ' || md || case when md in (1, 21) then 'st' when md in (2, 22) then 'nd' when md in (3, 23) then 'rd' else 'th' end end;
      end if;
      continue when k is null;
      insert into public.household_suggestions (household_id, agent, kind, dedupe_key, title, detail, payload)
      values (h.id, 'chores', 'chores.routine', 'routine:' || r.key,
              left('Make “' || left(r.title, 120) || '” a routine', 200),
              'Done ' || cardinality(days) || ' times since ' || to_char(days[1], 'Mon FMDD') || '. ' || label
                || ' would keep it on the list without anyone adding it.',
              jsonb_build_object('title', left(r.title, 120), 'kind', k,
                                 'weekdays', case when k in ('weekly', 'biweekly') then jsonb_build_array(wd) else null end,
                                 'monthDay', md, 'userId', r.assignee, 'label', label))
      on conflict (household_id, dedupe_key) do nothing;
      get diagnostics n = row_count;
      added := added + n; room := room - n;
    end loop;
  end loop;
  return added;
end $$;

commit;
