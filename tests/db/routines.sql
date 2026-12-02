-- Recurring tasks (0024). Runs after stores_setup.sql; reuses HA (O owner,
-- A adult, S assistant, V1 adviser) and X / HX.

\set O  '''a0000000-0000-0000-0000-00000000000a'''
\set A  '''a0000000-0000-0000-0000-0000000000a1'''
\set S  '''a0000000-0000-0000-0000-0000000000a2'''
\set V1 '''a0000000-0000-0000-0000-0000000000b1'''
\set X  '''a0000000-0000-0000-0000-0000000000c1'''
\set HA '''a1000000-0000-0000-0000-000000000001'''
\set R1 '''aa000000-0000-0000-0000-000000000001'''
\set R2 '''aa000000-0000-0000-0000-000000000002'''

-- 1. Schedules (fixed dates; 2026-12-01 is a Tuesday).
select t.ok(public.gs_routine_next('daily', null, null, '2026-12-02', '2026-12-01') = '2026-12-03', 'every day: the next day');
select t.ok(public.gs_routine_next('weekly', '{2}', null, '2026-12-02', '2026-12-01') = '2026-12-08', 'every Tuesday, after a Wednesday: next Tuesday');
select t.ok(public.gs_routine_next('weekly', '{2}', null, '2026-12-01', '2026-12-01') = '2026-12-08', 'every Tuesday, after a Tuesday: a week later');
select t.ok(public.gs_routine_next('weekly', '{2,5}', null, '2026-12-01', '2026-12-01') = '2026-12-04', 'Tuesdays and Fridays, after a Tuesday: Friday');
select t.ok(public.gs_routine_next('biweekly', '{2}', null, '2026-11-30', '2026-11-30') = '2026-12-01', 'every 2 weeks on Tuesday: this week''s first');
select t.ok(public.gs_routine_next('biweekly', '{2}', null, '2026-12-01', '2026-11-30') = '2026-12-15', 'then two weeks later');
select t.ok(public.gs_routine_next('monthly', null, 1::smallint, '2026-12-01', '2026-12-01') = '2027-01-01', 'monthly on the 1st, after the 1st: next month');
select t.ok(public.gs_routine_next('monthly', null, 15::smallint, '2026-12-02', '2026-12-01') = '2026-12-15', 'monthly on the 15th: this month''s');
select t.ok(public.gs_routine_next('monthly', null, 0::smallint, '2027-01-31', '2027-01-01') = '2027-02-28', 'last day of the month: February 28');

-- 2. Who manages routines.
set role authenticated;
select t.login(:A);
insert into public.household_routines (id, household_id, title, kind, assigned_to) values (:R1, :HA, 'Water the plants', 'daily', :S);
select t.ok((select next_due from public.household_routines where id = :R1) = (now() at time zone 'America/Chicago')::date,
  'a daily routine is due today');
select t.login(:S);
select t.ok(t.count('select 1 from public.household_routines') = 1, 'the assistant sees routines');
select t.fails(format($$insert into public.household_routines (household_id, title, kind) values (%L, 'Mine', 'daily')$$, :HA), '42501',
  'the assistant cannot add a routine');
select t.ok(t.changed($$update public.household_routines set title = 'Changed'$$) = 0, 'nor change one');
select t.login(:V1);
select t.ok(t.count('select 1 from public.household_routines') = 0, 'an adviser sees no routines');
select t.login(:X);
select t.ok(t.count('select 1 from public.household_routines') = 0, 'another household sees no routines');
select t.login(:A);
select t.fails(format($$insert into public.household_routines (household_id, title, kind, assigned_to) values (%L, 'Bad', 'daily', %L)$$, :HA, :X),
  '23503', 'a routine can only be assigned to someone in the household');
select t.fails(format($$insert into public.household_routines (household_id, title, kind) values (%L, 'No days', 'weekly')$$, :HA),
  '23514', 'a weekly routine needs at least one weekday');
select t.fails(format($$insert into public.household_routines (household_id, title, kind, month_day) values (%L, 'Bad day', 'monthly', 31)$$, :HA),
  '23514', 'monthly dates are 1-28 or the last day');
reset role;

-- 3. Its task: on the due day, one at a time, no notification for the new task.
select t.ok((select count(*) from public.household_tasks where source_ref = 'routine:' || :R1 and completed_at is null) = 1,
  'today''s task is on the list');
select t.ok((select assigned_to = :S and source_module = 'routine' from public.household_tasks where source_ref = 'routine:' || :R1),
  'assigned to the assistant, marked as a routine');
select t.ok((select count(*) from public.household_notifications where user_id = :S and title like '%Water the plants%') = 0,
  'a routine''s task appearing notifies nobody');
select set_config('request.jwt.claims', '', false);
select public.routine_sync(null);
select t.ok((select count(*) from public.household_tasks where source_ref = 'routine:' || :R1 and completed_at is null) = 1,
  'the daily job adds no second task while one is open');

-- 4. Done → next one tomorrow; undo → back today.
set role authenticated;
select t.login(:S);
update public.household_tasks set completed_at = now(), status = 'done' where source_ref = 'routine:' || :R1 and completed_at is null;
reset role;
select t.ok((select next_due from public.household_routines where id = :R1) = (now() at time zone 'America/Chicago')::date + 1,
  'doing it schedules the next one for tomorrow');
select t.ok((select count(*) from public.household_tasks where source_ref = 'routine:' || :R1 and completed_at is null) = 0,
  'and nothing new appears until then');
set role authenticated;
select t.login(:S);
update public.household_tasks set completed_at = null, status = 'todo' where source_ref = 'routine:' || :R1;
reset role;
select t.ok((select next_due from public.household_routines where id = :R1) = (now() at time zone 'America/Chicago')::date,
  'undoing puts it back on today');
select t.ok((select count(*) from public.household_tasks where source_ref = 'routine:' || :R1 and completed_at is null) = 1,
  'with its task open again, still only one');

-- 5. Missed: an overdue routine task stays the only one.
update public.household_tasks set due_at = now() - interval '3 days' where source_ref = 'routine:' || :R1 and completed_at is null;
update public.household_routines set next_due = (now() at time zone 'America/Chicago')::date - 3 where id = :R1;
select set_config('request.jwt.claims', '', false);
select public.routine_sync(null);
select t.ok((select count(*) from public.household_tasks where source_ref = 'routine:' || :R1 and completed_at is null) = 1,
  'a missed routine doesn''t pile up');

-- 6. Changes follow through to the open task.
set role authenticated;
select t.login(:A);
update public.household_routines set assigned_to = :O, title = 'Water the indoor plants' where id = :R1;
reset role;
select t.ok((select assigned_to = :O and title = 'Water the indoor plants' from public.household_tasks where source_ref = 'routine:' || :R1 and completed_at is null),
  'renaming or reassigning a routine updates its open task');
select t.ok((select count(*) from public.household_notifications where user_id = :O and title like '%Water the indoor plants%') = 1,
  'and the new assignee is notified, as for any reassignment');
set role authenticated;
select t.login(:A);
update public.household_routines set kind = 'monthly', month_day = 0 where id = :R1;
reset role;
select t.ok((select count(*) from public.household_tasks where source_ref = 'routine:' || :R1 and completed_at is null)
            = case when (select next_due from public.household_routines where id = :R1) = (now() at time zone 'America/Chicago')::date then 1 else 0 end,
  'a new schedule replaces the open task (a new one only if due today)');
select t.ok((select next_due from public.household_routines where id = :R1)
            = (date_trunc('month', (now() at time zone 'America/Chicago')::date) + interval '1 month' - interval '1 day')::date,
  'monthly on the last day: due at the end of this month');

-- 7. A weekly routine not due today adds nothing yet; stopping removes its task.
set role authenticated;
select t.login(:A);
insert into public.household_routines (id, household_id, title, kind, weekdays)
  values (:R2, :HA, 'Trash out', 'weekly', array[((extract(dow from (now() at time zone 'America/Chicago')::date)::int + 1) % 7)]::smallint[]);
reset role;
select t.ok((select next_due from public.household_routines where id = :R2) = (now() at time zone 'America/Chicago')::date + 1,
  'a weekly routine for tomorrow''s weekday is due tomorrow');
select t.ok((select count(*) from public.household_tasks where source_ref = 'routine:' || :R2) = 0, 'and has no task today');
update public.household_routines set next_due = (now() at time zone 'America/Chicago')::date where id = :R2;
select t.ok((select count(*) from public.household_tasks where source_ref = 'routine:' || :R2 and completed_at is null) = 1,
  'on its day, the task appears');
set role authenticated;
select t.login(:A);
update public.household_routines set active = false where id = :R2;
reset role;
select t.ok((select count(*) from public.household_tasks where source_ref = 'routine:' || :R2) = 0, 'stopping a routine removes its open task');

-- 8. Activity log.
select t.ok((select count(*) from public.household_activity where summary = 'added routine “Water the plants”' and actor_id = :A) = 1,
  'adding a routine is logged with the adult');
select t.ok((select count(*) from public.household_activity where summary = 'stopped routine “Trash out”') = 1, 'stopping one is logged');
select t.ok((select count(*) from public.household_activity where action = 'completed' and summary like '%Water the plants%' and actor_id = :S) >= 1,
  'the assistant doing the routine task is logged');
