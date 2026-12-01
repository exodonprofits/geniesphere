-- Vendors & staff (0020) and the activity log (0021). Runs after
-- advisers_rls.sql in tests/db/run.sh and reuses its people and households:
-- HA: O owner, A adult, S assistant, V1 adviser with homes, V2 adviser
-- without homes, V3 adviser whose access ended. X owns HX.

\set O  '''a0000000-0000-0000-0000-00000000000a'''
\set A  '''a0000000-0000-0000-0000-0000000000a1'''
\set S  '''a0000000-0000-0000-0000-0000000000a2'''
\set V1 '''a0000000-0000-0000-0000-0000000000b1'''
\set V2 '''a0000000-0000-0000-0000-0000000000b2'''
\set V3 '''a0000000-0000-0000-0000-0000000000b3'''
\set X  '''a0000000-0000-0000-0000-0000000000c1'''
\set HA '''a1000000-0000-0000-0000-000000000001'''
\set HX '''a1000000-0000-0000-0000-000000000002'''

-- advisers_rls.sql turned V2's homes toggle on; this file needs it off.
update public.household_members set can_view_homes = false where user_id = :V2;
-- Start the log from here (fixtures above were written by the superuser).
delete from public.household_activity;

-- ---------------------------------------------------------------------------
-- 1. Who can add and edit vendors.
set role authenticated;
select t.login(:A);
select t.ok(t.changed(format($$insert into public.household_vendors (id, household_id, kind, name, trade, phone, email)
  values ('a5000000-0000-0000-0000-000000000001', %L, 'vendor', 'Joe''s HVAC', 'HVAC', '(630) 555-0142', 'joe@example.com')$$, :HA)) = 1,
  'an adult adds a vendor');
select t.login(:S);
select t.ok(t.changed(format($$insert into public.household_vendors (id, household_id, kind, name, trade, phone)
  values ('a5000000-0000-0000-0000-000000000002', %L, 'staff', 'Maria', 'Housekeeper', '630-555-0199 x12')$$, :HA)) = 1,
  'the assistant adds staff');
select t.ok(t.changed($$update public.household_vendors set company = 'Joe''s Heating & Air' where name = 'Joe''s HVAC'$$) = 1,
  'the assistant edits a vendor');
select t.fails($$update public.household_vendors set active = false where name = 'Maria'$$, '42501',
  'the assistant cannot remove a vendor');
select t.fails($$delete from public.household_vendors$$, '42501', 'no delete permission on vendors');
reset role;

-- 2. Never-store: codes in notes are refused; bad phone and email too.
set role authenticated;
select t.login(:A);
select t.fails(format($$insert into public.household_vendors (household_id, name, notes) values (%L, 'Pool guy', 'Gate code 4821')$$, :HA),
  '23514', 'notes with a gate code are refused');
select t.fails(format($$insert into public.household_vendors (household_id, name, notes) values (%L, 'Alarm co', 'alarm PIN: 9934')$$, :HA),
  '23514', 'notes with an alarm PIN are refused');
select t.fails(format($$insert into public.household_vendors (household_id, name, notes) values (%L, 'Locksmith', 'password=1234')$$, :HA),
  '23514', 'notes with a password are refused');
select t.ok(t.changed(format($$insert into public.household_vendors (household_id, name, notes)
  values (%L, 'Pool guy', 'Comes Tuesdays; uses the side gate. Ask for Rick.')$$, :HA)) = 1,
  'ordinary notes are fine');
select t.fails(format($$insert into public.household_vendors (household_id, name, phone) values (%L, 'Bad phone', 'call me')$$, :HA),
  '23514', 'a phone with no digits is refused');
select t.fails(format($$insert into public.household_vendors (household_id, name, email) values (%L, 'Bad email', 'joe at example')$$, :HA),
  '23514', 'a malformed email is refused');
reset role;

-- 3. Advisers: read only, and only with the homes toggle, while access lasts.
set role authenticated;
select t.login(:V1);
select t.ok(t.count('select 1 from public.household_vendors') = 3, 'adviser with the homes toggle sees vendors and staff');
select t.ok(t.changed($$update public.household_vendors set name = 'Changed'$$) = 0, 'but cannot edit them');
select t.fails(format($$insert into public.household_vendors (household_id, name) values (%L, 'Adviser''s guy')$$, :HA),
  '42501', 'nor add one');
select t.login(:V2);
select t.ok(t.count('select 1 from public.household_vendors') = 0, 'adviser without the homes toggle sees no vendors');
select t.login(:V3);
select t.ok(t.count('select 1 from public.household_vendors') = 0, 'adviser whose access ended sees no vendors');
select t.login(:X);
select t.ok(t.count('select 1 from public.household_vendors') = 0, 'another household sees no vendors');
select t.fails(format($$insert into public.household_vendors (household_id, name) values (%L, 'Sneaky')$$, :HA),
  '42501', 'and cannot add one to this household');
reset role;

-- 4. Upkeep names who does it; same household only; removing the vendor unlinks it.
set role authenticated;
select t.login(:S);
select t.ok(t.changed($$update public.home_maintenance_items set vendor_id = 'a5000000-0000-0000-0000-000000000001' where title = 'Gutters'$$) = 1,
  'the assistant sets who does an upkeep item');
select t.login(:X);
insert into public.household_assets (id, household_id, kind, name) values ('a3000000-0000-0000-0000-000000000009', :HX, 'place', 'X house');
insert into public.home_maintenance_items (id, household_id, asset_id, title, every_days, next_due)
  values ('a6000000-0000-0000-0000-000000000009', :HX, 'a3000000-0000-0000-0000-000000000009', 'X gutters', 180, current_date + 100);
select t.fails($$update public.home_maintenance_items set vendor_id = 'a5000000-0000-0000-0000-000000000001' where title = 'X gutters'$$,
  '23503', 'another household cannot point its upkeep at this household''s vendor');
select t.login(:A);
select t.ok(t.changed($$update public.household_vendors set active = false where name = 'Joe''s HVAC'$$) = 1, 'an adult removes a vendor');
reset role;
select t.ok((select vendor_id from public.home_maintenance_items where title = 'Gutters') is null, 'removing the vendor unlinks its upkeep');

-- ---------------------------------------------------------------------------
-- 5. The activity log records changes, with the right person.
select t.ok((select count(*) from public.household_activity where household_id = :HA and area = 'vendors' and action = 'added') = 3,
  'three vendors added are logged');
select t.ok((select actor_name from public.household_activity where summary like 'added staff “Maria”%') = 'Assistant',
  'the assistant is named as who added staff');
select t.ok((select count(*) from public.household_activity where summary like 'removed vendor “Joe''s HVAC”%' and actor_id = :A) = 1,
  'removing a vendor is logged with the adult');
select t.ok((select count(*) from public.household_activity where summary like 'set Joe''s HVAC to do “Gutters”%') = 1,
  'linking upkeep to a vendor is logged');
select t.ok((select count(*) from public.household_activity where summary like 'cleared who does%') = 0,
  'the automatic unlink is not logged again');
select t.ok((select count(*) from public.household_activity where summary ~ '555|example\.com|Rick') = 0,
  'summaries never contain phone numbers, emails or notes');

set role authenticated;
select t.login(:O);
insert into public.household_tasks (id, household_id, title) values ('a7000000-0000-0000-0000-000000000001', :HA, 'Call the roofer');
update public.household_tasks set assigned_to = :S where id = 'a7000000-0000-0000-0000-000000000001';
select t.login(:S);
update public.household_tasks set completed_at = now(), status = 'done' where id = 'a7000000-0000-0000-0000-000000000001';
update public.household_tasks set completed_at = null, status = 'todo' where id = 'a7000000-0000-0000-0000-000000000001';
select t.login(:O);
delete from public.household_tasks where id = 'a7000000-0000-0000-0000-000000000001';
reset role;
select t.ok((select string_agg(action, ',' order by id) from public.household_activity where ref = 'a7000000-0000-0000-0000-000000000001')
  = 'added,assigned,completed,reopened,removed', 'a task''s life is logged step by step');
select t.ok((select summary from public.household_activity where ref = 'a7000000-0000-0000-0000-000000000001' and action = 'assigned')
  = 'assigned “Call the roofer” to Assistant', 'assignment names who it went to');
select t.ok((select actor_id from public.household_activity where ref = 'a7000000-0000-0000-0000-000000000001' and action = 'completed') = :S,
  'completion names the assistant who did it');

-- Upkeep: setting up a home is one entry; marking done is one entry (its task closing is not logged again).
set role authenticated;
select t.login(:A);
insert into public.household_assets (id, household_id, kind, name) values ('a3000000-0000-0000-0000-000000000003', :HA, 'place', 'City condo');
insert into public.home_maintenance_items (id, household_id, asset_id, title, every_days, next_due) values
  ('a6000000-0000-0000-0000-000000000001', :HA, 'a3000000-0000-0000-0000-000000000003', 'Replace HVAC air filter', 90, current_date + 3),
  ('a6000000-0000-0000-0000-000000000002', :HA, 'a3000000-0000-0000-0000-000000000003', 'Test smoke and CO alarms', 30, current_date + 20),
  ('a6000000-0000-0000-0000-000000000003', :HA, 'a3000000-0000-0000-0000-000000000003', 'Clean dryer vent', 365, current_date + 200);
reset role;
select t.ok((select count(*) from public.household_activity where summary = 'added 3 upkeep items · City condo') = 1,
  'setting up a home with three items is one entry');
select t.ok((select count(*) from public.household_activity where area = 'tasks' and summary like '%Replace HVAC air filter%') = 0,
  'the upkeep task created automatically is not logged separately');
set role authenticated;
select t.login(:S);
update public.home_maintenance_items set last_done = current_date, next_due = current_date + 90 where id = 'a6000000-0000-0000-0000-000000000001';
reset role;
select t.ok((select count(*) from public.household_activity where summary = 'marked done “Replace HVAC air filter” · City condo' and actor_id = :S) = 1,
  'marking upkeep done is logged once, with the assistant');
select t.ok((select count(*) from public.household_activity where area = 'tasks' and summary like '%HVAC air filter%') = 0,
  'its task closing automatically is not logged again');
set role authenticated;
select t.login(:A);
update public.household_assets set active = false where id = 'a3000000-0000-0000-0000-000000000003';
reset role;
select t.ok((select count(*) from public.household_activity where summary = 'stopped tracking home “City condo”') = 1, 'removing a home is logged');
select t.ok((select count(*) from public.household_activity where action = 'upkeep_removed' and summary like '%City condo') = 0,
  'its upkeep stopping with it is not logged item by item');

-- People: owner changes an adviser's access; a joiner by invitation (service role) is the actor.
set role authenticated;
select t.login(:O);
update public.household_members set can_view_homes = false, access_until = date '2027-03-31' where user_id = :V1;
reset role;
select t.ok((select summary from public.household_activity where action = 'access' and ref = :V1)
  = 'changed CPA’s access: no longer views homes and vehicles, ends Mar 31, 2027', 'an adviser access change is spelled out');
insert into auth.users (id, email) values ('a0000000-0000-0000-0000-0000000000d1', 'nanny@example.com');
-- As the invite function would: no signed-in person, not the browser role.
select set_config('request.jwt.claims', '', false);
insert into public.household_invites (id, household_id, email, display_name, role, token_hash, created_by)
  values ('a8000000-0000-0000-0000-000000000001', :HA, 'nanny@example.com', 'Nina', 'assistant', repeat('b', 64), :O);
update public.household_invites set revoked_at = now() where id = 'a8000000-0000-0000-0000-000000000001';
insert into public.household_invites (id, household_id, email, display_name, role, token_hash, created_by)
  values ('a8000000-0000-0000-0000-000000000002', :HA, 'nanny@example.com', 'Nina', 'assistant', repeat('c', 64), :O);
insert into public.household_members (household_id, user_id, role, display_name, email)
  values (:HA, 'a0000000-0000-0000-0000-0000000000d1', 'assistant', 'Nina', 'nanny@example.com');
reset role;
select t.ok((select string_agg(summary, ' | ' order by id) from public.household_activity where area = 'invites')
  = 'invited Nina as an assistant | sent Nina a new invitation', 'resending an invitation is one entry, not revoke plus invite');
select t.ok((select actor_id from public.household_activity where area = 'invites' and summary like 'invited Nina%') = :O,
  'an invitation names the owner who sent it');
select t.ok((select actor_name || ' ' || summary from public.household_activity where action = 'joined')
  = 'Nina joined as an assistant', 'joining names the person who joined');

-- A scheduled job (no signed-in person) shows as GenieSphere.
select set_config('request.jwt.claims', '', false);
insert into public.household_tasks (household_id, title) values (:HA, 'From the daily job');
select t.ok((select actor_id is null and actor_name is null from public.household_activity where summary = 'added task “From the daily job”'),
  'a change with no signed-in person has no actor (GenieSphere)');

-- 6. Who can read the log, and nobody can change it.
set role authenticated;
select t.login(:O);
select t.ok(t.count('select 1 from public.household_activity') > 10, 'the owner reads the log');
select t.login(:A);
select t.ok(t.count(format('select 1 from public.household_activity where household_id = %L', :HA)) > 10, 'an adult reads the log');
select t.fails($$update public.household_activity set summary = 'nothing happened'$$, '42501', 'an adult cannot edit the log');
select t.fails($$delete from public.household_activity$$, '42501', 'an adult cannot delete from the log');
select t.fails(format($$insert into public.household_activity (household_id, area, action, summary) values (%L, 'tasks', 'added', 'fake')$$, :HA),
  '42501', 'nobody can write to the log directly');
select t.fails(format($$select public.gs_log_activity(%L, 'tasks', 'added', 'fake', null)$$, :HA), '42501',
  'nobody can call the log writer directly');
select t.login(:O);
select t.fails($$delete from public.household_activity$$, '42501', 'not even the owner can delete from the log');
select t.login(:S);
select t.ok(t.count('select 1 from public.household_activity') = 0, 'the assistant does not see the log');
select t.login(:V1);
select t.ok(t.count('select 1 from public.household_activity') = 0, 'an adviser does not see the log');
select t.login(:X);
select t.ok(t.count(format('select 1 from public.household_activity where household_id = %L', :HA)) = 0,
  'another household does not see this household''s log');
reset role;

-- 7. Not logged: grocery and Benefits.
set role authenticated;
select t.login(:A);
insert into public.shopping_items (shopping_list_id, household_id, name) values ('a4000000-0000-0000-0000-000000000001', :HA, 'Eggs');
reset role;
select t.ok((select count(*) from public.household_activity where summary like '%Eggs%') = 0, 'grocery changes are not logged');
