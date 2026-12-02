-- Agents, Phase 1 (0025): the Upkeep and Chores agents and the Approvals
-- inbox. Runs after routines.sql; uses its own household HG so earlier tests'
-- tasks don't change the counts. X (owner of HX) is reused as an outsider.
--
-- HG: G owner (Gina), B adult (Ben), M assistant (Sam), K adviser.

\set X  '''a0000000-0000-0000-0000-0000000000c1'''
\set G  '''ab000000-0000-0000-0000-000000000001'''
\set B  '''ab000000-0000-0000-0000-000000000002'''
\set M  '''ab000000-0000-0000-0000-000000000003'''
\set K  '''ab000000-0000-0000-0000-000000000004'''
\set HG '''ab100000-0000-0000-0000-000000000001'''
\set VEN '''ab200000-0000-0000-0000-000000000001'''
\set I1 '''ab300000-0000-0000-0000-000000000001'''
\set I2 '''ab300000-0000-0000-0000-000000000002'''
\set T1 '''ab400000-0000-0000-0000-000000000001'''
\set TB '''ab400000-0000-0000-0000-000000000009'''

reset role;
select set_config('request.jwt.claims', '', false);
insert into auth.users (id, email) values
  (:G, 'gina@example.com'), (:B, 'ben@example.com'), (:M, 'sam@example.com'), (:K, 'cpa2@example.com');
insert into public.households (id, name, owner_id) values (:HG, 'Agents home', :G);
update public.household_members set display_name = 'Gina', created_at = now() - interval '1 year' where household_id = :HG and user_id = :G;
insert into public.household_members (household_id, user_id, role, display_name, email, adviser_label) values
  (:HG, :B, 'adult', 'Ben', 'ben@example.com', null),
  (:HG, :M, 'assistant', 'Sam', 'sam@example.com', null),
  (:HG, :K, 'adviser', 'CPA', 'cpa2@example.com', 'CPA');

-- Upkeep: one item with a reachable vendor due in 5 days (suggested); a
-- renewal, an item with no vendor and one whose vendor has no phone or email
-- (not suggested); one due in 10 days (suggested, used for expiry below).
insert into public.household_assets (id, household_id, kind, name) values ('ab500000-0000-0000-0000-000000000001', :HG, 'place', 'Main house');
insert into public.household_vendors (id, household_id, name, trade, phone) values (:VEN, :HG, 'Mike HVAC', 'HVAC', '630-555-0100');
insert into public.household_vendors (id, household_id, name, trade) values ('ab200000-0000-0000-0000-000000000002', :HG, 'No Contact Co', 'Gutters');
insert into public.home_maintenance_items (id, household_id, asset_id, title, every_days, next_due, vendor_id) values
  (:I1, :HG, 'ab500000-0000-0000-0000-000000000001', 'Furnace filter', 90, (now() at time zone 'America/Chicago')::date + 5, :VEN),
  (:I2, :HG, null, 'Duct check', 365, (now() at time zone 'America/Chicago')::date + 10, :VEN);
insert into public.home_maintenance_items (household_id, title, every_days, next_due, vendor_id, is_renewal) values
  (:HG, 'Home insurance renewal', 365, (now() at time zone 'America/Chicago')::date + 3, :VEN, true);
insert into public.home_maintenance_items (household_id, title, every_days, next_due, vendor_id) values
  (:HG, 'Gutters', 180, (now() at time zone 'America/Chicago')::date + 2, 'ab200000-0000-0000-0000-000000000002'),
  (:HG, 'Smoke detectors', 180, (now() at time zone 'America/Chicago')::date + 1, null);

-- Chores: T1 is 3 days overdue with nobody on it; one due yesterday is too
-- fresh. Ben carries 7 tasks this week; Gina has 2 with no date; Sam none;
-- the adviser none (and must never be picked).
insert into public.household_tasks (id, household_id, title, due_at, created_at) values
  (:T1, :HG, 'Return library books', now() - interval '3 days', now() - interval '5 days');
insert into public.household_tasks (household_id, title, due_at) values (:HG, 'Due yesterday', now() - interval '1 day');
insert into public.household_tasks (household_id, title, assigned_to, due_at)
  select :HG, 'Ben chore ' || i, :B, now() + (i || ' days')::interval from generate_series(0, 5) i;
insert into public.household_tasks (id, household_id, title, assigned_to, due_at) values
  (:TB, :HG, 'Book the caterer', :B, now() + interval '6 days');
insert into public.household_tasks (household_id, title, assigned_to) values (:HG, 'Gina idea 1', :G), (:HG, 'Gina idea 2', :G);

-- Routines: "Water the lawn" done three Saturdays running (suggested);
-- "Haircut" at no steady rhythm (not); "Trash out" weekly but a routine
-- already has that name (not).
insert into public.household_tasks (household_id, title, completed_at, status)
  select :HG, 'Water the lawn', (d + time '12:00') at time zone 'America/Chicago', 'done'
    from (select ((now() at time zone 'America/Chicago')::date - ((extract(dow from (now() at time zone 'America/Chicago')::date)::int + 1) % 7) - 7 * i) as d
            from generate_series(0, 2) i) x;
insert into public.household_tasks (household_id, title, completed_at, status) values
  (:HG, 'Haircut', now() - interval '30 days', 'done'), (:HG, 'Haircut', now() - interval '27 days', 'done'),
  (:HG, 'Haircut', now() - interval '7 days', 'done'),
  (:HG, 'Trash out', now() - interval '14 days', 'done'), (:HG, 'Trash out', now() - interval '7 days', 'done'),
  (:HG, 'trash out', now() - interval '1 day', 'done');
insert into public.household_routines (household_id, title, kind, weekdays) values (:HG, 'Trash Out', 'weekly', '{2}');

-- 1. The run.
select t.ok(public.gs_agents_run(:HG) = 5, 'the agents make 5 suggestions');
select t.ok((select count(*) from public.household_suggestions where household_id = :HG and kind = 'upkeep.book_vendor') = 2,
  'upkeep: the two items with a reachable vendor, not the renewal, the no-vendor item or the vendor with no contact');
select t.ok((select title from public.household_suggestions where dedupe_key like 'book:' || :I1 || ':%') = 'Book Mike HVAC: Furnace filter',
  'upkeep: "Book Mike HVAC: Furnace filter"');
select t.ok((select detail like 'Due %· Main house' from public.household_suggestions where dedupe_key like 'book:' || :I1 || ':%'),
  'upkeep: says when and for which home');
select t.ok((select payload->>'userId' from public.household_suggestions where kind = 'chores.assign' and household_id = :HG) = :M,
  'chores: the overdue task goes to Sam, who has the fewest open tasks (never the adviser)');
select t.ok((select count(*) from public.household_suggestions where kind = 'chores.assign' and household_id = :HG) = 1,
  'chores: a task due yesterday is not suggested yet');
select t.ok((select payload->>'taskId' = :TB and payload->>'fromUserId' = :B and payload->>'userId' = :M
               from public.household_suggestions where kind = 'chores.rebalance' and household_id = :HG),
  'chores: Ben''s latest task this week moves to Sam');
select t.ok((select payload->>'kind' = 'weekly' and payload->'weekdays' = '[6]'::jsonb and payload->>'label' = 'Every Sat'
               from public.household_suggestions where kind = 'chores.routine' and household_id = :HG),
  'chores: "Water the lawn" every Saturday becomes a routine suggestion');
select t.ok((select count(*) from public.household_suggestions where kind = 'chores.routine' and household_id = :HG) = 1,
  'chores: not an irregular task, nor one a routine already covers (any capitals)');
select t.ok(public.gs_agents_run(:HG) = 0, 'running again adds nothing');

-- 2. Who sees the inbox.
set role authenticated;
select t.login(:B);
select t.ok(t.count('select 1 from public.household_suggestions') = 5, 'an adult sees the suggestions');
select t.ok(public.gs_agents_run_mine(:HG) = 0, 'an adult can run the agents for the household');
select t.login(:M);
select t.ok(t.count('select 1 from public.household_suggestions') = 0, 'the assistant sees none');
select t.fails(format('select public.gs_agents_run_mine(%L)', :HG), '42501', 'nor runs the agents');
select t.fails(format($$select public.gs_suggestion_decide((select id from public.household_suggestions limit 1), 'approved')$$), '42501',
  'nor decides (nothing visible to decide)');
select t.login(:K);
select t.ok(t.count('select 1 from public.household_suggestions') = 0, 'an adviser sees none');
select t.login(:X);
select t.ok(t.count('select 1 from public.household_suggestions') = 0, 'another household sees none');
select t.fails('select public.gs_agents_run(null)', '42501', 'nobody signed in can run every household');
reset role;

-- 3. Deciding.
select set_config('t.book', (select id::text from public.household_suggestions where dedupe_key like 'book:' || 'ab300000-0000-0000-0000-000000000001' || ':%'), false);
select set_config('t.rebal', (select id::text from public.household_suggestions where kind = 'chores.rebalance' and household_id = :HG), false);
set role authenticated;
select t.login(:M);
select t.fails($$select public.gs_suggestion_decide(current_setting('t.book')::uuid, 'dismissed')$$, '42501', 'the assistant cannot dismiss');
select t.login(:B);
select t.ok(public.gs_suggestion_decide(current_setting('t.book')::uuid, 'dismissed'), 'an adult dismisses one');
select t.ok(not public.gs_suggestion_decide(current_setting('t.book')::uuid, 'approved'), 'a decided suggestion can''t be decided again');
select t.fails($$select public.gs_suggestion_decide(current_setting('t.book')::uuid, 'deleted')$$, '22023', 'only approve or dismiss');
select t.fails($$update public.household_suggestions set status = 'approved'$$, '42501', 'the table can''t be changed directly');
select t.ok((select decided_by = :B from public.household_suggestions where id = current_setting('t.book')::uuid), 'who decided is recorded');
-- Approve the move: the browser moves the task, then records the decision.
update public.household_tasks set assigned_to = :M where id = :TB;
select t.ok(public.gs_suggestion_decide(current_setting('t.rebal')::uuid, 'approved'), 'an adult approves the move');
reset role;
select set_config('request.jwt.claims', '', false);

-- 4. Things change: pending suggestions close themselves; decided ones stay.
update public.household_tasks set assigned_to = :G where id = :T1;
update public.home_maintenance_items set next_due = (now() at time zone 'America/Chicago')::date + 40 where id = :I2;
insert into public.household_routines (household_id, title, kind, weekdays) values (:HG, 'water the lawn', 'weekly', '{6}');
select public.gs_agents_run(:HG);
select t.ok((select status from public.household_suggestions where kind = 'chores.assign' and household_id = :HG) = 'resolved',
  'someone took the overdue task: its suggestion closes as resolved');
select t.ok((select status from public.household_suggestions where dedupe_key like 'book:' || :I2 || ':%') = 'expired',
  'upkeep moved out of the window: its suggestion expires');
select t.ok((select status from public.household_suggestions where kind = 'chores.routine' and household_id = :HG) = 'resolved',
  'a routine with that name now exists: resolved');
select t.ok((select status from public.household_suggestions where id = current_setting('t.rebal')::uuid) = 'approved',
  'an approved suggestion stays approved');
select t.ok((select status from public.household_suggestions where id = current_setting('t.book')::uuid) = 'dismissed'
            and (select count(*) from public.household_suggestions where dedupe_key like 'book:' || :I1 || ':%') = 1,
  'a dismissed suggestion does not come back');

-- 5. Two weeks old: expired.
update public.home_maintenance_items set next_due = (now() at time zone 'America/Chicago')::date + 7 where id = :I2;
select public.gs_agents_run(:HG);
update public.household_suggestions set created_at = now() - interval '15 days' where dedupe_key like 'book:' || :I2 || ':%' and status = 'pending';
select public.gs_agents_run(:HG);
select t.ok((select count(*) from public.household_suggestions where dedupe_key like 'book:' || :I2 || ':%' and status = 'expired') = 2,
  'a suggestion left for 14 days expires');
