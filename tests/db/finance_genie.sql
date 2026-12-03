-- Finance Genie: private suggestions (0027). Runs after assets_edit.sql; uses
-- household HG (G owner, B adult, M assistant, K adviser) from agents.sql.

\set G  '''ab000000-0000-0000-0000-000000000001'''
\set B  '''ab000000-0000-0000-0000-000000000002'''
\set M  '''ab000000-0000-0000-0000-000000000003'''
\set HG '''ab100000-0000-0000-0000-000000000001'''
\set F1 '''ab700000-0000-0000-0000-000000000001'''
\set F2 '''ab700000-0000-0000-0000-000000000002'''
\set F3 '''ab700000-0000-0000-0000-000000000003'''

reset role;
select set_config('request.jwt.claims', '', false);
-- As gs-notify (service role) writes them: Ben's credit, Sam's credit, and one of Ben's already past its last day.
insert into public.household_suggestions (id, household_id, for_user_id, agent, kind, dedupe_key, title, detail, payload) values
  (:F1, :HG, :B, 'finance', 'finance.credit_expiring', 'credit:c1:dining:2026-12-31', 'Use $50.00 of Dining credit on Platinum', 'Ends in 6 days',
   jsonb_build_object('cardId', 'c1', 'lastDay', ((now() at time zone 'America/Chicago')::date + 6)::text)),
  (:F2, :HG, :M, 'finance', 'finance.credit_expiring', 'credit:c2:uber:2026-12-31', 'Use $15.00 of Uber Cash on Gold', 'Ends in 3 days',
   jsonb_build_object('cardId', 'c2', 'lastDay', ((now() at time zone 'America/Chicago')::date + 3)::text)),
  (:F3, :HG, :B, 'finance', 'finance.credit_expiring', 'credit:c1:resy:2026-11-30', 'Use $100.00 of Resy credit on Platinum', 'Ended',
   jsonb_build_object('cardId', 'c1', 'lastDay', ((now() at time zone 'America/Chicago')::date - 1)::text));
select t.fails(format($$insert into public.household_suggestions (household_id, agent, kind, dedupe_key, title)
  values (%L, 'finance', 'finance.credit_expiring', 'x', 'No owner')$$, :HG), '23514', 'a finance suggestion always belongs to one person');
select t.fails(format($$insert into public.household_suggestions (household_id, for_user_id, agent, kind, dedupe_key, title)
  values (%L, %L, 'chores', 'chores.assign', 'y', 'Private chore')$$, :HG, :B), '23514', 'household suggestions are never private');

set role authenticated;
select t.login(:B);
select t.ok(t.count(format('select 1 from public.household_suggestions where kind = %L', 'finance.credit_expiring')) = 2,
  'Ben sees his own credit suggestions');
select t.ok(t.count(format('select 1 from public.household_suggestions where id = %L', :F2)) = 0, 'not Sam''s');
select t.ok(t.count(format('select 1 from public.household_suggestions where household_id = %L and for_user_id is null', :HG)) > 0,
  'and still the household-wide ones');
select t.login(:G);
select t.ok(t.count(format('select 1 from public.household_suggestions where kind = %L', 'finance.credit_expiring')) = 0,
  'the owner sees nobody else''s card credits');
select t.fails(format('select public.gs_suggestion_decide(%L, %L)', :F1, 'dismissed'), '42501', 'nor decides them');
select t.login(:M);
select t.ok(t.count('select 1 from public.household_suggestions') = 1, 'the assistant sees only their own credit (no household-wide ones)');
select t.ok(public.gs_suggestion_decide(:F2, 'snoozed'), 'Sam snoozes his');
reset role;
select t.ok((select status = 'pending' and snoozed_until > now() + interval '47 hours' from public.household_suggestions where id = :F2),
  'a snoozed suggestion stays open, hidden for 2 days');
set role authenticated;
select t.login(:B);
select t.ok(public.gs_suggestion_decide(:F1, 'approved'), 'Ben taps "I used it"');
select t.fails(format('select public.gs_suggestion_decide(%L, %L)', :F1, 'deleted'), '22023', 'only approve, dismiss or snooze');
reset role;
select set_config('request.jwt.claims', '', false);

-- The daily run expires credits past their last day; private ones don't use up the household's 8.
select public.gs_agents_run(:HG);
select t.ok((select status from public.household_suggestions where id = :F3) = 'expired', 'a credit past its last day expires');
select t.ok((select status from public.household_suggestions where id = :F1) = 'approved', 'a decided one stays decided');
insert into public.household_suggestions (household_id, for_user_id, agent, kind, dedupe_key, title, payload)
  select :HG, :B, 'finance', 'finance.credit_expiring', 'credit:bulk:' || i, 'Bulk ' || i,
         jsonb_build_object('lastDay', ((now() at time zone 'America/Chicago')::date + 9)::text)
    from generate_series(1, 10) i;
insert into public.household_tasks (household_id, title, due_at, created_at)
  values (:HG, 'Fresh overdue chore', now() - interval '4 days', now() - interval '5 days');
select t.ok(public.gs_agents_run(:HG) >= 1, 'ten private credit suggestions don''t block the household Genies');
