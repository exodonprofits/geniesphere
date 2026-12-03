-- Car insurance renewal mission (0029). Runs after family_documents.sql; uses
-- household HG (G owner, B adult, M assistant).

\set G  '''ab000000-0000-0000-0000-000000000001'''
\set B  '''ab000000-0000-0000-0000-000000000002'''
\set M  '''ab000000-0000-0000-0000-000000000003'''
\set HG '''ab100000-0000-0000-0000-000000000001'''
\set V1 '''ab900000-0000-0000-0000-000000000001'''
\set V2 '''ab900000-0000-0000-0000-000000000002'''
\set I1 '''ab900000-0000-0000-0000-000000000011'''
\set I2 '''ab900000-0000-0000-0000-000000000012'''
\set I3 '''ab900000-0000-0000-0000-000000000013'''

reset role;
select set_config('request.jwt.claims', '', false);
-- Make room under the 8-suggestion cap.
update public.household_suggestions set status = 'dismissed' where household_id = :HG and status = 'pending';
insert into public.household_assets (id, household_id, kind, name, description) values
  (:V1, :HG, 'vehicle', 'Mission Odyssey', '2020 Honda Odyssey'), (:V2, :HG, 'vehicle', 'Mission Tesla', '2023 Model Y');
-- Two cars on one policy renewing in 30 days; a third item renewing in 90 days.
insert into public.home_maintenance_items (id, household_id, asset_id, template_key, title, every_days, next_due, is_renewal, lead_days) values
  (:I1, :HG, :V1, 'insurance', 'Insurance renewal', 182, (now() at time zone 'America/Chicago')::date + 30, true, 30),
  (:I2, :HG, :V2, 'insurance', 'Insurance renewal', 182, (now() at time zone 'America/Chicago')::date + 30, true, 30),
  (:I3, :HG, :V2, null, 'Umbrella insurance', 365, (now() at time zone 'America/Chicago')::date + 90, true, 30);

select t.ok(public.gs_missions_scan(:HG) = 1, 'one suggestion for two cars renewing on the same day');
select t.ok((select payload->'vehicles' = '["Mission Odyssey", "Mission Tesla"]'::jsonb and agent = 'insurance' and for_user_id is null
               from public.household_suggestions where kind = 'insurance.start_mission' and household_id = :HG),
  'it names both cars and is household-wide');
select t.ok(public.gs_missions_scan(:HG) = 0, 'a second run adds nothing');

set role authenticated;
select t.login(:M);
select t.ok(t.count('select 1 from public.household_suggestions where kind = ''insurance.start_mission''') = 0, 'the assistant does not see it');
select t.fails(format($$select public.gs_mission_start((select id from public.household_suggestions where kind = 'insurance.start_mission' and household_id = %L))$$, :HG),
  '42501', 'nor can start it');
select t.login(:B);
select t.ok((select public.gs_mission_start(id) is not null from public.household_suggestions where kind = 'insurance.start_mission' and household_id = :HG),
  'an adult starts the mission');
select t.ok((select count(*) from public.household_missions where household_id = :HG and status = 'active' and cardinality(item_ids) = 2) = 1,
  'the mission covers both cars');
select t.ok((select status from public.household_suggestions where kind = 'insurance.start_mission' and household_id = :HG) = 'approved',
  'the suggestion is approved');
select t.ok(t.changed(format($$update public.household_missions set data = data || '{"packet":{"insurer":"State Farm"}}' where household_id = %L$$, :HG)) = 1,
  'an adult saves the quote packet');
select t.fails(format($$update public.household_missions set data = data || '{"packet":{"notes":"policy 123456789"}}' where household_id = %L$$, :HG),
  '23514', 'a 9-digit number (policy, license, SSN) is refused');
select t.fails(format($$update public.household_missions set status = 'done' where household_id = %L$$, :HG),
  '42501', 'status changes only through the functions');
select t.fails(format($$insert into public.household_missions (household_id, kind, due_date) values (%L, 'insurance.auto_renewal', current_date)$$, :HG),
  '42501', 'missions start only from a suggestion');
select t.login(:M);
select t.ok(t.count('select 1 from public.household_missions') = 0, 'the assistant does not see missions');
select t.ok(t.changed('update public.household_missions set data = ''{}''') = 0, 'nor change them');
select t.login(:B);
select t.fails(format($$select public.gs_mission_close((select id from public.household_missions where household_id = %L), '{"insurer":"Geico","termDays":90}')$$, :HG),
  '22023', 'the term must be 6 or 12 months');
select t.ok((select public.gs_mission_close(id, '{"insurer":"Geico","termDays":365,"premiumCents":184000}') from public.household_missions where household_id = :HG),
  'finishing records the choice');
reset role;
select t.ok((select count(*) from public.home_maintenance_items where id in (:I1, :I2)
               and every_days = 365 and next_due = (now() at time zone 'America/Chicago')::date + 30 + 365) = 2,
  'both cars renew 12 months from the old renewal date');
select t.ok((select next_due from public.home_maintenance_items where id = :I3) = (now() at time zone 'America/Chicago')::date + 90,
  'other renewals are untouched');
select t.ok((select data->'decision'->>'insurer' = 'Geico' and status = 'done' from public.household_missions where household_id = :HG),
  'the mission is done with Geico');
select t.ok((select count(*) from public.household_activity where household_id = :HG and summary like 'finished the car insurance renewal: “Geico”%') = 1,
  'the activity log records it');
select t.ok(public.gs_missions_scan(:HG) = 0, 'no new mission for the renewed policy');
-- A renewal changed another way resolves a pending suggestion.
update public.home_maintenance_items set next_due = (now() at time zone 'America/Chicago')::date + 20 where id = :I3;
select t.ok(public.gs_missions_scan(:HG) = 1, 'the umbrella policy (title says insurance) gets its own suggestion');
update public.home_maintenance_items set next_due = next_due + 365 where id = :I3;
select public.gs_missions_scan(:HG);
select t.ok((select status from public.household_suggestions where household_id = :HG and kind = 'insurance.start_mission' and payload->>'itemIds' like '%' || :I3 || '%') = 'resolved',
  'renewed another way: the suggestion resolves');
