// Genie Home actions in gs-ai-gateway (ADR-044): validation of proposals.
// Run: NODE_PATH=$(npm root -g) node tests/unit/genie-home.test.js   (needs the typescript package)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const file = path.join(__dirname, '../../supabase/functions/gs-ai-gateway/index.ts');
const src = fs.readFileSync(file, 'utf8').replace(/^import .*$/m, 'const createClient = null;');
const js = ts.transpileModule(src, { compilerOptions: { target: 99, module: 1 } }).outputText
  + '\nmodule.exports = { cleanGenieAnswer };';
globalThis.Deno = { serve() {}, env: { get() { return ''; } } };
const mod = { exports: {} };
new Function('module', 'exports', 'require', js)(mod, mod.exports, require);
const { cleanGenieAnswer } = mod.exports;
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('✓ ' + name); };

const ctx = (lastUser) => ({
  today: '2026-12-03', members: [{ userId: 'u1', name: 'Jimmy' }], tasks: [], groceryNames: new Set(), routineTitles: new Set(), text: '',
  assets: [{ ref: 'H1', id: 'a-home', kind: 'place', name: 'Main house' }, { ref: 'H2', id: 'a-car', kind: 'vehicle', name: 'F-150' },
    { ref: 'H3', id: 'a-lan', kind: 'person', name: 'Lan' }],
  upkeep: [{ ref: 'U1', id: 'i-oil', title: 'Oil change', assetId: 'a-car', due: '2026-12-20', renewal: false },
    { ref: 'U2', id: 'i-reg', title: 'Registration / plate sticker', assetId: 'a-car', due: '2027-01-31', renewal: true }],
  vendorNames: new Set(['mike hvac']), lastUser: lastUser || ''
});
const run = (ps, lastUser) => cleanGenieAnswer({ reply: 'ok', proposals: ps }, ctx(lastUser));

ok('add a vehicle; a duplicate name (any case/spacing) is dropped', () => {
  const out = run([{ type: 'home.asset.add', kind: 'vehicle', name: 'Model Y', description: '2024 Tesla Model Y', business: true },
    { type: 'home.asset.add', kind: 'vehicle', name: 'f 150' }]);
  assert.deepStrictEqual(out.proposals, [{ type: 'home.asset.add', kind: 'vehicle', name: 'Model Y', description: '2024 Tesla Model Y', business: true }]);
  assert.deepStrictEqual(out.dropped, ['home.asset.add:duplicate']);
});
ok('"home" maps to place; descriptions only for vehicles', () => {
  assert.deepStrictEqual(run([{ type: 'home.asset.add', kind: 'home', name: 'Lake house', description: 'blue', business: true }]).proposals,
    [{ type: 'home.asset.add', kind: 'place', name: 'Lake house', description: null, business: false }]);
});
ok('a VIN-like description is refused', () => {
  assert.deepStrictEqual(run([{ type: 'home.asset.add', kind: 'vehicle', name: 'Van', description: '5YJ3E1EA7KF317000' }]).dropped, ['home.asset.add:number']);
});
ok('a passport needs the expiry date; the catalog title is used', () => {
  const out = run([{ type: 'home.item.add', asset: 'H3', key: 'passport', expires: null },
    { type: 'home.item.add', asset: 'Lan', key: 'passport', title: 'ignored', expires: '2031-04-02' }]);
  assert.deepStrictEqual(out.dropped, ['home.item.add:document']);
  assert.deepStrictEqual(out.proposals, [{ type: 'home.item.add', assetId: 'a-lan', assetName: 'Lan', assetKind: 'person', key: 'passport', title: 'Passport',
    everyDays: null, renewal: true, expires: '2031-04-02', lastDone: null }]);
});
ok('upkeep on a home proposed in the same reply', () => {
  const out = run([{ type: 'home.asset.add', kind: 'home', name: 'Lake house' },
    { type: 'home.item.add', asset: 'Lake house', key: 'gutters', lastDone: '2026-10-01' }]);
  assert.strictEqual(out.proposals.length, 2);
  assert.deepStrictEqual(out.proposals[1], { type: 'home.item.add', assetId: null, assetName: 'Lake house', assetKind: 'place', key: 'gutters',
    title: 'Clean gutters', everyDays: null, renewal: false, expires: null, lastDone: '2026-10-01' });
});
ok('custom upkeep: title and clamped frequency; existing upkeep and unknown assets dropped', () => {
  const out = run([{ type: 'home.item.add', asset: 'H1', key: 'not_a_key', title: 'Clean the pool filter', everyDays: 2 },
    { type: 'home.item.add', asset: 'H2', key: 'oil_change' }, { type: 'home.item.add', asset: 'H9', key: 'gutters' }]);
  assert.deepStrictEqual(out.proposals.map(p => [p.title, p.everyDays, p.key]), [['Clean the pool filter', 7, null]]);
  assert.deepStrictEqual(out.dropped, ['home.item.add:duplicate', 'home.item.add:asset']);
});
ok('a vehicle key on a person is not accepted as a document', () => {
  assert.deepStrictEqual(run([{ type: 'home.item.add', asset: 'H3', key: 'oil_change', expires: '2027-01-01' }]).dropped, ['home.item.add:document']);
});
ok('mark done by ref, once', () => {
  const out = run([{ type: 'home.item.done', ref: 'u2' }, { type: 'home.item.done', ref: 'U2' }, { type: 'home.item.done', ref: 'U7' }]);
  assert.deepStrictEqual(out.proposals, [{ type: 'home.item.done', itemId: 'i-reg', title: 'Registration / plate sticker', assetName: 'F-150', renewal: true }]);
  assert.deepStrictEqual(out.dropped, ['home.item.done:duplicate', 'home.item.done:unknown']);
});
ok('vendor: phone and email kept only when the person typed them', () => {
  const said = 'Add our plumber Joe Ruiz, 630-555-0142, joe@ruizplumbing.com';
  const out = run([{ type: 'vendor.add', kind: 'vendor', name: 'Joe Ruiz', trade: 'Plumber', phone: '(630) 555-0142', email: 'Joe@RuizPlumbing.com' }], said);
  assert.deepStrictEqual(out.proposals[0], { type: 'vendor.add', kind: 'vendor', name: 'Joe Ruiz', trade: 'Plumber', company: null, phone: '(630) 555-0142', email: 'joe@ruizplumbing.com' });
  const made = run([{ type: 'vendor.add', name: 'Ann', phone: '312-555-0199', email: 'ann@x.com' }], 'add Ann the housekeeper');
  assert.strictEqual(made.proposals[0].phone, null);
  assert.strictEqual(made.proposals[0].email, null);
});
ok('vendor: an existing name is dropped', () => {
  assert.deepStrictEqual(run([{ type: 'vendor.add', name: 'Mike  HVAC' }]).dropped, ['vendor.add:duplicate']);
});
ok('without home context (old callers) home actions drop safely', () => {
  const out = cleanGenieAnswer({ reply: 'ok', proposals: [{ type: 'home.item.done', ref: 'U1' }, { type: 'home.item.add', asset: 'H1', key: 'gutters' }] },
    { today: '2026-12-03', members: [], tasks: [], groceryNames: new Set(), routineTitles: new Set(), text: '' });
  assert.deepStrictEqual(out.dropped, ['home.item.done:unknown', 'home.item.add:asset']);
});
console.log(n + ' passed');
