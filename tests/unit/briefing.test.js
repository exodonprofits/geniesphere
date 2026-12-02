// Unit tests for the morning briefing rules (ADR-032).
// Run: node tests/unit/briefing.test.js
const assert = require('assert');
const B = require('../../supabase/functions/_shared/briefing.js');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok - ' + name); }

const ME = 'u-me', SPOUSE = 'u-spouse';
const members = [{ user_id: ME, display_name: 'Jimmy' }, { user_id: SPOUSE, display_name: 'Lan' }];
const today = '2026-12-02';
const tasks = [
  { title: 'Change HVAC filter', due_at: '2026-11-30T12:00:00Z', assigned_to: null, source_module: 'home' },
  { title: 'Call the roofer', due_at: '2026-12-01T12:00:00Z', assigned_to: ME },
  { title: 'Pay landscaper', due_at: '2026-12-02T12:00:00Z', assigned_to: ME },
  { title: 'Lan’s errand', due_at: '2026-12-02T12:00:00Z', assigned_to: SPOUSE },
  { title: 'Next week', due_at: '2026-12-09T12:00:00Z', assigned_to: ME },
  { title: 'No date', due_at: null, assigned_to: ME },
  { title: 'Done already', due_at: '2026-11-29T12:00:00Z', assigned_to: ME, completed_at: '2026-11-29T15:00:00Z' }
];

test('overdue and due today: mine and unassigned only, oldest first', () => {
  const b = B.build({ member: { user_id: ME, role: 'owner' }, members, tasks, today });
  assert.deepStrictEqual(b.overdue.map((r) => r.title), ['Change HVAC filter', 'Call the roofer']);
  assert.deepStrictEqual(b.today.map((r) => r.title), ['Pay landscaper']);
  assert.strictEqual(b.overdue[0].due, '2 days overdue');
  assert.strictEqual(b.overdue[1].due, 'Due yesterday');
  assert.strictEqual(b.overdue[0].who, 'Anyone');
  assert.strictEqual(b.overdue[0].source, 'Home Genie');
  assert.strictEqual(b.today[0].who, 'You');
  assert.strictEqual(b.quiet, false);
  assert.strictEqual(b.subject, 'Today: 2 overdue, 1 due today');
});

test('an adviser sees only their own tasks, no dinner, grocery or benefits', () => {
  const b = B.build({ member: { user_id: SPOUSE, role: 'adviser' }, members, tasks, today, dinner: 'Pho', grocery: 4,
    benefits: [{ type: 'renewal', card: 'Platinum', daysLeft: 3 }] });
  assert.deepStrictEqual(b.overdue.concat(b.today).map((r) => r.title), ['Lan’s errand']);
  assert.strictEqual(b.dinner, null);
  assert.strictEqual(b.grocery, 0);
  assert.deepStrictEqual(b.benefits, []);
});

test('quiet day: nothing overdue, due or ending soon means no email', () => {
  const b = B.build({ member: { user_id: ME, role: 'adult' }, members, tasks: [tasks[4], tasks[5]], today, dinner: 'Pho', grocery: 3 });
  assert.strictEqual(b.quiet, true);
  assert.strictEqual(b.dinner, 'Pho');
});

test('benefit reminders alone make it worth sending, worded plainly', () => {
  const b = B.build({ member: { user_id: ME, role: 'owner' }, members, tasks: [], today, money: (c) => '$' + (c / 100).toFixed(2),
    benefits: [{ type: 'expiring', title: 'Uber Cash', card: 'Platinum', daysLeft: 0, remaining: 1500 },
               { type: 'renewal', card: 'United Club', daysLeft: 12 }] });
  assert.strictEqual(b.quiet, false);
  assert.deepStrictEqual(b.benefits, ['$15.00 of Uber Cash on Platinum ends today.',
    'United Club renews in 12 days. Worth keeping? Compare what you saved with the fee.']);
  assert.strictEqual(b.subject, 'Today: 2 benefit reminders');
});

test('suggestions: new ones make it worth sending; old ones alone don\u2019t; only owners and adults', () => {
  const fresh = B.build({ member: { user_id: ME, role: 'owner' }, members, tasks: [], today, suggestions: { total: 3, fresh: 1 } });
  assert.strictEqual(fresh.quiet, false);
  assert.strictEqual(fresh.suggestions, 3);
  assert.strictEqual(fresh.subject, 'Today: 3 suggestions to approve');
  const old = B.build({ member: { user_id: ME, role: 'adult' }, members, tasks: [], today, suggestions: { total: 2, fresh: 0 } });
  assert.strictEqual(old.quiet, true, 'nothing new since yesterday: no email just for them');
  const mixed = B.build({ member: { user_id: ME, role: 'owner' }, members, tasks, today, suggestions: { total: 1, fresh: 1 } });
  assert.strictEqual(mixed.subject, 'Today: 2 overdue, 1 due today, 1 suggestion to approve');
  const assistant = B.build({ member: { user_id: ME, role: 'assistant' }, members, tasks: [], today, suggestions: { total: 3, fresh: 3 } });
  assert.strictEqual(assistant.suggestions, 0);
  assert.strictEqual(assistant.quiet, true);
});

test('long lists are capped with a count of the rest', () => {
  const many = Array.from({ length: 11 }, (_, i) => ({ title: 'T' + i, due_at: '2026-11-20T12:00:00Z', assigned_to: null }));
  const b = B.build({ member: { user_id: ME, role: 'owner' }, members, tasks: many, today });
  assert.strictEqual(b.overdue.length, B.MAX_ROWS);
  assert.strictEqual(b.more, 11 - B.MAX_ROWS);
  assert.strictEqual(b.total, 11);
});

test('tonight’s dinner comes from this week’s plan by weekday', () => {
  assert.strictEqual(B.mondayOf('2026-12-02'), '2026-11-30');
  assert.strictEqual(B.mondayOf('2026-11-30'), '2026-11-30');
  assert.strictEqual(B.mondayOf('2026-12-06'), '2026-11-30');
  const plan = { days: ['Mon', 'Tue', 'Wed'].map((d) => ({ label: d, meals: [{ mealType: 'lunch', title: d + ' lunch' }, { mealType: 'dinner', title: d + ' dinner' }] })) };
  assert.strictEqual(B.dinnerFrom(plan, '2026-12-02'), 'Wed dinner');
  assert.strictEqual(B.dinnerFrom(plan, '2026-12-06'), null, 'no Sunday in the plan');
  assert.strictEqual(B.dinnerFrom(null, '2026-12-02'), null);
});

console.log(passed + ' passed');
