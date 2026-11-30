// Unit tests for modules/benefits/benefits-rules.js (spec §7, §10).
// Run: node tests/unit/benefits-rules.test.js
// Money fixtures are synthetic, not issuer terms.
'use strict';
const assert = require('assert');
const R = require('../../modules/benefits/benefits-rules.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok - ' + name); }
  catch (e) { console.error('FAIL - ' + name + '\n  ' + (e && e.message)); process.exitCode = 1; }
}
const P = (start, end) => ({ start, end });

// --- Periods ---------------------------------------------------------------
test('month: December rolls into January of the next year', () => {
  assert.deepStrictEqual(R.periodFor('month', '2026-12-31'), P('2026-12-01', '2027-01-01'));
  assert.deepStrictEqual(R.nextPeriod('month', P('2026-12-01', '2027-01-01')), P('2027-01-01', '2027-02-01'));
});
test('month: short months and leap February use real month ends', () => {
  assert.deepStrictEqual(R.periodFor('month', '2028-02-29'), P('2028-02-01', '2028-03-01'));
  assert.strictEqual(R.lastDay(R.periodFor('month', '2028-02-10')), '2028-02-29');
  assert.strictEqual(R.lastDay(R.periodFor('month', '2027-02-10')), '2027-02-28');
  assert.strictEqual(R.lastDay(R.periodFor('month', '2027-04-30')), '2027-04-30');
});
test('quarter: Q4 to Q1 and mid-quarter dates', () => {
  assert.deepStrictEqual(R.periodFor('quarter', '2026-11-30'), P('2026-10-01', '2027-01-01'));
  assert.deepStrictEqual(R.periodFor('quarter', '2027-01-01'), P('2027-01-01', '2027-04-01'));
  assert.deepStrictEqual(R.periodFor('quarter', '2027-06-30'), P('2027-04-01', '2027-07-01'));
});
test('half-year: Jan–Jun and Jul–Dec', () => {
  assert.deepStrictEqual(R.periodFor('half_year', '2027-06-30'), P('2027-01-01', '2027-07-01'));
  assert.deepStrictEqual(R.periodFor('half_year', '2027-07-01'), P('2027-07-01', '2028-01-01'));
  assert.deepStrictEqual(R.nextPeriod('half_year', P('2027-07-01', '2028-01-01')), P('2028-01-01', '2028-07-01'));
});
test('calendar year', () => {
  assert.deepStrictEqual(R.periodFor('calendar_year', '2027-12-31'), P('2027-01-01', '2028-01-01'));
});
test('card year: before and after the anniversary', () => {
  assert.deepStrictEqual(R.periodFor('card_year', '2027-03-14', '2026-03-15'), P('2026-03-15', '2027-03-15'));
  assert.deepStrictEqual(R.periodFor('card_year', '2027-03-15', '2026-03-15'), P('2027-03-15', '2028-03-15'));
});
test('card year: Feb 29 anniversary becomes Feb 28 in non-leap years', () => {
  assert.deepStrictEqual(R.periodFor('card_year', '2027-03-01', '2024-02-29'), P('2027-02-28', '2028-02-29'));
  assert.deepStrictEqual(R.periodFor('card_year', '2028-02-28', '2024-02-29'), P('2027-02-28', '2028-02-29'));
  assert.deepStrictEqual(R.periodFor('card_year', '2028-02-29', '2024-02-29'), P('2028-02-29', '2029-02-28'));
});
test('card year without an anniversary needs setup, never a guess', () => {
  assert.deepStrictEqual(R.periodFor('card_year', '2027-01-10', null), { setup: 'anniversary' });
});
test('unknown cadence has no period', () => {
  assert.strictEqual(R.periodFor(null, '2027-01-10'), null);
});
test('one-time, per-trip and non-monetary use one open period', () => {
  ['one_time', 'per_trip', 'none'].forEach((c) => {
    const p = R.periodFor(c, '2027-01-10');
    assert.strictEqual(p.open, true);
    assert.strictEqual(R.nextPeriod(c, p), null);
  });
});
test('each transition creates exactly one contiguous next period', () => {
  const cases = [['month', '2027-01-15'], ['quarter', '2027-05-01'], ['half_year', '2027-03-01'],
                 ['calendar_year', '2027-08-08'], ['card_year', '2027-08-08', '2025-09-30']];
  cases.forEach(([c, on, anchor]) => {
    let p = R.periodFor(c, on, anchor);
    for (let i = 0; i < 30; i++) {
      const n = R.nextPeriod(c, p, anchor);
      assert.strictEqual(n.start, p.end, c + ' gap or overlap at ' + p.end);
      assert.ok(n.end > n.start);
      assert.deepStrictEqual(R.periodFor(c, n.start, anchor), n, c + ' not idempotent at ' + n.start);
      p = n;
    }
  });
});
test('invalid dates are rejected', () => {
  assert.throws(() => R.periodFor('month', '2027-02-29'));
  assert.throws(() => R.periodFor('month', '2027-13-01'));
});

// --- Balances (spec §10 synthetic $15 / $5 / pending $4 / reversal) --------
const use = (id, cents, status = 'confirmed', extra = {}) => Object.assign({ id, entry: 'use', status, credited_cents: cents }, extra);
const rev = (id, of, cents) => ({ id, entry: 'reversal', status: 'confirmed', reversal_of: of, credited_cents: cents });

test('$15 monthly with $5 confirmed leaves $10', () => {
  assert.strictEqual(R.balance(1500, [use('u1', 500)]).remaining, 1000);
});
test('pending $4 does not reduce the confirmed balance', () => {
  const b = R.balance(1500, [use('u1', 500), use('u2', 400, 'pending')]);
  assert.strictEqual(b.remaining, 1000);
  assert.strictEqual(b.pending, 400);
});
test('reversing $5 restores $15', () => {
  assert.strictEqual(R.balance(1500, [use('u1', 500), rev('r1', 'u1', 500)]).remaining, 1500);
});
test('cancelled entries do not count', () => {
  assert.strictEqual(R.balance(1500, [use('u1', 500, 'cancelled')]).remaining, 1500);
});
test('unknown allowance gives no remaining amount', () => {
  assert.strictEqual(R.balance(null, [use('u1', 500)]).remaining, null);
});
test('expired credit does not roll over: next period starts at its own allowance', () => {
  // January used $5 of $15; February's balance only sees February's entries.
  assert.strictEqual(R.balance(1500, []).remaining, 1500);
});

// --- Value -----------------------------------------------------------------
test('credits count as savings unless the owner estimates less', () => {
  const r = R.realized('credit', [use('u1', 500), use('u2', 1000, 'confirmed', { realized_value_cents: 600 })]);
  assert.deepStrictEqual(r, { credits: 1500, savings: 1100 });
});
test('non-monetary perks default to zero saving', () => {
  const r = R.realized('access', [use('u1', 1)]);
  assert.deepStrictEqual(r, { credits: 0, savings: 0 });
  assert.deepStrictEqual(R.realized('access', [use('u1', 1, 'confirmed', { realized_value_cents: 4500 })]),
                         { credits: 0, savings: 4500 });
});
test('a reversal removes its credit and its share of the saving; pending is not savings', () => {
  const r = R.realized('credit', [use('u1', 1000, 'confirmed', { realized_value_cents: 800 }), rev('r1', 'u1', 500),
                                  use('u2', 400, 'pending')]);
  assert.deepStrictEqual(r, { credits: 500, savings: 400 });
});
test('net value: fee unknown or window unknown is incomplete', () => {
  assert.deepStrictEqual(R.netValue(null, { start: '2027-01-01', end: '2028-01-01' }, 5000), { complete: false, net: null });
  assert.deepStrictEqual(R.netValue(69500, null, 5000), { complete: false, net: null });
  assert.deepStrictEqual(R.netValue(69500, { start: '2027-01-01', end: '2028-01-01' }, 80000), { complete: true, net: 10500 });
});
test('report windows: card year needs the renewal date; calendar year never mixes', () => {
  assert.strictEqual(R.reportWindow('card_year', '2027-05-01', null), null);
  assert.deepStrictEqual(R.reportWindow('card_year', '2027-05-01', '2026-09-30'),
                         { kind: 'card_year', start: '2026-09-30', end: '2027-09-30' });
  assert.deepStrictEqual(R.reportWindow('calendar_year', '2027-05-01'),
                         { kind: 'calendar_year', start: '2027-01-01', end: '2028-01-01' });
});

// --- Reminders (spec §9) ---------------------------------------------------
const item = (over) => Object.assign({
  key: 'k', title: 'Test credit', card: 'Platinum', kind: 'credit', cadence: 'month',
  period: R.periodFor('month', '2027-01-27'), allowance: 1500, remaining: 1000,
  enrollment: 'enrolled', enrollmentRequired: true, remindersOff: false, archived: false, eligibility: 'eligible'
}, over);

test('monthly credit: reminder 5 days before the last day, not 6', () => {
  assert.strictEqual(R.reminders([item()], [], '2027-01-26').length, 1);   // 5 days to Jan 31
  assert.strictEqual(R.reminders([item()], [], '2027-01-25').length, 0);   // 6 days
  const r = R.reminders([item()], [], '2027-01-31')[0];
  assert.strictEqual(r.type, 'expiring');
  assert.strictEqual(r.daysLeft, 0);
});
test('quarterly and yearly lead times are 15 and 30 days', () => {
  const q = item({ cadence: 'quarter', period: R.periodFor('quarter', '2027-03-01') });
  assert.strictEqual(R.reminders([q], [], '2027-03-16').length, 1);
  assert.strictEqual(R.reminders([q], [], '2027-03-15').length, 0);
  const y = item({ cadence: 'calendar_year', period: R.periodFor('calendar_year', '2027-12-01') });
  assert.strictEqual(R.reminders([y], [], '2027-12-01').length, 1);
  assert.strictEqual(R.reminders([y], [], '2027-11-30').length, 0);
});
test('fully used, opted out, ineligible, not enrolled and archived are suppressed', () => {
  const on = '2027-01-30';
  [{ remaining: 0 }, { remindersOff: true }, { eligibility: 'not_eligible' }, { enrollment: 'not_enrolled' },
   { archived: true }].forEach((o) => assert.strictEqual(R.reminders([item(o)], [], on).length, 0, JSON.stringify(o)));
});
test('unknown terms or enrollment prompt setup, never an expiry claim', () => {
  const on = '2027-01-30';
  [{ allowance: null, remaining: null }, { cadence: null, period: null }, { enrollment: 'unknown' },
   { cadence: 'card_year', period: { setup: 'anniversary' } }].forEach((o) => {
    const r = R.reminders([item(o)], [], on);
    assert.strictEqual(r.length, 1, JSON.stringify(o));
    assert.strictEqual(r[0].type, 'setup', JSON.stringify(o));
  });
});
test('card renewal: 30 days ahead, archived and unknown dates stay quiet', () => {
  const cards = [{ nickname: 'Platinum', renewal_date: '2027-03-01' }, { nickname: 'Old', renewal_date: '2027-03-01', archived: true },
                 { nickname: 'United', renewal_date: null }];
  assert.strictEqual(R.reminders([], cards, '2027-01-30').length, 1);
  assert.strictEqual(R.reminders([], cards, '2027-01-29').length, 0);
});

// --- Catalog versions ------------------------------------------------------
test('current catalog version: newest in effect wins; ended versions drop out', () => {
  const vs = [
    { benefit_key: 'resy', version: 1, effective_from: null, effective_to: '2026-11-30' },
    { benefit_key: 'resy', version: 2, effective_from: '2026-11-30', effective_to: null },
    { benefit_key: 'instacart', version: 2, effective_from: '2026-11-30', effective_to: '2028-01-01' }
  ];
  assert.strictEqual(R.currentVersion(vs, 'resy', '2026-11-29').version, 1);
  assert.strictEqual(R.currentVersion(vs, 'resy', '2026-11-30').version, 2);
  assert.strictEqual(R.currentVersion(vs, 'instacart', '2027-12-31').version, 2);
  assert.strictEqual(R.currentVersion(vs, 'instacart', '2028-01-01'), null);
  assert.strictEqual(R.currentVersion(vs, 'nope', '2027-01-01'), null);
});

test('effective benefits: verified terms count; unverified never do; owner amounts win; custom included', () => {
  const card = { id: 'c1', product_id: 'p1' };
  const versions = [
    { id: 'v1', product_id: 'p1', benefit_key: 'resy', version: 1, effective_to: '2026-11-30', verification: 'unverified', title: 'Resy credit', kind: 'credit', cap_cents: null, cadence: null },
    { id: 'v2', product_id: 'p1', benefit_key: 'resy', version: 2, effective_from: '2026-11-30', verification: 'verified', title: 'Resy credit', kind: 'credit', cap_cents: 10000, cadence: 'quarter' },
    { id: 'v3', product_id: 'p1', benefit_key: 'mystery', version: 1, verification: 'unverified', title: 'Mystery credit', kind: 'credit', cap_cents: null, cadence: null },
    { id: 'v4', product_id: 'p1', benefit_key: 'walmart', version: 2, effective_from: '2026-11-30', verification: 'verified', title: 'Walmart+', kind: 'credit', cap_cents: null, cadence: 'month' },
    { id: 'x1', product_id: 'p2', benefit_key: 'other', version: 1, verification: 'verified', title: 'Other card', kind: 'credit', cap_cents: 500, cadence: 'month' }
  ];
  const rows = [
    { id: 'r1', card_id: 'c1', benefit_key: 'walmart', catalog_version_id: 'v4', cap_cents: 1395, cadence: null, active: true },
    { id: 'r2', card_id: 'c1', benefit_key: 'gym', catalog_version_id: null, title: 'Gym credit', kind: 'credit', cap_cents: 2000, cadence: 'month', active: true },
    { id: 'r3', card_id: 'other-card', benefit_key: 'resy', cap_cents: 1, active: true }
  ];
  const b = Object.fromEntries(R.effectiveBenefits(card, versions, rows, '2026-12-05').map((x) => [x.key, x]));
  assert.deepStrictEqual(Object.keys(b).sort(), ['gym', 'mystery', 'resy', 'walmart']);
  assert.strictEqual(b.resy.cap, 10000); assert.strictEqual(b.resy.capSource, 'issuer'); assert.strictEqual(b.resy.version, 2);
  assert.strictEqual(b.mystery.cap, null); assert.strictEqual(b.mystery.cadence, null); assert.strictEqual(b.mystery.capSource, null);
  assert.strictEqual(b.walmart.cap, 1395); assert.strictEqual(b.walmart.capSource, 'you'); assert.strictEqual(b.walmart.periodSource, 'override');
  assert.strictEqual(b.gym.custom, true); assert.strictEqual(b.gym.cap, 2000);
  // Before v2 took effect, the same card shows the unverified v1 with no amount.
  const early = Object.fromEntries(R.effectiveBenefits(card, versions, [], '2026-11-01').map((x) => [x.key, x]));
  assert.strictEqual(early.resy.cap, null);
});

// --- Money and dates -------------------------------------------------------
test('money is formatted and parsed in integer cents', () => {
  assert.strictEqual(R.formatMoney(123456), '$1,234.56');
  assert.strictEqual(R.formatMoney(5), '$0.05');
  assert.strictEqual(R.formatMoney(-1050), '−$10.50');
  assert.strictEqual(R.parseMoney('$12.5'), 1250);
  assert.strictEqual(R.parseMoney('0.07'), 7);
  assert.strictEqual(R.parseMoney('15'), 1500);
  assert.strictEqual(R.parseMoney('1.234'), null);
  assert.strictEqual(R.parseMoney('abc'), null);
});
test('today() uses the household time zone, not UTC', () => {
  // 2027-01-01 03:00 UTC is still Dec 31 in Chicago.
  assert.strictEqual(R.today(new Date(Date.UTC(2027, 0, 1, 3, 0, 0))), '2026-12-31');
});

// --- Shared reminder input (page and gs-notify) -----------------------------
test('reminderItems + reminders: a credit ending soon, enrollment and renewal rules', () => {
  const versions = [
    { id: 'v1', product_id: 'p', benefit_key: 'resy', version: 2, effective_from: '2026-11-30', title: 'Resy credit', kind: 'credit',
      cap_cents: 10000, cadence: 'quarter', enrollment_required: true, verification: 'verified' },
    { id: 'v2', product_id: 'p', benefit_key: 'uber', version: 2, effective_from: '2026-11-30', title: 'Uber Cash', kind: 'credit',
      cap_cents: 1500, cadence: 'month', enrollment_required: false, verification: 'verified' },
    { id: 'v3', product_id: 'p', benefit_key: 'clear', version: 2, effective_from: '2026-11-30', title: 'CLEAR+', kind: 'credit',
      cap_cents: 21900, cadence: 'calendar_year', enrollment_required: null, verification: 'verified' }
  ];
  const card = { id: 'c1', product_id: 'p', nickname: 'Platinum', renewal_date: '2027-01-10', opened_on: null, archived_at: null };
  const data = {
    versions, rows: [],
    enrollments: [{ card_id: 'c1', benefit_key: 'resy', state: 'enrolled', reminders_off: false }],
    periods: [{ id: 'q', card_id: 'c1', benefit_key: 'resy', period_start: '2026-10-01', period_end: '2027-01-01', allowance_cents: 10000, eligibility: 'unknown' }],
    usage: [{ id: 'u1', period_id: 'q', entry: 'use', credited_cents: 3000, status: 'confirmed' }]
  };
  const on = '2026-12-27';
  const items = R.reminderItems(data, [card], on);
  assert.strictEqual(items.length, 3);
  assert.strictEqual(items.find((i) => i.key === 'resy').remaining, 7000, 'usage counted against the stored period');
  const rem = R.reminders(items, [card], on);
  const types = rem.map((r) => r.type + ':' + (r.key || r.card));
  assert.ok(types.includes('expiring:resy'), 'enrolled credit ending in 4 days: ' + types);
  assert.ok(types.includes('expiring:uber'), 'no enrollment needed: monthly credit ending soon: ' + types);
  assert.ok(types.includes('setup:clear'), 'unknown enrollment asks to check: ' + types);
  assert.ok(types.includes('renewal:Platinum'), 'renewal within 30 days: ' + types);
  assert.strictEqual(rem.find((r) => r.key === 'resy').remaining, 7000);
});
test('reminderItems: reminders off, hidden and archived cards stay quiet', () => {
  const versions = [{ id: 'v', product_id: 'p', benefit_key: 'uber', version: 2, title: 'Uber Cash', kind: 'credit', cap_cents: 1500, cadence: 'month', enrollment_required: false, verification: 'verified' }];
  const card = { id: 'c1', product_id: 'p', nickname: 'Platinum', renewal_date: null, archived_at: null };
  const off = { versions, rows: [], periods: [], usage: [], enrollments: [{ card_id: 'c1', benefit_key: 'uber', state: 'not_required', reminders_off: true }] };
  assert.strictEqual(R.reminders(R.reminderItems(off, [card], '2026-12-28'), [card], '2026-12-28').length, 0);
  const hidden = { versions, periods: [], usage: [], enrollments: [], rows: [{ id: 'r', card_id: 'c1', benefit_key: 'uber', active: false }] };
  assert.strictEqual(R.reminderItems(hidden, [card], '2026-12-28').length, 0);
});
test('gs-notify uses an identical copy of this rules file', () => {
  const fs = require('fs'), path = require('path');
  const a = fs.readFileSync(path.join(__dirname, '../../modules/benefits/benefits-rules.js'), 'utf8');
  const b = fs.readFileSync(path.join(__dirname, '../../supabase/functions/_shared/benefits-rules.js'), 'utf8');
  assert.strictEqual(b, a, 'copy modules/benefits/benefits-rules.js to supabase/functions/_shared/ and redeploy gs-notify');
});

console.log(passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
