-- Advisers (0019): RLS and guard tests on the production core schema.
-- Runs after benefits_rls.sql in tests/db/run.sh and reuses its t.* helpers.
--
-- People in household HA: O owner, A adult, S assistant,
--   V1 adviser (CPA, can view homes), V2 adviser (no homes),
--   V3 adviser whose access ended yesterday.
-- X owns another household HX.

insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-00000000000a', 'owner@example.com'),
  ('a0000000-0000-0000-0000-0000000000a1', 'adult@example.com'),
  ('a0000000-0000-0000-0000-0000000000a2', 'assistant@example.com'),
  ('a0000000-0000-0000-0000-0000000000b1', 'cpa@example.com'),
  ('a0000000-0000-0000-0000-0000000000b2', 'broker@example.com'),
  ('a0000000-0000-0000-0000-0000000000b3', 'old-adviser@example.com'),
  ('a0000000-0000-0000-0000-0000000000c1', 'other@example.com');

\set O  '''a0000000-0000-0000-0000-00000000000a'''
\set A  '''a0000000-0000-0000-0000-0000000000a1'''
\set S  '''a0000000-0000-0000-0000-0000000000a2'''
\set V1 '''a0000000-0000-0000-0000-0000000000b1'''
\set V2 '''a0000000-0000-0000-0000-0000000000b2'''
\set V3 '''a0000000-0000-0000-0000-0000000000b3'''
\set X  '''a0000000-0000-0000-0000-0000000000c1'''
\set HA '''a1000000-0000-0000-0000-000000000001'''
\set HX '''a1000000-0000-0000-0000-000000000002'''

insert into public.households (id, name, owner_id) values (:HA, 'Adviser test home', :O), (:HX, 'Other home', :X);
insert into public.household_members (household_id, user_id, role, display_name, email, adviser_label, can_view_homes, access_until) values
  (:HA, :A,  'adult',     'Adult',     'adult@example.com',       null,      false, null),
  (:HA, :S,  'assistant', 'Assistant', 'assistant@example.com',   null,      false, null),
  (:HA, :V1, 'adviser',   'CPA',       'cpa@example.com',         'CPA',     true,  null),
  (:HA, :V2, 'adviser',   'Broker',    'broker@example.com',      'Insurance', false, (now() at time zone 'America/Chicago')::date),
  (:HA, :V3, 'adviser',   'Old',       'old-adviser@example.com', 'Attorney', true, (now() at time zone 'America/Chicago')::date - 1);

insert into public.household_tasks (id, household_id, title, assigned_to, created_by) values
  ('a2000000-0000-0000-0000-000000000001', :HA, 'Send 1099s', :V1, :O),
  ('a2000000-0000-0000-0000-000000000002', :HA, 'Pick up dry cleaning', :A, :O),
  ('a2000000-0000-0000-0000-000000000003', :HA, 'Unassigned errand', null, :O),
  ('a2000000-0000-0000-0000-000000000004', :HA, 'Old engagement task', :V3, :O),
  ('a2000000-0000-0000-0000-000000000005', :HX, 'Other household task', :X, :X);
insert into public.household_assets (id, household_id, kind, name) values
  ('a3000000-0000-0000-0000-000000000001', :HA, 'place', 'Lake house'),
  ('a3000000-0000-0000-0000-000000000002', :HA, 'vehicle', 'SUV');
insert into public.home_maintenance_items (household_id, asset_id, title, every_days, next_due)
  values (:HA, 'a3000000-0000-0000-0000-000000000001', 'Gutters', 180, current_date + 120);
insert into public.shopping_lists (id, household_id) values ('a4000000-0000-0000-0000-000000000001', :HA);
insert into public.shopping_items (shopping_list_id, household_id, name) values ('a4000000-0000-0000-0000-000000000001', :HA, 'Milk');
insert into public.household_meal_plans (household_id, week_start, plan) values (:HA, current_date, '{}');
insert into public.household_nutrition_prefs (household_id, prefs) values (:HA, '{"diet":"none"}');
insert into public.gs_ai_usage (household_id, user_id, task) values (:HA, :O, 'meal_plan.generate');
insert into public.household_invites (household_id, email, token_hash, created_by)
  values (:HA, 'friend@example.com', repeat('a', 64), :O);
insert into public.household_notifications (household_id, user_id, title) values
  (:HA, :O, 'For the owner'), (:HA, :V1, 'For the CPA'), (:HA, null, 'For everyone');

-- ---------------------------------------------------------------------------
-- 1. Household people keep their access.
set role authenticated;
select t.login(:A);
select t.ok(t.count('select 1 from public.household_tasks') = 4, 'an adult still sees every household task');
select t.ok(t.count('select 1 from public.shopping_items') = 1, 'an adult still sees the grocery list');
select t.ok(t.count('select 1 from public.household_members') = 6, 'an adult still sees everyone in the household');
select t.login(:S);
select t.ok(t.count('select 1 from public.household_tasks') = 4, 'an assistant still sees every household task');
select t.ok(t.count('select 1 from public.household_meal_plans') = 1, 'an assistant still sees meal plans');
reset role;

-- 2. An adviser sees only what was granted.
set role authenticated;
select t.login(:V1);
select t.ok(t.count('select 1 from public.household_tasks') = 1, 'adviser sees only the task assigned to them');
select t.ok(t.count($$select 1 from public.household_tasks where title = 'Send 1099s'$$) = 1, 'and it is theirs');
select t.ok(t.count('select 1 from public.households') = 1, 'adviser sees the household name');
select t.ok(t.count('select 1 from public.household_members') = 2, 'adviser sees only the owner and themselves');
select t.ok(t.count($$select 1 from public.household_members where role in ('adult', 'assistant')$$) = 0, 'adviser does not see other members');
select t.ok(t.count('select 1 from public.household_assets') = 2, 'adviser with the homes toggle sees homes and vehicles');
select t.ok(t.count('select 1 from public.home_maintenance_items') = 1, 'adviser with the homes toggle sees upkeep');
select t.ok(t.count('select 1 from public.shopping_lists') + t.count('select 1 from public.shopping_items') = 0, 'adviser sees no grocery list');
select t.ok(t.count('select 1 from public.household_meal_plans') + t.count('select 1 from public.household_nutrition_prefs') = 0, 'adviser sees no meal plans or nutrition');
select t.ok(t.count('select 1 from public.gs_ai_usage') = 0, 'adviser sees no AI usage');
select t.ok(t.count('select 1 from public.household_invites') = 0, 'adviser sees no invitations');
select t.ok(t.count(format($$select 1 from public.household_notifications where user_id is distinct from %L$$, :V1)) = 0,
            'adviser sees only their own notifications, not the household-wide one');
select t.ok(t.count($$select 1 from public.household_notifications where title = 'For the CPA'$$) = 1, 'adviser sees the one addressed to them');
select t.ok(t.count('select 1 from public.benefits_user_cards') = 0, 'adviser sees no Benefits cards');
reset role;

-- 3. What an adviser can change.
set role authenticated;
select t.login(:V1);
select t.ok(t.changed($$update public.household_tasks set completed_at = now(), status = 'done' where title = 'Send 1099s'$$) = 1,
            'adviser can mark their task done');
select t.ok(t.changed($$update public.household_tasks set completed_at = null, status = 'todo' where title = 'Send 1099s'$$) = 1,
            'and undo it');
select t.fails($$update public.household_tasks set title = 'Changed' where title = 'Send 1099s'$$, '42501', 'adviser cannot rename their task');
select t.fails($$update public.household_tasks set assigned_to = null where title = 'Send 1099s'$$, '42501', 'adviser cannot hand their task back');
select t.ok(t.changed($$update public.household_tasks set completed_at = now() where title = 'Pick up dry cleaning'$$) = 0,
            'adviser cannot complete someone else''s task');
select t.ok(t.changed($$delete from public.household_tasks where title = 'Send 1099s'$$) = 0, 'adviser cannot delete their task');
select t.fails(format($$insert into public.household_tasks (household_id, title) values (%L, 'New')$$, :HA), '42501', 'adviser cannot add tasks');
select t.fails(format($$insert into public.shopping_lists (household_id) values (%L)$$, :HA), '42501', 'adviser cannot add a grocery list');
select t.ok(t.changed($$update public.household_assets set name = 'Changed'$$) = 0, 'adviser cannot change homes');
select t.ok(t.changed(format($$update public.household_members set can_view_homes = false where user_id = %L$$, :V1)) = 0,
            'adviser cannot change their own access');
select t.fails($$insert into public.households (name) values ('Adviser''s own')$$, '42501', 'adviser cannot create a household');
select t.fails($$insert into public.benefits_user_cards (nickname) values ('Adviser card')$$, '42501', 'adviser cannot add a Benefits card');
select t.ok(t.changed($$update public.household_notifications set read_at = now() where title = 'For the CPA'$$) = 1,
            'adviser can mark their notification read');
reset role;

-- 4. The homes toggle and the end date.
set role authenticated;
select t.login(:V2);
select t.ok(t.count('select 1 from public.household_assets') + t.count('select 1 from public.home_maintenance_items') = 0,
            'adviser without the homes toggle sees no homes, vehicles or upkeep');
select t.ok(t.count('select 1 from public.households') = 1, 'access ending today still works today');
select t.login(:V3);
select t.ok(t.count('select 1 from public.household_tasks') = 0, 'adviser whose access ended sees no tasks');
select t.ok(t.count('select 1 from public.households') = 0, 'nor the household');
select t.ok(t.count('select 1 from public.household_assets') = 0, 'nor homes, even with the toggle');
select t.ok(t.count('select 1 from public.household_members') = 1, 'only their own membership row, so the app can say access ended');
select t.ok(t.changed($$update public.household_tasks set completed_at = now()$$) = 0, 'and can change nothing');
reset role;

-- 5. The owner manages advisers; roles can't be switched from the browser.
set role authenticated;
select t.login(:O);
select t.ok(t.changed(format($$update public.household_members set adviser_label = 'Insurance broker', can_view_homes = true,
                               access_until = current_date + 90 where user_id = %L$$, :V2)) = 1,
            'owner can change an adviser''s label, homes toggle and end date');
select t.fails(format($$update public.household_members set role = 'adult' where user_id = %L$$, :V2), '42501',
               'owner cannot turn an adviser into an adult');
select t.fails(format($$update public.household_members set role = 'adviser' where user_id = %L$$, :A), '42501',
               'owner cannot turn an adult into an adviser');
select t.fails(format($$update public.household_members set adviser_label = 'CPA' where user_id = %L$$, :A), '23514',
               'adviser fields are refused on a non-adviser');
select t.fails(format($$insert into public.household_members (household_id, user_id, role) values (%L, %L, 'adviser')$$, :HA, :X), '42501',
               'advisers are added only by invitation');
select t.login(:A);
select t.ok(t.changed(format($$update public.household_members set can_view_homes = false where user_id = %L$$, :V1)) = 0,
            'an adult cannot change an adviser''s access');
reset role;

-- 6. Assigning work to advisers.
set role authenticated;
select t.login(:O);
insert into public.household_tasks (household_id, title, assigned_to) values (:HA, 'Review insurance renewal', :V1);
insert into public.household_tasks (household_id, title, assigned_to) values (:HA, 'After access ended', :V3);
reset role;
select t.ok((select count(*) from public.household_notifications where user_id = :V1 and kind = 'task_assigned'
               and title like '%Review insurance renewal') = 1,
            'assigning a task to an adviser notifies them');
select t.ok((select count(*) from public.household_notifications where user_id = :V3) = 0,
            'an adviser whose access ended is not notified');
set role authenticated;
select t.login(:V1);
select t.ok(t.count('select 1 from public.household_tasks') = 2, 'the adviser now sees both tasks assigned to them');
reset role;

-- 7. Another household is still out of reach.
set role authenticated;
select t.login(:V1);
select t.ok(t.count(format($$select 1 from public.household_tasks where household_id = %L$$, :HX)) = 0, 'adviser sees nothing of another household');
reset role;
