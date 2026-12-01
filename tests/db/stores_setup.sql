-- Grocery stores and setup-checklist preference (0023). Runs after
-- briefing.sql and reuses HA (O owner, A adult, S assistant, V1 adviser), X/HX.

\set O  '''a0000000-0000-0000-0000-00000000000a'''
\set A  '''a0000000-0000-0000-0000-0000000000a1'''
\set S  '''a0000000-0000-0000-0000-0000000000a2'''
\set V1 '''a0000000-0000-0000-0000-0000000000b1'''
\set X  '''a0000000-0000-0000-0000-0000000000c1'''
\set HA '''a1000000-0000-0000-0000-000000000001'''
\set HX '''a1000000-0000-0000-0000-000000000002'''
\set L  '''a4000000-0000-0000-0000-000000000001'''

-- 1. Who manages stores.
set role authenticated;
select t.login(:S);
select t.ok(t.changed(format($$insert into public.household_stores (id, household_id, name, note)
  values ('a9000000-0000-0000-0000-000000000001', %L, 'Costco', 'Randall Rd')$$, :HA)) = 1, 'the assistant adds a store');
select t.login(:A);
select t.ok(t.changed(format($$insert into public.household_stores (id, household_id, name)
  values ('a9000000-0000-0000-0000-000000000002', %L, 'Jewel-Osco')$$, :HA)) = 1, 'an adult adds a store');
select t.fails(format($$insert into public.household_stores (household_id, name) values (%L, 'costco ')$$, :HA), '23505',
  'the same store can''t be added twice');
select t.fails($$delete from public.household_stores$$, '42501', 'stores are never deleted from the browser');
select t.login(:V1);
select t.ok(t.count('select 1 from public.household_stores') = 0, 'an adviser sees no stores');
select t.fails(format($$insert into public.household_stores (household_id, name) values (%L, 'Adviser mart')$$, :HA), '42501', 'nor adds one');
select t.login(:X);
select t.ok(t.count(format('select 1 from public.household_stores where household_id = %L', :HA)) = 0, 'another household sees no stores');
reset role;

-- 2. Items name a store, same household only; the store is remembered.
set role authenticated;
select t.login(:S);
insert into public.shopping_items (shopping_list_id, household_id, name, store_id)
  values (:L, :HA, 'Paper towels', 'a9000000-0000-0000-0000-000000000001');
select t.ok((select store_id from public.shopping_items where name = 'Paper towels') = 'a9000000-0000-0000-0000-000000000001',
  'an item can be for a store');
delete from public.shopping_items where name = 'Paper towels';
insert into public.shopping_items (shopping_list_id, household_id, name) values (:L, :HA, '  paper   TOWELS ');
select t.ok((select store_id from public.shopping_items where name = '  paper   TOWELS ') = 'a9000000-0000-0000-0000-000000000001',
  'added again (even after clearing), it goes back under the same store');
update public.shopping_items set store_id = null where name = '  paper   TOWELS ';
delete from public.shopping_items where name = '  paper   TOWELS ';
insert into public.shopping_items (shopping_list_id, household_id, name) values (:L, :HA, 'Paper towels');
select t.ok((select store_id from public.shopping_items where name = 'Paper towels') is null, 'choosing "Any store" forgets it');
update public.shopping_items set store_id = 'a9000000-0000-0000-0000-000000000002' where name = 'Paper towels';
select t.fails('select 1 from public.household_item_stores', '42501', 'the browser cannot read the store memory');
select t.fails($$insert into public.household_item_stores (household_id, name_key, store_id) values (gen_random_uuid(), 'x', gen_random_uuid())$$,
  '42501', 'nor write it');
select t.login(:X);
insert into public.shopping_lists (id, household_id) values ('a4000000-0000-0000-0000-000000000009', :HX);
select t.fails($$insert into public.shopping_items (shopping_list_id, household_id, name, store_id)
  values ('a4000000-0000-0000-0000-000000000009', 'a1000000-0000-0000-0000-000000000002', 'Eggs', 'a9000000-0000-0000-0000-000000000001')$$,
  '23503', 'another household cannot use this household''s store');
reset role;

-- 3. Removing a store returns its items to "Any store" and forgets it.
set role authenticated;
select t.login(:S);
select t.ok(t.changed($$update public.household_stores set active = false where name = 'Jewel-Osco'$$) = 1, 'the assistant removes a store');
select t.ok((select store_id from public.shopping_items where name = 'Paper towels') is null, 'its items go back to Any store');
insert into public.shopping_items (shopping_list_id, household_id, name) values (:L, :HA, 'paper towels');
select t.ok((select store_id from public.shopping_items where name = 'paper towels') is null, 'and it is not remembered any more');
select t.ok(t.changed(format($$insert into public.household_stores (household_id, name) values (%L, 'Jewel-Osco')$$, :HA)) = 1,
  'a removed store''s name can be used again');
reset role;

-- 4. Hiding the setup checklist: own row only.
set role authenticated;
select t.login(:A);
select t.ok(t.changed(format($$insert into public.household_member_prefs (household_id, setup_hidden_at) values (%L, now())$$, :HA)) = 1,
  'an adult hides their setup checklist');
select t.ok((select user_id from public.household_member_prefs) = :A, 'the row is theirs');
select t.fails(format($$insert into public.household_member_prefs (household_id, user_id, setup_hidden_at) values (%L, %L, now())$$, :HA, :O),
  '42501', 'nobody hides it for someone else');
select t.login(:O);
select t.ok(t.count('select 1 from public.household_member_prefs') = 0, 'the owner doesn''t see the adult''s choice');
select t.login(:X);
select t.fails(format($$insert into public.household_member_prefs (household_id, setup_hidden_at) values (%L, now())$$, :HA),
  '42501', 'someone outside the household has no row there');
reset role;
