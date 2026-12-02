-- 0025_household_agents.sql — Agents, Phase 1: the Approvals inbox (ADR-038, ADR-039).
--
-- Two Household agents look over the household once a day and leave
-- suggestions in an inbox. Nothing changes until an owner or adult taps
-- Approve. Owner decisions 2026-12-01:
--   * rules find, AI writes: the checks below are fixed SQL (free,
--     predictable, testable); AI only words a vendor message, on request,
--     through gs-ai-gateway task 'agent.draft';
--   * owners and adults see and decide suggestions; assistants and advisers
--     don't see the inbox (they get the tasks once approved);
--   * suggest only: agents never change anything themselves;
--   * the agents run early (10:40 UTC: 4:40 AM CST / 5:40 AM CDT, after
--     routine-sync, before any morning briefing), and the morning briefing
--     counts what is waiting.
--
-- Agents and their checks:
--   upkeep  upkeep.book_vendor  an upkeep item (not a renewal) with a vendor
--                               set is due within 14 days, or up to 30 days
--                               overdue: "Book <vendor>: <item>". Approve
--                               opens a message to the vendor.
--   chores  chores.assign       a task more than a day overdue that nobody
--                               has: give it to the member (not an adviser)
--                               with the fewest open tasks. At most 3 a run.
--           chores.rebalance    one person has 6+ tasks due within a week or
--                               overdue while another has 4 fewer: move the
--                               latest-due one (not a routine's or Home's).
--                               At most 1 a run.
--           chores.routine      the same manual task was done 3+ times in 90
--                               days at a steady rhythm and no routine has
--                               that name: make it a routine.
-- A household holds at most 8 pending suggestions. A suggestion is
-- dedupe-keyed by what it is about (task, item + due date, title), so a
-- dismissed one does not come back. Pending ones that no longer apply are
-- closed as 'resolved' (someone did it another way) or 'expired' (out of
-- date, or 14 days old).
--
-- Approving runs the action in the browser with the person's own RLS
-- (core/agents/agents.js), then records the decision through
-- gs_suggestion_decide. The applied action logs itself in the activity log.
--
-- Rollback:
--   select cron.unschedule('agents-run');
--   drop table public.household_suggestions;
--   drop function public.gs_agents_run(uuid), public.gs_agents_run_mine(uuid),
--     public.gs_suggestion_decide(uuid, text), public.gs_first_name(uuid, uuid);

begin;

create table if not exists public.household_suggestions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  agent text not null,
  kind text not null,
  dedupe_key text not null,
  title text not null,
  detail text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  constraint household_suggestions_agent_check check (agent in ('upkeep', 'chores')),
  constraint household_suggestions_kind_check check (kind in ('upkeep.book_vendor', 'chores.assign', 'chores.rebalance', 'chores.routine')),
  constraint household_suggestions_status_check check (status in ('pending', 'approved', 'dismissed', 'resolved', 'expired')),
  constraint household_suggestions_title_check check (length(title) between 1 and 200),
  constraint household_suggestions_unique unique (household_id, dedupe_key)
);
create index if not exists household_suggestions_pending_idx on public.household_suggestions (household_id, created_at) where status = 'pending';

-- First name for suggestion text ("Lan", not "lan@example.com").
create or replace function public.gs_first_name(h uuid, u uuid)
returns text language sql stable security definer set search_path = public, pg_temp
as $$ select left(split_part(coalesce(nullif(btrim(m.display_name), ''), m.email, 'Someone'), '@', 1), 40)
        from public.household_members m where m.household_id = h and m.user_id = u $$;

-- Runs both agents for one household, or all (p_household null). Returns the
-- number of new suggestions.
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
    room := 8 - (select count(*) from public.household_suggestions s where s.household_id = h.id and s.status = 'pending');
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

-- The dashboard runs the agents for the signed-in owner's or adult's own
-- household, so new suggestions show up without waiting for the morning.
create or replace function public.gs_agents_run_mine(p_household uuid)
returns integer language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not public.is_household_adult(p_household) then
    raise exception 'Only an adult in the household can see suggestions.' using errcode = '42501';
  end if;
  return public.gs_agents_run(p_household);
end $$;

-- Approve or dismiss. Approving is recorded after the browser has applied the
-- action with the person's own permissions. Returns false if it was already
-- decided (another adult, or another tab).
create or replace function public.gs_suggestion_decide(p_id uuid, p_decision text)
returns boolean language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  hid uuid;
begin
  if p_decision not in ('approved', 'dismissed') then
    raise exception 'Unknown decision.' using errcode = '22023';
  end if;
  select household_id into hid from public.household_suggestions where id = p_id;
  if hid is null or not public.is_household_adult(hid) then
    raise exception 'Only an adult in the household can decide suggestions.' using errcode = '42501';
  end if;
  update public.household_suggestions
     set status = p_decision, decided_by = auth.uid(), decided_at = now()
   where id = p_id and status = 'pending';
  return found;
end $$;

alter table public.household_suggestions enable row level security;
drop policy if exists "household_suggestions adult read" on public.household_suggestions;
create policy "household_suggestions adult read" on public.household_suggestions
  for select to authenticated using (public.is_household_adult(household_id));
revoke all on public.household_suggestions from anon, authenticated;
grant select on public.household_suggestions to authenticated;

revoke all on function public.gs_agents_run(uuid), public.gs_first_name(uuid, uuid) from public, anon, authenticated;
revoke all on function public.gs_agents_run_mine(uuid), public.gs_suggestion_decide(uuid, text) from public, anon;
grant execute on function public.gs_agents_run_mine(uuid), public.gs_suggestion_decide(uuid, text) to authenticated;

-- Daily, after routine-sync (10:01) and before the first morning briefing
-- (6 AM Chicago = 11:00 UTC in summer). pg_cron where installed: production.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'agents-run';
    perform cron.schedule('agents-run', '40 10 * * *', 'select public.gs_agents_run(null)');
  end if;
end $$;

commit;
