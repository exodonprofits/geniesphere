-- Benefits (0013): RLS and guard tests on local Postgres. Run via tests/db/run.sh.
--
-- People: A owns the cards (owner of household H1), B is A's spouse (adult in
-- H1, nothing shared), C is the house manager (assistant in H1), D owns
-- another household (H2). Money fixtures are synthetic (spec §10), not
-- issuer terms.

-- Test helpers (security invoker: they run as whoever calls them).
create schema t;
grant usage on schema t to anon, authenticated;

create function t.ok(cond boolean, what text) returns void language plpgsql as $$
begin
  if cond is not true then raise exception 'FAIL: %', what; end if;
  raise notice 'ok - %', what;
end $$;

create function t.count(q text) returns bigint language plpgsql as $$
declare n bigint;
begin execute 'select count(*) from (' || q || ') x' into n; return n; end $$;

-- Runs a statement that must fail with the given SQLSTATE.
create function t.fails(q text, state text, what text) returns void language plpgsql as $$
begin
  begin
    execute q;
  exception when others then
    if sqlstate = state then raise notice 'ok - % (%)', what, sqlstate; return; end if;
    raise exception 'FAIL: % — expected %, got % (%)', what, state, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL: % — statement succeeded, expected %', what, state;
end $$;

-- Rows changed by an update/delete (0 when RLS hides the target).
create function t.changed(q text) returns bigint language plpgsql as $$
declare n bigint;
begin execute q; get diagnostics n = row_count; return n; end $$;

grant execute on all functions in schema t to anon, authenticated;

create function t.login(uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, false)
$$;
grant execute on function t.login(uuid) to authenticated;

-- Remaining allowance as the person asking sees it (security_invoker keeps RLS).
create view t.remaining with (security_invoker = true) as
  select p.id, p.allowance_cents - coalesce(sum(case when u.entry = 'use' then u.credited_cents else -u.credited_cents end)
                                            filter (where u.status = 'confirmed'), 0) as remaining
    from public.benefits_periods p left join public.benefits_usage u on u.period_id = p.id
   group by p.id;
grant select on t.remaining to authenticated;

-- Fixture people and households (as superuser).
insert into auth.users (id) values
  ('aaaaaaaa-0000-0000-0000-000000000001'),
  ('bbbbbbbb-0000-0000-0000-000000000002'),
  ('cccccccc-0000-0000-0000-000000000003'),
  ('dddddddd-0000-0000-0000-000000000004');
insert into public.households (id, name) values
  ('11111111-0000-0000-0000-000000000001', 'H1'),
  ('22222222-0000-0000-0000-000000000002', 'H2');
insert into public.household_members (household_id, user_id, role) values
  ('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'owner'),
  ('11111111-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'adult'),
  ('11111111-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-000000000003', 'assistant'),
  ('22222222-0000-0000-0000-000000000002', 'dddddddd-0000-0000-0000-000000000004', 'owner');

\set A '''aaaaaaaa-0000-0000-0000-000000000001'''
\set B '''bbbbbbbb-0000-0000-0000-000000000002'''
\set C '''cccccccc-0000-0000-0000-000000000003'''
\set D '''dddddddd-0000-0000-0000-000000000004'''
\set H1 '''11111111-0000-0000-0000-000000000001'''
\set H2 '''22222222-0000-0000-0000-000000000002'''

-- ---------------------------------------------------------------------------
-- 1. Catalog: readable by any signed-in person, writable by nobody.
set role authenticated;
select t.login(:A);
select t.ok(t.count('select 1 from public.benefits_card_catalog') = 2, 'catalog has the 2 initial products');
select t.ok(t.count($$select 1 from public.benefits_catalog_versions where version = 1 and benefit_key not in ('instacart_credit', 'avis_travel_credit')$$) = 20,
            'catalog has 20 candidate benefits (v1 from 0013)');
select t.ok(t.count($$select 1 from public.benefits_catalog_versions where version = 1 and benefit_key not in ('instacart_credit', 'avis_travel_credit') and (verification <> 'unverified' or cap_cents is not null or cadence is not null)$$) = 0,
            'every seeded v1 term is unverified, with no amount and no cadence');
select t.ok(t.count($$select 1 from public.benefits_catalog_versions where version = 2 and verification = 'verified'
                      and source_url like 'https://%' and verified_on = date '2026-11-30'$$) = 23,
            '0014 adds 23 verified v2 terms, each with its official source and date');
select t.ok(t.count($$select 1 from public.benefits_catalog_versions v1 where version = 1 and verification = 'unverified' and effective_to is null$$) = 0,
            'every v1 term was superseded by a v2 version (kept as history)');
select t.ok(t.count($$select 1 from public.benefits_catalog_versions where version = 3 and enrollment_required = false
                      and verification = 'verified' and source_url like 'https://%'$$) = 5,
            '0017 adds 5 verified v3 terms that need no enrollment');
select t.ok(t.count($$select 1 from public.benefits_catalog_versions v2 where version = 2 and enrollment_required is null
                      and not exists (select 1 from public.benefits_catalog_versions v3 where v3.version = 3
                                      and v3.product_id = v2.product_id and v3.benefit_key = v2.benefit_key)$$) = 0,
            'no current catalog term is left with unknown enrollment');
select t.ok(t.count($$select 1 from public.benefits_catalog_versions v join public.benefits_card_catalog c on c.id = v.product_id
                      where c.product_key = 'chase_united_club_business_us' and v.verification = 'verified' and v.kind = 'credit'
                        and ((v.benefit_key = 'instacart_credit' and v.cap_cents = 2000 and v.cadence = 'month'
                              and v.enrollment_required and v.effective_to = date '2028-01-01')
                          or (v.benefit_key = 'avis_travel_credit' and v.cap_cents = 10000 and v.cadence = 'card_year'
                              and not v.enrollment_required))$$) = 2,
            '0018 adds the Instacart ($20 a month, ends 2027) and Avis/Budget ($100 a card year) credits');
select t.fails($$insert into public.benefits_card_catalog (product_key, issuer, display_name) values ('fake_card', 'X', 'Fake')$$,
               '42501', 'a user cannot add a catalog product');
select t.fails($$update public.benefits_catalog_versions set cap_cents = 100$$, '42501', 'a user cannot edit catalog terms');
reset role;

-- 2. Cards: owner creates; household context must be the owner's own.
set role authenticated;
select t.login(:A);
insert into public.benefits_user_cards (household_id, product_id, nickname, annual_fee_cents, renewal_date)
  select :H1, id, 'Platinum', null, null from public.benefits_card_catalog where product_key = 'amex_platinum_us'
  returning id as card_a \gset
insert into public.benefits_user_cards (product_id, nickname, usage, business_label)
  select id, 'United Club', 'business', 'Victoria Nails' from public.benefits_card_catalog
   where product_key = 'chase_united_club_business_us';
select t.ok(t.count('select 1 from public.benefits_user_cards') = 2, 'owner sees both cards');
select t.ok(t.count('select 1 from public.benefits_user_cards where annual_fee_cents is null and renewal_date is null') = 2,
            'unknown fee and renewal stay unknown (null), never guessed');
select t.fails(format($$insert into public.benefits_user_cards (household_id, nickname) values (%L, 'X')$$, :H2),
               '42501', 'a card cannot be attached to someone else''s household');
select t.fails($$insert into public.benefits_user_cards (nickname) values ('4111 1111 1111 1111')$$,
               '23514', 'a card number in the nickname is rejected');
select t.fails($$insert into public.benefits_user_cards (nickname, usage, business_label) values ('X', 'personal', 'Acme')$$,
               '23514', 'a business label needs a business card');
select t.fails(format($$update public.benefits_user_cards set owner_user_id = %L where id = %L$$, :D, :'card_a'),
               '42501', 'owner cannot be changed');
select t.fails(format($$delete from public.benefits_user_cards where id = %L$$, :'card_a'),
               '42501', 'cards are archived, not deleted');
reset role;

-- 3. Nobody else sees or touches A's records: spouse, assistant, other household.
select set_config('t.card_a', :'card_a', false);

set role authenticated;
select t.login(:B);
select t.ok(t.count('select 1 from public.benefits_user_cards') = 0, 'unshared spouse sees no cards');
select t.ok(t.changed(format($$update public.benefits_user_cards set nickname = 'x' where id = %L$$, current_setting('t.card_a'))) = 0,
            'unshared spouse cannot edit the card');
select t.fails(format($$insert into public.benefits_user_cards (owner_user_id, nickname) values (%L, 'x')$$, :A),
               '42501', 'spouse cannot create a card owned by A');
select t.login(:C);
select t.ok(t.count('select 1 from public.benefits_user_cards') = 0, 'assistant sees no cards');
select t.login(:D);
select t.ok(t.count('select 1 from public.benefits_user_cards') = 0, 'other household sees no cards');
reset role;

set role anon;
select t.fails('select 1 from public.benefits_user_cards', '42501', 'anonymous visitors cannot read cards');
select t.fails('select 1 from public.benefits_card_catalog', '42501', 'anonymous visitors cannot read the catalog');
reset role;

-- 4. Custom benefit, enrollment and one monthly period (synthetic $15).
set role authenticated;
select t.login(:A);
insert into public.benefits_card_benefits (card_id, benefit_key, title, kind, cap_cents, cadence)
  values (:'card_a', 'test_monthly', 'Test monthly credit', 'credit', 1500, 'month');
select t.fails(format($$insert into public.benefits_card_benefits (card_id, benefit_key) values (%L, 'no_title')$$, :'card_a'),
               '23514', 'a custom benefit needs a title and kind');
insert into public.benefits_enrollments (card_id, benefit_key, state) values (:'card_a', 'test_monthly', 'enrolled');
select t.fails(format($$insert into public.benefits_enrollments (card_id, benefit_key) values (%L, 'test_monthly')$$, :'card_a'),
               '23505', 'one enrollment row per benefit');

insert into public.benefits_periods (card_id, benefit_key, period_start, period_end, allowance_cents, source)
  values (:'card_a', 'test_monthly', '2027-01-01', '2027-02-01', 1500, 'custom')
  returning id as period_jan \gset
insert into public.benefits_periods (card_id, benefit_key, period_start, period_end, allowance_cents, source)
  values (:'card_a', 'test_monthly', '2027-01-01', '2027-02-01', 1500, 'custom')
  on conflict (card_id, benefit_key, period_start) do nothing;
select t.ok(t.count('select 1 from public.benefits_periods') = 1, 'creating the same period twice keeps exactly one');
select t.fails(format($$update public.benefits_periods set allowance_cents = 9999 where id = %L$$, :'period_jan'),
               '42501', 'a period allowance cannot be rewritten');
select t.ok(t.changed(format($$update public.benefits_periods set eligibility = 'eligible' where id = %L$$, :'period_jan')) = 1,
            'period eligibility can be set');
select t.fails(format($$insert into public.benefits_periods (card_id, benefit_key, period_start, period_end, source)
                       values (%L, 'bad', '2027-02-01', '2027-01-01', 'custom')$$, :'card_a'),
               '23514', 'a period must end after it starts');

-- 5. Usage: $5 confirmed leaves $10; pending $4 does not count; reversal restores $15.
insert into public.benefits_usage (period_id, card_id, used_on, credited_cents, status, idempotency_key)
  values (:'period_jan', :'card_a', '2027-01-10', 500, 'confirmed', 'key-use-0001')
  returning id as use5 \gset
insert into public.benefits_usage (period_id, card_id, used_on, credited_cents, status, idempotency_key)
  values (:'period_jan', :'card_a', '2027-01-12', 400, 'pending', 'key-pend-0001')
  returning id as pend4 \gset
select t.ok((select remaining from t.remaining where id = :'period_jan') = 1000, '$5 confirmed of $15 leaves $10');
select t.ok((select remaining from t.remaining where id = :'period_jan') = 1000, 'pending $4 does not reduce the confirmed balance');

select t.fails(format($$insert into public.benefits_usage (period_id, card_id, used_on, credited_cents, idempotency_key)
                       values (%L, %L, '2027-01-10', 500, 'key-use-0001')$$, :'period_jan', :'card_a'),
               '23505', 'a duplicate submission (same idempotency key) is refused');
select t.fails(format($$insert into public.benefits_usage (period_id, card_id, used_on, credited_cents, idempotency_key)
                       values (%L, %L, '2027-01-20', 1100, 'key-over-001')$$, :'period_jan', :'card_a'),
               '23514', 'an over-cap entry is rejected, not truncated');
select t.fails(format($$insert into public.benefits_usage (period_id, card_id, used_on, credited_cents, idempotency_key)
                       values (%L, %L, '2027-02-01', 100, 'key-late-001')$$, :'period_jan', :'card_a'),
               '23514', 'a use dated outside the period is rejected (end is exclusive)');
select t.fails(format($$update public.benefits_usage set credited_cents = 100 where id = %L$$, :'use5'),
               '42501', 'a logged amount cannot be edited');
select t.fails(format($$update public.benefits_usage set status = 'cancelled' where id = %L$$, :'use5'),
               '42501', 'a confirmed entry cannot be cancelled (reverse it instead)');
select t.fails(format($$delete from public.benefits_usage where id = %L$$, :'use5'),
               '42501', 'usage history cannot be deleted');

insert into public.benefits_usage (period_id, card_id, entry, reversal_of, used_on, credited_cents, idempotency_key)
  values (:'period_jan', :'card_a', 'reversal', :'use5', '2027-02-03', 500, 'key-rev-0001');
select t.ok((select remaining from t.remaining where id = :'period_jan') = 1500, 'reversing $5 restores $15 (refund may post after the period)');
select t.fails(format($$insert into public.benefits_usage (period_id, card_id, entry, reversal_of, used_on, credited_cents, idempotency_key)
                       values (%L, %L, 'reversal', %L, '2027-01-15', 1, 'key-rev-0002')$$, :'period_jan', :'card_a', :'use5'),
               '23514', 'a reversal cannot exceed the original');
select t.fails(format($$insert into public.benefits_usage (period_id, card_id, entry, reversal_of, used_on, credited_cents, idempotency_key)
                       values (%L, %L, 'reversal', %L, '2027-01-15', 100, 'key-rev-0003')$$, :'period_jan', :'card_a', :'pend4'),
               '23514', 'a pending entry cannot be reversed');

select t.ok(t.changed(format($$update public.benefits_usage set status = 'confirmed' where id = %L$$, :'pend4')) = 1,
            'a pending entry can be confirmed when the credit posts');
select t.ok((select remaining from t.remaining where id = :'period_jan') = 1100, 'confirmed $4 now counts ($11 left)');
insert into public.benefits_usage (period_id, card_id, used_on, credited_cents, status, idempotency_key)
  values (:'period_jan', :'card_a', '2027-01-25', 1200, 'pending', 'key-pend-0002')
  returning id as pend12 \gset
select t.fails(format($$update public.benefits_usage set status = 'confirmed' where id = %L$$, :'pend12'),
               '23514', 'confirming a pending entry is also held to the cap');
select t.ok(t.changed(format($$update public.benefits_usage set status = 'cancelled' where id = %L$$, :'pend12')) = 1,
            'a pending entry can be cancelled');
reset role;

-- 6. Other people cannot reach A's periods or usage, even with the ids.
set role authenticated;
select t.login(:B);
select t.ok(t.count('select 1 from public.benefits_periods') + t.count('select 1 from public.benefits_usage')
            + t.count('select 1 from public.benefits_card_benefits') + t.count('select 1 from public.benefits_enrollments') = 0,
            'spouse sees no benefits, enrollments, periods or usage');
select t.fails(format($$insert into public.benefits_usage (period_id, card_id, owner_user_id, used_on, credited_cents, idempotency_key)
                       values (%L, %L, %L, '2027-01-11', 100, 'key-spouse-1')$$, :'period_jan', :'card_a', :A),
               '42501', 'spouse cannot log usage on A''s card');
select t.fails(format($$insert into public.benefits_usage (period_id, card_id, used_on, credited_cents, idempotency_key)
                       values (%L, %L, '2027-01-11', 100, 'key-spouse-2')$$, :'period_jan', :'card_a'),
               '42501', 'spouse cannot attach usage to A''s period under their own name (period not visible)');
select t.login(:C);
select t.ok(t.changed(format($$update public.benefits_enrollments set reminders_off = true where card_id = %L$$, :'card_a')) = 0,
            'assistant cannot change A''s enrollments');
reset role;

-- 7. Archiving keeps history.
set role authenticated;
select t.login(:A);
select t.ok(t.changed(format($$update public.benefits_user_cards set archived_at = now() where id = %L$$, :'card_a')) = 1,
            'owner can archive a card');
select t.ok(t.count(format($$select 1 from public.benefits_usage where card_id = %L$$, :'card_a')) = 4,
            'archived card keeps its usage history');
reset role;

-- 8. Members only (0016): an account with no household (e.g. a Voyage Genie
-- user sharing this project's auth) cannot create a household or a card.
insert into auth.users (id) values ('eeeeeeee-0000-0000-0000-000000000005');
\set E '''eeeeeeee-0000-0000-0000-000000000005'''
set role authenticated;
select t.login(:E);
select t.fails($$insert into public.households (name) values ('Outsider')$$,
               '42501', 'an account outside every household cannot create a household');
select t.fails($$insert into public.benefits_user_cards (nickname) values ('Outsider card')$$,
               '42501', 'an account outside every household cannot add a card');
select t.login(:A);
select t.ok(t.changed($$insert into public.households (name) values ('A second home')$$) = 1,
            'a household member can still create a household');
select t.ok(t.changed($$insert into public.benefits_user_cards (nickname) values ('Another card')$$) = 1,
            'a household member can still add a card');
reset role;
