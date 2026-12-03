-- Chat or browse start view (0030). Runs after stores_setup.sql, where the
-- adult A already has a prefs row (setup checklist hidden) in HA.

\set O  '''a0000000-0000-0000-0000-00000000000a'''
\set A  '''a0000000-0000-0000-0000-0000000000a1'''
\set S  '''a0000000-0000-0000-0000-0000000000a2'''
\set HA '''a1000000-0000-0000-0000-000000000001'''

set role authenticated;
select t.login(:A);
select t.ok(t.changed(format($$insert into public.household_member_prefs (household_id, start_view) values (%L, 'chat')
  on conflict (household_id, user_id) do update set start_view = excluded.start_view$$, :HA)) = 1, 'an adult chooses chat');
select t.ok((select start_view from public.household_member_prefs) = 'chat', 'it is saved');
select t.ok((select setup_hidden_at from public.household_member_prefs) is not null, 'their hidden setup checklist stays hidden');
select t.fails($$update public.household_member_prefs set start_view = 'kiosk'$$, '23514', 'only chat or browse');
select t.login(:S);
select t.ok(t.changed(format($$insert into public.household_member_prefs (household_id, start_view) values (%L, 'browse')$$, :HA)) = 1,
  'the assistant chooses browse for themselves');
select t.login(:O);
select t.ok(t.changed($$update public.household_member_prefs set start_view = 'browse'$$) = 0, 'the owner can''t change anyone else''s');
select t.login(:A);
select t.ok((select start_view from public.household_member_prefs) = 'chat', 'the adult''s choice is unchanged');
reset role;
