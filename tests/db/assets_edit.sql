-- Edit homes and vehicles; no duplicate names (0026). Runs after agents.sql;
-- uses its household HG (G owner, B adult, M assistant).

\set G  '''ab000000-0000-0000-0000-000000000001'''
\set B  '''ab000000-0000-0000-0000-000000000002'''
\set M  '''ab000000-0000-0000-0000-000000000003'''
\set HG '''ab100000-0000-0000-0000-000000000001'''
\set CAR '''ab600000-0000-0000-0000-000000000001'''

reset role;
select set_config('request.jwt.claims', '', false);
-- An old duplicate from before 0026 (written past the trigger, as production has).
alter table public.household_assets disable trigger household_assets_unique_name;
insert into public.household_assets (household_id, kind, name) values (:HG, 'place', 'Main House'), (:HG, 'place', 'main house');
alter table public.household_assets enable trigger household_assets_unique_name;

set role authenticated;
select t.login(:B);
insert into public.household_assets (id, household_id, kind, name, usage) values (:CAR, :HG, 'vehicle', 'F-150', 'personal');
select t.fails(format($$insert into public.household_assets (household_id, kind, name) values (%L, 'vehicle', 'f150')$$, :HG), '23505',
  'the same vehicle again (any case, spaces or dashes) is refused');
select t.fails(format($$insert into public.household_assets (household_id, kind, name) values (%L, 'vehicle', ' F 150 ')$$, :HG), '23505',
  'with spaces too');
select t.ok(t.changed(format($$insert into public.household_assets (household_id, kind, name) values (%L, 'place', 'F-150')$$, :HG)) = 1,
  'a home may share a vehicle''s name');
select t.ok(t.changed(format($$insert into public.household_assets (household_id, kind, name) values (%L, 'vehicle', 'F-150 (Lan''s)')$$, :HG)) = 1,
  'a second one with something to tell them apart is fine');
select t.fails(format($$update public.household_assets set name = 'F-150' where name = 'F-150 (Lan''s)' and household_id = %L$$, :HG), '23505',
  'renaming onto another''s name is refused');
select t.ok(t.changed(format($$update public.household_assets set description = 'Garage' where household_id = %L and name = 'Main House'$$, :HG)) = 1,
  'an old duplicate can still be edited (details)');
select t.ok(t.changed(format($$update public.household_assets set name = 'Lake house' where household_id = %L and name = 'main house'$$, :HG)) = 1,
  'and renamed apart');
select t.ok(t.changed(format($$update public.household_assets set active = false where id = %L$$, :CAR)) = 1, 'removing works');
select t.ok(t.changed(format($$insert into public.household_assets (household_id, kind, name) values (%L, 'vehicle', 'F-150')$$, :HG)) = 1,
  'a removed one doesn''t block adding it again');
select t.fails(format($$update public.household_assets set active = true where id = %L$$, :CAR), '23505',
  'but bringing the old one back would make two');
select t.login(:M);
select t.ok(t.changed(format($$update public.household_assets set name = 'Renamed' where household_id = %L$$, :HG)) = 0,
  'the assistant cannot rename homes or vehicles');
reset role;

-- Renaming renames its open upkeep tasks.
select set_config('request.jwt.claims', '', false);
insert into public.home_maintenance_items (household_id, asset_id, title, every_days, next_due)
  select :HG, id, 'Oil change', 90, (now() at time zone 'America/Chicago')::date + 2
    from public.household_assets where household_id = :HG and kind = 'vehicle' and name = 'F-150' and active;
select t.ok((select count(*) from public.household_tasks where household_id = :HG and title = 'Oil change · F-150' and completed_at is null) = 1,
  'the upkeep task carries the vehicle''s name');
update public.household_assets set name = 'Work truck' where household_id = :HG and kind = 'vehicle' and name = 'F-150' and active;
select t.ok((select count(*) from public.household_tasks where household_id = :HG and title = 'Oil change · Work truck' and completed_at is null) = 1,
  'renaming the vehicle renames its open task');
select t.ok(public.gs_asset_key('  Main-House ') = 'mainhouse' and public.gs_asset_key('F 150') = public.gs_asset_key('f-150'),
  'names compare without case, spaces or punctuation');
