// Genie routine.add validation in gs-ai-gateway (ADR-035, ADR-037).
// Run: NODE_PATH=$(npm root -g) node tests/unit/genie-routines.test.js   (needs the typescript package)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const file = path.join(__dirname, '../../supabase/functions/gs-ai-gateway/index.ts');
const src = fs.readFileSync(file, 'utf8').replace(/^import .*$/m, 'const createClient = null;');
const js = ts.transpileModule(src, { compilerOptions: { target: 99, module: 1 } }).outputText
  + '\nmodule.exports = { cleanGenieAnswer, genieContext };';
globalThis.Deno = { serve() {}, env: { get() { return ''; } } };
const mod = { exports: {} };
new Function('module', 'exports', 'require', js)(mod, mod.exports, require);
const { cleanGenieAnswer, genieContext } = mod.exports;
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('✓ ' + name); };

const ctx = () => ({ today: '2026-12-01', members: [{ userId: 'u1', name: 'Jimmy' }], tasks: [], groceryNames: new Set(), routineTitles: new Set(['trash out']), text: '' });
const one = (p) => cleanGenieAnswer({ reply: 'ok', proposals: [p] }, ctx());

ok('weekly: day names normalised, deduped, sorted; member matched; label built', () => {
  assert.deepStrictEqual(one({ type: 'routine.add', title: 'Bins out', kind: 'weekly', weekdays: ['Friday', 'tue', 'Tue', 9], assignee: 'jimmy' }).proposals,
    [{ type: 'routine.add', title: 'Bins out', kind: 'weekly', weekdays: [2, 5], monthDay: null, assignee: 'Jimmy', schedule: 'Every Tue and Fri' }]);
});
ok('an existing routine title is not proposed again', () => {
  assert.deepStrictEqual(one({ type: 'routine.add', title: 'Trash  out!', kind: 'daily' }).dropped, ['routine.add:duplicate']);
});
ok('unknown kind and empty weekdays are dropped', () => {
  assert.deepStrictEqual(one({ type: 'routine.add', title: 'X', kind: 'yearly' }).dropped, ['routine.add:invalid']);
  assert.deepStrictEqual(one({ type: 'routine.add', title: 'Mow', kind: 'biweekly', weekdays: [] }).dropped, ['routine.add:days']);
});
ok('monthly: the 29th-31st become the last day; bad day dropped', () => {
  assert.strictEqual(one({ type: 'routine.add', title: 'Filters', kind: 'monthly', monthDay: 31 }).proposals[0].schedule, 'Monthly on the last day');
  assert.strictEqual(one({ type: 'routine.add', title: 'Filters', kind: 'monthly', monthDay: 15 }).proposals[0].monthDay, 15);
  assert.deepStrictEqual(one({ type: 'routine.add', title: 'Filters', kind: 'monthly', monthDay: 'soon' }).dropped, ['routine.add:day']);
});
ok('daily ignores stray weekdays/monthDay; unknown assignee becomes anyone', () => {
  const p = one({ type: 'routine.add', title: 'Water', kind: 'daily', weekdays: [1], monthDay: 3, assignee: 'The gardener' }).proposals[0];
  assert.deepStrictEqual([p.weekdays, p.monthDay, p.assignee, p.schedule], [null, null, null, 'Every day']);
});

(async () => {
  const rows = {
    household_members: [{ user_id: 'u1', display_name: 'Jimmy' }],
    household_routines: [
      { title: 'Trash out', kind: 'weekly', weekdays: [2, 5], month_day: null, next_due: '2026-12-01', assigned_to: 'u1' },
      { title: 'Filters', kind: 'monthly', weekdays: null, month_day: 0, next_due: '2026-12-31', assigned_to: null },
    ],
  };
  const q = (t) => { const o = { then(r) { r({ data: rows[t] || [], error: null }); } }; for (const k of ['select', 'eq', 'is', 'order', 'limit', 'gte', 'in']) o[k] = () => o; return o; };
  const c = await genieContext({ from: q }, 'h', '2026-12-01');
  ok('context lists routines with schedule, who and next due', () => {
    assert.ok(c.text.includes('- Trash out | Every Tue and Fri | Jimmy | 2026-12-01'));
    assert.ok(c.text.includes('- Filters | Monthly on the last day | anyone | 2026-12-31'));
    assert.deepStrictEqual([...c.routineTitles], ['trash out', 'filters']);
  });
  console.log(n + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
