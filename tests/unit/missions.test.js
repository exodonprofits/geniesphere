// Mission helpers (core/agents/missions.js, ADR-043).
// Run: node tests/unit/missions.test.js
const assert = require('assert');
const M = require('../../core/agents/missions.js');
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('✓ ' + name); };

ok('document numbers are refused, ordinary notes are not', () => {
  for (const bad of ['Policy 12345678', 'license A123-4567-8901', 'VIN 1HGCM82633A004352', '4111 1111 1111 1111', 'policy 123 456 789'])
    assert.ok(M.checkText(bad), bad);
  for (const good of ['Same coverage as now', 'Liability 250/500/100, $1,000 deductible', 'Teen driver starts in March 2027', 'renews 2027-01-15', ''])
    assert.strictEqual(M.checkText(good), null, good);
});
ok('yearly cost from a 6- or 12-month premium', () => {
  assert.strictEqual(M.annualCents(92000, 182), 184000);
  assert.strictEqual(M.annualCents(184000, 365), 184000);
  assert.strictEqual(M.annualCents(null, 182), null);
});
ok('quotes compare by yearly cost, cheapest flagged, saving against today', () => {
  const c = M.compare({ premiumCents: 110000, termDays: 182 }, [
    { vendorId: 'a', name: 'Joe', quote: { insurer: 'Geico', premiumCents: 190000, termDays: 365 } },
    { vendorId: 'b', name: 'Ann', quote: { insurer: 'Progressive', premiumCents: 90000, termDays: 182 } },
    { vendorId: 'c', name: 'Sam' }
  ]);
  assert.strictEqual(c.current, 220000);
  assert.deepStrictEqual(c.rows.map(r => [r.insurer, r.annual, r.saving, !!r.lowest]), [['Progressive', 180000, 40000, true], ['Geico', 190000, 30000, false]]);
  assert.strictEqual(M.compare({}, c.rows.length ? [{ quote: { premiumCents: 1, termDays: 365 } }] : []).rows[0].saving, null);
});
ok('a follow-up is offered once, 3 days after sending, until a quote arrives', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  assert.ok(M.needsFollowUp({ sentAt: '2026-12-07T09:00:00Z' }, now));
  assert.ok(!M.needsFollowUp({ sentAt: '2026-12-08T09:00:00Z' }, now));
  assert.ok(!M.needsFollowUp({ sentAt: '2026-12-01T09:00:00Z', followedUpAt: '2026-12-05T00:00:00Z' }, now));
  assert.ok(!M.needsFollowUp({ sentAt: '2026-12-01T09:00:00Z', quote: { premiumCents: 1 } }, now));
  assert.ok(!M.needsFollowUp({}, now));
});
ok('progress reads like a to-do', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  assert.deepStrictEqual(M.progress({ status: 'active', data: {} }, now), { step: 1, text: 'Next: check the quote packet' });
  assert.strictEqual(M.progress({ status: 'active', data: { packet: { savedAt: 'x' }, requests: [] } }, now).text, 'Next: pick up to 3 agents');
  const p = M.progress({ status: 'active', data: { packet: { savedAt: 'x' }, requests: [
    { name: 'Joe', sentAt: '2026-12-06T00:00:00Z' }, { name: 'Ann', sentAt: '2026-12-09T00:00:00Z', quote: { premiumCents: 1 } }, { name: 'Sam' }] } }, now);
  assert.deepStrictEqual(p, { step: 3, text: '2 of 3 sent · 1 quote in · follow up with Joe' });
  assert.strictEqual(M.progress({ status: 'done', data: {} }).step, 4);
});
ok('the template request has the facts and no numbers', () => {
  const t = M.requestTemplate({ vendorName: 'Joe Smith', due: '2027-01-15', sender: 'Jimmy Nguyen',
    vehicles: ['2020 Honda Odyssey', '2023 Model Y'], packet: { insurer: 'State Farm', termDays: 182, drivers: ['Jimmy', 'Lan'], coverage: '' } });
  assert.match(t.subject, /^Auto insurance quote before January 15$/);
  assert.match(t.body, /^Hi Joe,/);
  assert.match(t.body, /renews on January 15, 2027 \(currently with State Farm\)/);
  assert.match(t.body, /Vehicles: 2020 Honda Odyssey and 2023 Model Y\./);
  assert.match(t.body, /Drivers: Jimmy and Lan\./);
  assert.match(t.body, /Coverage: the same coverage as now\./);
  assert.match(t.body, /\n\nJimmy$/);
  assert.strictEqual(M.checkText(t.body), null);
  assert.match(M.followUpTemplate({ vendorName: 'Joe', due: '2027-01-15', sender: 'Jimmy' }).body, /renews on January 15, 2027/);
});
ok('money and mail links', () => {
  assert.strictEqual(M.parseMoney('1,840'), 184000);
  assert.strictEqual(M.parseMoney('$920.50'), 92050);
  assert.strictEqual(M.parseMoney('abc'), null);
  assert.strictEqual(M.formatMoney(184000), '$1,840');
  assert.strictEqual(M.formatMoney(92050), '$920.50');
  assert.strictEqual(M.mailtoHref('a@b.co', 'Hi there', 'x&y'), 'mailto:a%40b.co?subject=Hi%20there&body=x%26y');
});
console.log(n + ' passed');
