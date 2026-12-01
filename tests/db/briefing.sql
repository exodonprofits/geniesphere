-- Morning briefing (0022): preferences and the once-a-day claim. Runs after
-- vendors_activity.sql and reuses its people: HA, O owner, A adult, V1 adviser.

\set O  '''a0000000-0000-0000-0000-00000000000a'''
\set A  '''a0000000-0000-0000-0000-0000000000a1'''
\set V1 '''a0000000-0000-0000-0000-0000000000b1'''
\set X  '''a0000000-0000-0000-0000-0000000000c1'''
\set HA '''a1000000-0000-0000-0000-000000000001'''

set role authenticated;
select t.login(:A);
insert into public.notification_prefs (household_id, user_id, daily_briefing, briefing_hour) values (:HA, :A, true, 6);
select t.ok((select daily_briefing and briefing_hour = 6 from public.notification_prefs where user_id = :A),
  'a member switches the briefing on and picks 6 AM');
select t.fails($$update public.notification_prefs set briefing_hour = 5$$, '23514', 'only 6 to 9 AM can be chosen');
select t.fails($$update public.notification_prefs set last_briefing_on = current_date$$, '42501', 'the browser cannot mark a briefing as sent');
select t.fails(format($$select public.gs_notify_claim_briefing(%L, %L, current_date)$$, :HA, :A), '42501', 'the browser cannot claim a briefing');
select t.login(:X);
select t.fails(format($$insert into public.notification_prefs (household_id, user_id, daily_briefing) values (%L, %L, true)$$, :HA, :X),
  '42501', 'someone outside the household cannot switch it on there');
select t.ok(t.changed(format($$update public.notification_prefs set daily_briefing = false where user_id = %L$$, :A)) = 0,
  'nor change another person''s choice');
select t.login(:V1);
select t.ok(t.changed(format($$insert into public.notification_prefs (household_id, user_id, daily_briefing, briefing_hour) values (%L, %L, true, 8)$$, :HA, :V1)) = 1,
  'an adviser can switch on their own briefing');
reset role;

select t.ok((select daily_briefing = false and briefing_hour = 7 from public.notification_prefs where user_id = :O)
            or not exists (select 1 from public.notification_prefs where user_id = :O),
  'off by default, 7 AM when chosen');
insert into public.notification_prefs (household_id, user_id) values (:HA, :O) on conflict do nothing;
select t.ok((select not daily_briefing and briefing_hour = 7 from public.notification_prefs where user_id = :O), 'a new row is off at 7 AM');
select t.ok(public.gs_notify_claim_briefing(:HA, :A, date '2026-12-02'), 'the first claim for a day succeeds');
select t.ok(not public.gs_notify_claim_briefing(:HA, :A, date '2026-12-02'), 'a second claim the same day does not');
select t.ok(public.gs_notify_claim_briefing(:HA, :A, date '2026-12-03'), 'the next day can be claimed');
select t.ok(not public.gs_notify_claim_briefing(:HA, :O, date '2026-12-02'), 'nothing is claimed for someone who has it off');
