-- Family documents (0028): people in Home, documents as renewal items. Runs
-- after finance_genie.sql; uses household HG (G owner, B adult, M assistant).

\set G  '''ab000000-0000-0000-0000-000000000001'''
\set B  '''ab000000-0000-0000-0000-000000000002'''
\set M  '''ab000000-0000-0000-0000-000000000003'''
\set HG '''ab100000-0000-0000-0000-000000000001'''
\set LAN '''ab800000-0000-0000-0000-000000000001'''
\set PP  '''ab800000-0000-0000-0000-000000000002'''
\set DL  '''ab800000-0000-0000-0000-000000000003'''

set role authenticated;
select t.login(:B);
select t.ok(t.changed(format($$insert into public.household_assets (id, household_id, kind, name, description) values (%L, %L, 'person', 'Lan', 'Daughter')$$, :LAN, :HG)) = 1,
  'an adult adds a person');
select t.fails(format($$insert into public.household_assets (household_id, kind, name) values (%L, 'person', ' lan ')$$, :HG), '23505',
  'the same person twice is refused');
select t.fails(format($$insert into public.household_assets (household_id, kind, name, usage) values (%L, 'person', 'Biz', 'business')$$, :HG), '23514',
  'a person is never business');
select t.fails(format($$insert into public.household_assets (household_id, kind, name) values (%L, 'pet', 'Rex')$$, :HG), '23514',
  'other kinds are still refused');
select t.login(:M);
select t.fails(format($$insert into public.household_assets (household_id, kind, name) values (%L, 'person', 'Mo')$$, :HG), '42501',
  'the assistant cannot add people');
reset role;
select t.ok((select count(*) from public.household_activity where household_id = :HG and summary like '%added person “Lan”%') = 1,
  'the activity log says "person"');

-- A passport expiring in 200 days (inside its 270-day lead) and a license in a year.
select set_config('request.jwt.claims', '', false);
insert into public.home_maintenance_items (id, household_id, asset_id, template_key, title, every_days, next_due, is_renewal, lead_days, term_from_renewal)
values (:PP, :HG, :LAN, 'passport', 'Passport', 3650, (now() at time zone 'America/Chicago')::date + 200, true, 270, true),
       (:DL, :HG, :LAN, 'drivers_license', 'Driver’s license', 1460, (now() at time zone 'America/Chicago')::date + 365, true, 60, true);
select t.ok((select count(*) from public.household_tasks where source_ref = 'home:' || :PP and title = 'Passport · Lan' and completed_at is null) = 1,
  'a passport task appears months ahead (lead 270 days)');
select t.ok((select count(*) from public.household_tasks where source_ref = 'home:' || :DL) = 0,
  'the license is not due yet');
select t.fails(format($$update public.home_maintenance_items set lead_days = 301 where id = %L$$, :PP), '23514', 'lead time stays within 300 days');
select t.fails(format($$update public.home_maintenance_items set every_days = 3651 where id = %L$$, :PP), '23514', 'term stays within 10 years');

-- Completing it: the new passport's term runs from today, not from the old expiry.
update public.household_tasks set status = 'done', completed_at = now() where source_ref = 'home:' || :PP and completed_at is null;
select t.ok((select next_due from public.home_maintenance_items where id = :PP) = (now() at time zone 'America/Chicago')::date + 3650,
  'renewing a passport starts a new 10-year term today');
select t.ok((select last_done from public.home_maintenance_items where id = :PP) = (now() at time zone 'America/Chicago')::date,
  'and records the renewal day');
select t.ok((select count(*) from public.household_tasks where source_ref = 'home:' || :PP and completed_at is null) = 0,
  'no new task until the next one comes due');

-- A plate sticker still moves on from its expiry date.
insert into public.home_maintenance_items (household_id, asset_id, title, every_days, next_due, is_renewal, lead_days)
  select :HG, id, 'Registration', 365, (now() at time zone 'America/Chicago')::date + 10, true, 45
    from public.household_assets where household_id = :HG and kind = 'vehicle' and active limit 1;
update public.household_tasks set status = 'done', completed_at = now() where title like 'Registration · %' and household_id = :HG and completed_at is null;
select t.ok((select next_due from public.home_maintenance_items where household_id = :HG and title = 'Registration') = (now() at time zone 'America/Chicago')::date + 375,
  'a sticker renewal still moves on from its expiry date');

-- Removing the person stops tracking their documents.
update public.household_assets set active = false where id = :LAN;
select t.ok((select count(*) from public.home_maintenance_items where asset_id = :LAN and active) = 0, 'removing a person stops their documents');
