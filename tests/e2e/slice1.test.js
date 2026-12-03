const { chromium } = require('playwright');
const assert = require('assert');
const path = require('path');
const BASE = 'http://127.0.0.1:8765';
const FAKE = path.join(__dirname, 'fake-supabase.js');
const OUT = process.env.E2E_OUT || require('os').tmpdir();

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const errors = [];
  page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  await page.route('**/shared/vendor/supabase.min.js', r => r.fulfill({ path: FAKE, contentType: 'application/javascript' }));
  // Keep the run offline and deterministic: the Inter webfont is cosmetic.
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, r => r.fulfill({ body: '', contentType: 'text/css' }));
  const step = (s) => console.log('✓ ' + s);
  // Fixed local time (a Wednesday) so the Nutrition week logic is deterministic.
  await page.clock.setFixedTime(new Date(2026, 10, 11, 12, 0, 0));

  // 1. Signed out → dashboard redirects to login with next
  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForURL(/\/core\/auth\/login\.html\?next=/);
  assert.ok(page.url().includes('next=%2Fcore%2Fdashboard%2Findex.html'), page.url());
  step('signed-out dashboard redirects to login with next=' + new URL(page.url()).searchParams.get('next'));

  // 2. Wrong password
  await page.fill('#email', 'jimmy@example.com');
  await page.fill('#password', 'nope');
  await page.click('#submit');
  await page.waitForFunction(() => document.querySelector('#status').classList.contains('gs-error'));
  assert.match(await page.textContent('#status'), /Invalid login credentials/);
  step('wrong password shows error and stays on login');

  // 3. Correct password → back to dashboard
  await page.fill('#password', 'pw');
  await page.click('#submit');
  await page.waitForURL(BASE + '/core/dashboard/index.html');
  await page.waitForFunction(() => document.querySelector('#household-name').textContent.length > 0);
  assert.strictEqual(await page.textContent('#household-name'), 'Lake House');
  assert.match(await page.textContent('#greeting'), /^Good (morning|afternoon|evening)$/);
  assert.strictEqual(await page.isVisible('#switcher-wrap'), true);
  await page.waitForSelector('#tasks li');
  assert.match(await page.textContent('#tasks'), /^No open tasks\./);
  assert.strictEqual(await page.evaluate(() => window.__createClientCalls), 1);
  const [url, key] = await page.evaluate(() => window.__createClientArgs);
  assert.strictEqual(url, 'https://nxgtefbqizvihwikqnaw.supabase.co');
  assert.ok(key.startsWith('eyJ'));
  step('login returns to dashboard; default household = first by name; one client from app-config values');

  // First-run setup checklist (ADR-034): a new household starts at step 1.
  await page.waitForSelector('#setup:not([hidden]) .gs-setup-step');
  assert.strictEqual(await page.textContent('#setup-count'), '0 of 6');
  assert.strictEqual(await page.textContent('.gs-setup-step.is-next .gs-item-title'), 'Add a home or vehicle');
  assert.strictEqual(await page.getAttribute('.gs-setup-step.is-next a', 'href'), '/modules/home/index.html#asset-panel');
  step('setup checklist: a new household shows 0 of 6, starting with homes and vehicles');

  // 4. Switch household → persists, shows open tasks only
  await page.selectOption('#switcher', 'h1');
  await page.waitForFunction(() => document.querySelector('#household-name').textContent === 'Nguyen Home');
  await page.waitForFunction(() => document.querySelector('#tasks li') && !/No open/.test(document.querySelector('#tasks').textContent));
  const tasks = await page.$$eval('#tasks li', lis => lis.map(li => li.textContent));
  assert.deepStrictEqual(tasks.length, 1);
  assert.match(tasks[0], /Change HVAC filter/);
  const ctx = await page.evaluate(() => JSON.parse(localStorage.getItem('fake-sb-db')).user_household_context);
  assert.deepStrictEqual(ctx.map(c => [c.user_id, c.household_id]), [['u1', 'h1']]);
  await page.screenshot({ path: path.join(OUT, 'dashboard.png'), fullPage: true });
  step('household switch saved to user_household_context; done tasks hidden');

  // 5. Grocery
  await page.click('a.gs-module[href="/modules/grocery/index.html"]');
  await page.waitForURL(BASE + '/modules/grocery/index.html');
  await page.waitForFunction(() => document.querySelector('#household-name').textContent === 'Nguyen Home');
  await page.waitForSelector('#items li');
  assert.strictEqual(await page.textContent('#items'), 'The list is empty.');
  const add = async (n, q) => { await page.fill('#item-name', n); await page.fill('#item-qty', q || ''); await page.click('#add-form button'); await page.waitForFunction(x => document.querySelector('#items').textContent.includes(x), n); };
  await add('Milk', '1 gal'); await add('Eggs', '12'); await add('Bread');
  assert.strictEqual(await page.textContent('#summary'), '3 to get · 0 checked');
  await page.check('input[aria-label="Got Milk"]');
  await page.waitForFunction(() => document.querySelector('#summary').textContent === '2 to get · 1 checked');
  const order = await page.$$eval('#items li .gs-grow', els => els.map(e => [e.textContent, e.classList.contains('gs-done')]));
  assert.deepStrictEqual(order, [['Eggs', false], ['Bread', false], ['Milk', true]]);
  assert.strictEqual(await page.isVisible('#clear-checked'), true);
  // empty name is not added
  await page.fill('#item-name', '   '); await page.click('#add-form button');
  assert.strictEqual((await page.$$('#items li')).length, 3);
  // XSS-ish name renders as text
  await add('<img src=x onerror=alert(1)>');
  assert.strictEqual(await page.$$eval('#items img', i => i.length), 0);
  await page.screenshot({ path: path.join(OUT, 'grocery.png'), fullPage: true });
  await page.click('#clear-checked');
  await page.waitForFunction(() => !document.querySelector('#items').textContent.includes('Milk'));
  await page.click('button[aria-label="Remove Eggs"]');
  await page.waitForFunction(() => !document.querySelector('#items').textContent.includes('Eggs'));
  const db = await page.evaluate(() => JSON.parse(localStorage.getItem('fake-sb-db')));
  assert.strictEqual(db.shopping_lists.length, 1);
  assert.strictEqual(db.shopping_lists[0].household_id, 'h1');
  assert.ok(db.shopping_items.every(i => i.household_id === 'h1' && i.shopping_list_id === db.shopping_lists[0].id));
  step('grocery: one list created per household; add/check/order/clear/remove work; markup in names stays text');

  // 6. Reload keeps the same list
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#items').textContent.includes('Bread'));
  assert.strictEqual((await page.evaluate(() => JSON.parse(localStorage.getItem('fake-sb-db')).shopping_lists.length)), 1);
  step('reload reuses the existing list');

  // 6a. Stores (0023, ADR-033): one trip per store; remembered stores.
  const addStore = async (n, note) => { await page.fill('#store-name', n); await page.fill('#store-note', note || ''); await page.click('#store-add');
    await page.waitForFunction(x => document.querySelector('#status').textContent.startsWith(x + ' added'), n); };
  await addStore('Costco', 'Randall Rd'); await addStore('Jewel-Osco');
  await page.fill('#store-name', 'costco'); await page.click('#store-add');
  await page.waitForFunction(() => /already on your list/.test(document.querySelector('#status').textContent));
  await page.fill('#store-name', '');
  assert.strictEqual(await page.isVisible('#item-store'), true, 'items can be added to a store');
  await page.fill('#item-name', 'Paper towels'); await page.selectOption('#item-store', { label: 'Costco' }); await page.click('#add-form button');
  await page.waitForFunction(() => document.querySelector('#items').textContent.includes('Paper towels'));
  const heads = await page.$$eval('#items .gs-store-head', els => els.map(e => e.textContent));
  assert.deepStrictEqual(heads, ['Costco · Randall Rd · 1 to get', 'Any store · 2 to get'], 'grouped by store: ' + heads.join(' | '));
  await page.click('#store-filter button:has-text("Costco")');
  await page.waitForFunction(() => document.querySelector('#list-title').textContent === 'Costco');
  assert.deepStrictEqual(await page.$$eval('#items .gs-grocery-item .gs-grow', els => els.map(e => e.textContent)), ['Paper towels'], 'Costco trip shows only Costco items');
  assert.match(await page.textContent('#summary'), /Randall Rd/);
  await page.click('#store-filter button:has-text("All")');
  await page.selectOption('select[aria-label="Store for Bread"]', { label: 'Jewel-Osco' });
  await page.waitForFunction(() => /Bread: Jewel-Osco from now on/.test(document.querySelector('#status').textContent));
  await page.click('button[aria-label="Remove Paper towels"]');
  await page.waitForFunction(() => !document.querySelector('#items').textContent.includes('Paper towels'));
  await page.fill('#item-name', 'paper towels'); await page.click('#add-form button');
  await page.waitForFunction(() => /under Costco, where it went last time/.test(document.querySelector('#status').textContent));
  page.once('dialog', d => d.accept());
  await page.click('button[aria-label="Remove Jewel-Osco"]');
  await page.waitForFunction(() => /Jewel-Osco removed/.test(document.querySelector('#status').textContent));
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().shopping_items.find(i => i.name === 'Bread').store_id), null, 'removed store\'s items go to Any store');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Grocery with stores fits a phone');
  await page.screenshot({ path: path.join(OUT, 'grocery-stores-phone.png'), fullPage: true });
  await page.setViewportSize({ width: 1100, height: 800 });
  step('stores: duplicate refused; grouped by store; one trip per chip; store remembered after clearing; removing a store keeps its items');

  // 6b. Nutrition: preferences -> plan through the AI gateway -> saved -> grocery
  await page.goto(BASE + '/modules/nutrition/index.html');
  await page.waitForSelector('#prefs-panel:not([hidden])');
  await page.waitForFunction(() => /10 of 10 plans left today/.test(document.querySelector('#usage').textContent));
  assert.strictEqual(await page.getAttribute('#week-switch [data-week="this"]', 'aria-pressed'), 'true', 'midweek defaults to this week');
  assert.match(await page.textContent('#generate'), /Plan the week of Nov 9/);
  assert.strictEqual(await page.isVisible('#edit-prefs'), false, '"Change preferences" hidden while editing');
  await page.fill('#p-people', '4');
  await page.check('#p-cuisine input[value="Vietnamese"]');
  await page.check('#p-allergies input[value="shellfish"]');
  await page.click('#generate');
  await page.waitForSelector('#plan-view:not([hidden])');
  assert.strictEqual((await page.$$('#day-tabs .gs-day-tab')).length, 7);
  assert.strictEqual(await page.textContent('#day-tabs [aria-selected="true"]'), 'Wed 11', 'opens on today');
  assert.strictEqual((await page.$$('#meals .gs-meal')).length, 3);
  assert.strictEqual(await page.textContent('#grocery-title'), '5 items for the week');
  await page.click('#day-tabs [aria-label="Friday"]');
  await page.waitForFunction(() => /Shrimp/.test(document.querySelector('#meals').textContent));
  assert.match(await page.textContent('#meals .gs-meal-warning'), /may contain shrimp/);
  let fdb = await page.evaluate(() => JSON.parse(localStorage.getItem('fake-sb-db')));
  assert.strictEqual(fdb.household_meal_plans.length, 1);
  const hh = fdb.household_meal_plans[0].household_id;
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(fdb.household_meal_plans[0].week_start));
  assert.strictEqual(new Date(fdb.household_meal_plans[0].week_start + 'T00:00:00').getDay(), 1, 'week_start is a Monday');
  assert.deepStrictEqual(fdb.household_nutrition_prefs.map(p => [p.household_id, p.prefs.people, p.prefs.cuisine, p.prefs.allergies]),
    [[hh, 4, ['Vietnamese'], ['shellfish']]]);
  assert.strictEqual(fdb.gs_ai_usage.length, 1);
  await page.waitForFunction(() => /9 of 10 plans left today/.test(document.querySelector('#usage').textContent));
  step('nutrition: prefs saved per household, 7-day plan via gateway, one usage row, allergen flagged on the meal');

  await page.click('#add-grocery');
  await page.waitForFunction(() => /^Added \d+ items? to the grocery list/.test(document.querySelector('#grocery-status').textContent));
  const firstAdd = await page.textContent('#grocery-status');
  await page.click('#add-grocery');
  await page.waitForFunction(t => document.querySelector('#grocery-status').textContent !== t, firstAdd);
  assert.match(await page.textContent('#grocery-status'), /^Added 0 items to the grocery list\. 5 were already on it\./);
  fdb = await page.evaluate(() => JSON.parse(localStorage.getItem('fake-sb-db')));
  const names = fdb.shopping_items.filter(i => i.household_id === hh && !i.checked).map(i => i.name.toLowerCase());
  assert.strictEqual(names.length, new Set(names).size, 'no duplicate grocery items');
  step('nutrition -> grocery: ' + firstAdd.replace(/ Open the list.*/, '') + ' second add skips all 5');

  await page.reload();
  await page.waitForSelector('#plan-view:not([hidden])');

  // Sunday: the page opens on next week (no plan yet); "This week" still shows the saved plan.
  await page.clock.setFixedTime(new Date(2026, 10, 15, 18, 0, 0));
  await page.reload();
  await page.waitForSelector('#prefs-panel:not([hidden])');
  assert.strictEqual(await page.getAttribute('#week-switch [data-week="next"]', 'aria-pressed'), 'true', 'Sunday defaults to next week');
  assert.match(await page.textContent('#week-switch [data-week="next"]'), /Nov 16/);
  assert.match(await page.textContent('#generate'), /Plan the week of Nov 16/);
  assert.strictEqual(await page.inputValue('#p-people'), '4', 'saved preferences prefilled');
  await page.click('#week-switch [data-week="this"]');
  await page.waitForSelector('#plan-view:not([hidden])');
  assert.strictEqual(await page.textContent('#day-tabs [aria-selected="true"]'), 'Sun 15');
  assert.strictEqual(await page.textContent('#plan-week'), 'Week of November 9');
  await page.click('#week-switch [data-week="next"]');
  await page.waitForSelector('#prefs-panel:not([hidden])');
  step('week switch: midweek plans this week, Sunday opens next week; saved week reachable with "This week"');
  await page.clock.setFixedTime(new Date(2026, 10, 11, 12, 0, 0));

  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForFunction(() => /Tonight: /.test(document.querySelector('#brief-lines').textContent));
  assert.strictEqual(await page.textContent('#nutrition-pill'), 'Planned');
  step('plan persists on reload; dashboard briefing shows tonight’s dinner');

  // Snap a meal: the photo is shrunk to a JPEG, sent once, and the estimate is editable.
  await page.goto(BASE + '/modules/nutrition/index.html');
  await page.waitForSelector('#snap:not([hidden]) .gs-snap-actions');
  await page.evaluate(() => {
    window.__sent = null;
    window.GenieSphere.ai.request = async (o) => {
      window.__sent = { task: o.task, len: o.input.image.length, head: o.input.image.slice(0, 23) };
      return { ok: true, usage: { today: 1, limit: 20 }, result: { isFood: true, dish: 'Shrimp pad thai', confidence: 'medium', note: 'Oil changes it most.', allergens: ['shellfish'],
        items: [{ name: 'Rice noodles', portion: '1.5 cups', kcalLow: 400, kcalHigh: 500, proteinG: 10, carbsG: 80, fatG: 12 },
                { name: 'Shrimp', portion: 'about 4 oz', kcalLow: 100, kcalHigh: 140, proteinG: 24, carbsG: 1, fatG: 2 }] } };
    };
  });
  await page.setInputFiles('#snap .gs-snap-actions label:nth-child(2) input', path.join(__dirname, '../../shared/assets/logo/geniesphere_logo.png'));
  await page.waitForSelector('.gs-snap-total');
  const sent = await page.evaluate(() => window.__sent);
  assert.strictEqual(sent.task, 'nutrition.photo_estimate');
  assert.strictEqual(sent.head, 'data:image/jpeg;base64,', 'photo is re-encoded as JPEG');
  assert.ok(sent.len < 400000, 'photo is shrunk before upload: ' + sent.len);
  assert.strictEqual(await page.textContent('.gs-snap-total'), '500–640 kcal');
  assert.ok((await page.textContent('.gs-snap-allergen')).includes('May contain shellfish'));
  await page.click('.gs-snap-item >> nth=1 >> button[aria-label="More Shrimp"]');
  assert.strictEqual(await page.textContent('.gs-snap-total'), '525–675 kcal', '1¼× shrimp');
  await page.click('.gs-snap-item >> nth=1 >> .gs-snap-drop');
  assert.strictEqual(await page.textContent('.gs-snap-total'), '400–500 kcal', 'removed item not counted');
  assert.strictEqual(await page.evaluate(() => !!window.__fakeDb.load().meal_photos), false, 'nothing stored');
  step('snap a meal: JPEG under 400 KB sent once, range total, allergen flag, portions adjust the total');

  // Plate scanner: live camera, shutter crops the guide square, camera stops, result lands in the card.
  await page.context().grantPermissions(['camera'], { origin: BASE });
  await page.click('.gs-snap-scan');
  await page.waitForSelector('.gs-scan-shutter:not([disabled])');
  assert.strictEqual(await page.evaluate(() => !!document.querySelector('.gs-scan-video').srcObject), true, 'camera live');
  await page.click('.gs-scan-shutter');
  await page.waitForSelector('.gs-snap-total');
  assert.strictEqual(await page.$('.gs-scan'), null, 'scanner closed after the result');
  assert.strictEqual((await page.evaluate(() => window.__sent)).head, 'data:image/jpeg;base64,');
  await page.click('.gs-snap-scan');
  await page.waitForSelector('.gs-scan-shutter:not([disabled])');
  await page.keyboard.press('Escape');
  assert.strictEqual(await page.$('.gs-scan'), null, 'Escape closes the scanner');
  step('plate scanner: live camera, shutter scans the framed plate, closes into the result; Escape closes');

  // 6c. Invite flow: owner creates a link, invitee joins, link is single-use.
  await page.goto(BASE + '/core/settings/index.html');
  await page.waitForSelector('#members li');
  assert.strictEqual(await page.isVisible('#invite-panel'), true, 'owner sees the invite form');
  assert.strictEqual(await page.textContent('#member-count'), '1 member');
  await page.fill('#i-email', 'not-an-email');
  await page.click('#invite-btn');
  await page.waitForFunction(() => /valid|Enter their email/.test(document.querySelector('#status').textContent));
  await page.fill('#i-name', 'Lan');
  await page.fill('#i-email', 'Lan@Example.com');
  await page.click('#invite-btn');
  await page.waitForSelector('#invite-result:not([hidden])');
  assert.match(await page.textContent('#invite-result-title'), /^Invitation sent to Lan/);
  assert.strictEqual(await page.isVisible('#invite-link-row'), false, 'link hidden when the email went out');
  await page.click('#show-link');
  assert.strictEqual(await page.isVisible('#invite-link-row'), true);
  const inviteLink = await page.inputValue('#invite-link');
  assert.match(inviteLink, /\/core\/auth\/invite\.html#t=/, 'token travels in the fragment');
  assert.match(await page.textContent('#pending'), /lan@example\.com/);
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.session = null; window.__fakeDb.save(d); });
  await page.goto(inviteLink);
  await page.waitForSelector('#join:not([hidden])');
  assert.match(await page.textContent('#join-title'), /^Join /);
  assert.strictEqual(await page.inputValue('#email'), 'lan@example.com');
  assert.strictEqual(await page.inputValue('#name'), 'Lan');
  await page.fill('#password', 'short');
  await page.fill('#password2', 'short');
  await page.click('#join-btn');
  await page.waitForFunction(() => /at least 10/.test(document.querySelector('#join-status').textContent));
  await page.fill('#password', 'blue house 42');
  await page.fill('#password2', 'blue house 4');
  await page.click('#join-btn');
  await page.waitForFunction(() => /don’t match/.test(document.querySelector('#join-status').textContent));
  await page.fill('#password2', 'blue house 42');
  await page.click('#join-btn');
  await page.waitForURL(BASE + '/core/dashboard/index.html');
  await page.goto(BASE + '/core/settings/index.html');
  await page.waitForFunction(() => document.querySelectorAll('#members li').length === 2);
  assert.strictEqual(await page.isVisible('#invite-panel'), false, 'members do not see the invite form');
  assert.strictEqual(await page.isVisible('#member-note'), true);
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.session = null; window.__fakeDb.save(d); });
  await page.goto(BASE + '/core/auth/login.html');
  await page.goto(inviteLink);
  await page.waitForSelector('#invalid:not([hidden])');
  assert.match(await page.textContent('#invalid-reason'), /already been used/);
  await page.goto(BASE + '/core/auth/invite.html');
  await page.waitForSelector('#invalid:not([hidden])');
  assert.match(await page.textContent('#invalid-reason'), /incomplete/);
  // Forgot password -> reset email requested; reset page sets a new password.
  await page.goto(BASE + '/core/auth/login.html');
  await page.fill('#email', 'lan@example.com');
  await page.click('#forgot-link');
  await page.waitForURL(/forgot\.html\?email=lan%40example\.com/);
  assert.strictEqual(await page.inputValue('#email'), 'lan@example.com');
  await page.click('#submit');
  await page.waitForSelector('#sent:not([hidden])');
  assert.deepStrictEqual(await page.evaluate(() => window.__fakeDb.load().resetRequests), ['lan@example.com']);
  await page.goto(BASE + '/core/auth/reset.html#error=access_denied&error_code=otp_expired');
  await page.waitForSelector('#invalid:not([hidden])');
  await page.evaluate(() => { const d = window.__fakeDb.load(); const u = d.users.find(x => x.email === 'lan@example.com'); d.session = { user: { id: u.id, email: u.email } }; window.__fakeDb.save(d); });
  await page.goto('about:blank');
  await page.goto(BASE + '/core/auth/reset.html#access_token=x&type=recovery');
  await page.waitForSelector('#choose:not([hidden])');
  assert.strictEqual(await page.textContent('#who'), 'lan@example.com');
  await page.fill('#password', 'new phrase 2026'); await page.fill('#password2', 'new phrase 2026');
  await page.click('#submit');
  await page.waitForURL(BASE + '/core/dashboard/index.html');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().users.find(x => x.email === 'lan@example.com').password), 'new phrase 2026');
  step('forgot password: reset email requested from login; expired link refused; new password saved');

  // Bot check on Forgot password once a Turnstile site key is set (stubbed widget, no network).
  const ctx2 = await browser.newContext();
  const p2 = await ctx2.newPage();
  await p2.route('**/shared/vendor/supabase.min.js', r => r.fulfill({ path: FAKE, contentType: 'application/javascript' }));
  await p2.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, r => r.fulfill({ body: '', contentType: 'text/css' }));
  await p2.route(/^https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/, r => r.fulfill({ contentType: 'application/javascript',
    body: 'window.turnstile = { render: function (el, o) { window.__ts = o; var b = document.createElement("button"); b.type = "button"; b.id = "ts-solve"; b.textContent = "I am human"; b.onclick = function () { o.callback("tok-1"); }; el.appendChild(b); return "w1"; }, reset: function () { window.__tsReset = (window.__tsReset || 0) + 1; } }; window.__gsTurnstileReady();' }));
  await p2.addInitScript(() => { window.GS_TURNSTILE_SITE_KEY = '0x4AAAAtest'; });
  await p2.goto(BASE + '/core/auth/forgot.html?email=lan@example.com');
  await p2.waitForSelector('#captcha:not([hidden]) #ts-solve');
  assert.strictEqual(await p2.evaluate(() => window.__ts.sitekey + '/' + window.__ts.action), '0x4AAAAtest/reset');
  await p2.click('#submit');
  assert.match(await p2.textContent('#status'), /Complete the security check first/);
  await p2.click('#ts-solve');
  await p2.evaluate(() => { const f = window.GenieSphere.getSupabase().functions.invoke; window.__bodies = []; window.GenieSphere.getSupabase().functions.invoke = function (n, o) { window.__bodies.push(o.body); return f.call(this, n, o); }; });
  await p2.click('#submit');
  await p2.waitForSelector('#sent:not([hidden])');
  assert.deepStrictEqual(await p2.evaluate(() => window.__bodies), [{ email: 'lan@example.com', captchaToken: 'tok-1' }]);
  // Sign-in shows no widget while Supabase's captcha switch is off.
  await p2.goto(BASE + '/core/auth/login.html');
  await p2.waitForSelector('#login-form');
  assert.strictEqual(await p2.isVisible('#captcha'), false, 'no bot check on sign-in until captchaOnSignIn');
  await ctx2.close();
  step('Turnstile: forgot password waits for the bot check and sends its token; sign-in unchanged while the switch is off');

  // Back to the owner for the remaining steps.
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.session = { user: { id: 'u1', email: 'jimmy@example.com' } }; window.__fakeDb.save(d); });
  step('invite: owner creates a one-time link, invitee sets a password and joins as member; link cannot be reused');

  // 7. Signed-in user on login page is forwarded; open redirect blocked
  for (const bad of ['//evil.example.com/x', '/\\evil.example.com/x', '/%09/evil.example.com/x']) {
    await page.goto(BASE + '/core/auth/login.html?next=' + bad);
    await page.waitForURL(BASE + '/core/dashboard/index.html');
  }
  await page.goto(BASE + '/core/auth/login.html?next=/modules/grocery/index.html');
  await page.waitForURL(BASE + '/modules/grocery/index.html');
  step('login forwards signed-in users; //, /\\ and tab-prefixed next ignored, same-site next honoured');

  // 8. App shell on every Core and module page
  const shellPages = [
    ['/core/dashboard/index.html', 'Dashboard'], ['/modules/grocery/index.html', 'Grocery'],
    ['/modules/nutrition/index.html', 'Nutrition'], ['/modules/home/index.html', 'Home'],
    ['/core/tasks/index.html', 'Tasks'], ['/core/genie/index.html', 'Genie'], ['/core/notifications/index.html', null],
    ['/core/settings/index.html', null], ['/modules/benefits/index.html', 'Benefits']
  ];
  for (const [url, activeLabel] of shellPages) {
    await page.goto(BASE + url);
    await page.waitForSelector('.gs-topbar .gs-account-btn');
    assert.strictEqual(page.url(), BASE + url, 'shell page redirected: ' + url);
    const active = await page.$$eval('.gs-topnav [aria-current="page"]', els => els.map(e => e.textContent));
    assert.deepStrictEqual(active, activeLabel ? [activeLabel] : [], 'active nav on ' + url);
  }
  step('shell mounts on all 9 Core/module pages with the right active item');

  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForFunction(() => document.querySelector('.gs-avatar').textContent === 'J');
  assert.strictEqual(await page.isVisible('#gs-account-menu'), false);
  await page.click('.gs-account-btn');
  assert.strictEqual(await page.getAttribute('.gs-account-btn', 'aria-expanded'), 'true');
  assert.strictEqual(await page.textContent('.gs-account-who'), 'jimmy@example.com');
  await page.keyboard.press('Escape');
  assert.strictEqual(await page.isVisible('#gs-account-menu'), false);
  step('account menu shows the signed-in email, opens and closes with Escape');

  await page.setViewportSize({ width: 390, height: 844 });
  assert.strictEqual(await page.isVisible('.gs-bottomnav'), true);
  assert.strictEqual(await page.isVisible('.gs-topnav'), false);
  assert.strictEqual(await page.$$eval('.gs-bottomnav a', els => els.length), 5, 'Genie tab replaced by the floating button');
  assert.strictEqual(await page.isVisible('.gs-genie-fab'), true);
  assert.strictEqual(await page.$$eval('.gs-bottomnav a', els => new Set(els.map(e => Math.round(e.getBoundingClientRect().top))).size), 1, 'bottom nav on one row');
  await page.screenshot({ path: path.join(OUT, 'shell-mobile.png') });
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.screenshot({ path: path.join(OUT, 'shell-desktop.png') });
  step('phone width swaps the top nav for a 5-item bottom bar on one row, plus the Genie button');

  // Genie: a proposal changes nothing until approved; approving adds the task.
  await page.goto(BASE + '/core/genie/index.html');
  await page.waitForSelector('#brief li');
  await page.evaluate(() => { window.GenieSphere.ai.request = async () => ({ ok: true, usage: { today: 1, limit: 30 }, result: { reply: 'Here you go.', proposals: [{ type: 'task.add', title: 'Genie test task', dueDate: null, assignee: 'Nobody' }] } }); });
  assert.strictEqual(await page.$('.gs-genie-fab'), null, 'no floating button on the Genie page');
  await page.waitForSelector('#genie-chat .gs-genie-send:not([disabled])');
  await page.fill('#genie-chat .gs-genie-input', 'add a test task');
  await page.press('#genie-chat .gs-genie-input', 'Enter');
  await page.waitForSelector('.gs-genie-card-task-add');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_tasks.some(t => t.title === 'Genie test task')), false, 'nothing saved before Approve');
  await page.click('.gs-genie-card-task-add button:has-text("Approve")');
  await page.waitForSelector('.gs-genie-card-done');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_tasks.filter(t => t.title === 'Genie test task').length), 1, 'approved task saved');
  await page.click('.gs-genie-card-done button:has-text("Undo")');
  await page.waitForFunction(() => !window.__fakeDb.load().household_tasks.some(t => t.title === 'Genie test task'));
  step('Genie: proposals save only on Approve, and Undo removes them');

  // Genie routine: saved only on Approve as an active routine; Undo stops it.
  await page.evaluate(() => { window.GenieSphere.ai.request = async () => ({ ok: true, usage: { today: 1, limit: 30 }, result: { reply: 'Tap Approve.', proposals: [{ type: 'routine.add', title: 'Genie bins out', kind: 'weekly', weekdays: [5, 2], monthDay: null, assignee: null, schedule: 'Every Tue and Fri' }] } }); });
  await page.fill('#genie-chat .gs-genie-input', 'bins every tuesday and friday');
  await page.press('#genie-chat .gs-genie-input', 'Enter');
  await page.waitForSelector('.gs-genie-card-routine-add');
  assert.strictEqual(await page.textContent('.gs-genie-card-routine-add .gs-genie-card-meta'), 'Every Tue and Fri · Anyone');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_routines.some(r => r.title === 'Genie bins out')), false, 'no routine before Approve');
  await page.click('.gs-genie-card-routine-add button:has-text("Approve")');
  await page.waitForSelector('.gs-genie-card-routine-add.gs-genie-card-done');
  assert.match(await page.textContent('.gs-genie-card-routine-add .gs-genie-card-ok'), /Routine added: every Tue and Fri/);
  const genieRoutine = await page.evaluate(() => window.__fakeDb.load().household_routines.find(r => r.title === 'Genie bins out'));
  assert.ok(genieRoutine && genieRoutine.active !== false && genieRoutine.kind === 'weekly', 'routine saved');
  assert.deepStrictEqual(genieRoutine.weekdays.slice().sort(), [2, 5]);
  await page.click('.gs-genie-card-routine-add button:has-text("Undo")');
  await page.waitForFunction(() => window.__fakeDb.load().household_routines.find(r => r.title === 'Genie bins out').active === false);
  step('Genie: a routine proposal saves only on Approve; Undo stops it');

  // Floating Genie: opens over any page, approving refreshes the page underneath.
  await page.goto(BASE + '/modules/grocery/index.html');
  await page.waitForSelector('#items');
  assert.strictEqual(await page.evaluate(() => !!window.GenieSphere.genie), false, 'Genie scripts load only on tap');
  await page.click('.gs-genie-fab');
  await page.waitForSelector('.gs-genie-sheet:not([hidden]) .gs-genie-send:not([disabled])');
  assert.ok(await page.textContent('.gs-genie-sheet-body').then(t => t.includes('add a test task')), 'conversation follows across pages');
  await page.evaluate(() => { window.GenieSphere.ai.request = async () => ({ ok: true, usage: { today: 2, limit: 30 }, result: { reply: 'Added.', proposals: [{ type: 'grocery.add', items: [{ name: 'Floating figs' }] }] } }); });
  await page.fill('.gs-genie-sheet .gs-genie-input', 'add figs');
  await page.press('.gs-genie-sheet .gs-genie-input', 'Enter');
  await page.click('.gs-genie-sheet .gs-genie-card-grocery-add button:has-text("Approve")');
  await page.waitForFunction(() => /Floating figs/.test(document.querySelector('#items').textContent));
  await page.keyboard.press('Escape');
  assert.strictEqual(await page.isVisible('.gs-genie-sheet'), false, 'Escape closes the sheet');
  step('floating Genie: loads on tap, keeps the conversation, approval refreshes the grocery list');

  // 8b. Home Genie -> Core tasks -> dashboard
  await page.goto(BASE + '/modules/home/index.html');
  await page.waitForSelector('#asset-form');
  assert.ok(await page.$eval('#as-usage-wrap', e => e.hidden), 'homes have no Personal/Business choice');
  await page.fill('#as-name', 'Main house');
  await page.click('#as-btn');
  await page.waitForSelector('#setup-panel:not([hidden])');
  const setupRows = await page.$$('#setup-list li');
  await (await setupRows[0].$('[data-role=last]')).selectOption('400');
  await page.click('#start-btn');
  await page.waitForFunction(() => /Main house is set up/.test(document.querySelector('#status').textContent));
  assert.ok(await page.$$eval('.gs-asset li.gs-upkeep', els => els.length) >= 1, 'house has items');

  await page.click('#kind [data-kind=vehicle]');
  await page.fill('#as-name', 'F-150');
  await page.fill('#as-desc', '2021 Ford F-150');
  await page.selectOption('#as-usage', 'business');
  await page.fill('#as-owner', 'Victoria Nails');
  await page.click('#as-btn');
  await page.waitForSelector('#setup-panel:not([hidden]) [data-role=expires]');
  const regRow = await page.$('#setup-list li:has-text("Registration")');
  const expiry = await regRow.$eval('[data-role=expires]', s => s.options[1].value);
  await (await regRow.$('[data-role=expires]')).selectOption(expiry);
  await page.click('#start-btn');
  await page.waitForFunction(() => /F-150 is set up/.test(document.querySelector('#status').textContent));
  assert.ok(/Business · Victoria Nails/.test(await page.textContent('.gs-asset:has-text("F-150") .gs-asset-sub')), 'business label');
  await page.waitForSelector('#filter:not([hidden])');
  await page.click('#filter button:has-text("Business")');
  assert.strictEqual(await page.$$eval('.gs-asset', els => els.length), 1, 'filter shows business only');
  const homeTasks = await page.evaluate(() => window.__fakeDb.load().household_tasks.filter(t => t.source_module === "home").map(t => t.title));
  assert.ok(homeTasks.some(t => / · Main house$/.test(t)), "house task names the house: " + homeTasks.join(", "));
  assert.ok(homeTasks.some(t => t === "Registration / plate sticker · F-150"), "registration expiring this month gets a task: " + homeTasks.join(", "));
  step('Home: a house and a business vehicle, renewal by expiry month, tasks name the asset, filter by use');

  await page.goto(BASE + '/core/tasks/index.html');
  await page.waitForSelector('#open .gs-task');
  assert.ok(await page.$('#open .gs-task .gs-task-source'), 'home task shows its source pill');
  await page.fill('#t-title', 'Book window cleaning');
  await page.click('#add-btn');
  await page.waitForFunction(() => /Added: Book/.test(document.querySelector('#status').textContent));
  const homeBox = await page.$('#open .gs-task:has(.gs-task-source) input[type=checkbox]');
  await homeBox.click();
  await page.waitForFunction(() => /Home Genie scheduled the next one/.test(document.querySelector('#status').textContent));
  await page.waitForSelector('#done-panel:not([hidden]) #done .gs-task');
  step('Tasks page: manual add, Home task completes and reschedules');

  // Routines (0024, ADR-035). Fixed clock: Wednesday Nov 11, 2026.
  await page.waitForSelector('#routines-panel:not([hidden]) #routine-add');
  await page.click('#routine-add');
  await page.fill('#r-title', 'Water the plants');
  await page.selectOption('#r-kind', 'daily');
  assert.strictEqual(await page.isVisible('#r-days-wrap'), false, 'no weekday picker for a daily routine');
  await page.selectOption('#r-who', { label: 'Me' });
  await page.click('#r-save');
  await page.waitForFunction(() => /Added: Water the plants · every day\. First one Wed, Nov 11/.test(document.querySelector('#status').textContent));
  await page.waitForSelector('#open .gs-task:has-text("Water the plants") .gs-task-source');
  assert.strictEqual(await page.textContent('#open .gs-task:has-text("Water the plants") .gs-task-source'), 'Routine');
  assert.strictEqual(await page.$$eval('#open .gs-task:has-text("Water the plants") button[aria-label^="Delete"]', els => els.length), 0, 'a routine task cannot be deleted');
  await page.click('#open .gs-task:has-text("Water the plants") input[type=checkbox]');
  await page.waitForFunction(() => /Done: Water the plants\. Next one Thu, Nov 12\./.test(document.querySelector('#status').textContent));
  assert.strictEqual(await page.$$eval('#open .gs-task:has-text("Water the plants")', els => els.length), 0, 'nothing new until tomorrow');
  await page.click('#routine-add');
  await page.fill('#r-title', 'Trash out');
  await page.click('#r-days button[aria-label="Wed"]');
  await page.click('#r-days button[aria-label="Fri"]');
  await page.click('#r-save');
  await page.waitForFunction(() => /Added: Trash out · every Fri\. First one Fri, Nov 13/.test(document.querySelector('#status').textContent));
  assert.strictEqual(await page.$$eval('#open .gs-task:has-text("Trash out")', els => els.length), 0, 'not due today, so not on the list yet');
  await page.click('button[aria-label="Edit Trash out"]');
  await page.selectOption('#r-kind', 'monthly');
  await page.selectOption('#r-month', '0');
  await page.click('#r-save');
  await page.waitForFunction(() => /Saved: Trash out · monthly on the last day\. First one Mon, Nov 30/.test(document.querySelector('#status').textContent));
  assert.ok((await page.textContent('#routines')).includes('Monthly on the last day · Anyone · next Mon, Nov 30'));
  await page.click('#routine-add');
  await page.fill('#r-title', 'No days');
  await page.click('#r-days button[aria-label="Wed"]');
  await page.click('#r-save');
  await page.waitForFunction(() => /Pick at least one day of the week/.test(document.querySelector('#status').textContent));
  await page.click('#r-cancel');
  page.once('dialog', d => d.accept());
  await page.click('button[aria-label="Stop Trash out"]');
  await page.waitForFunction(() => /Stopped: Trash out/.test(document.querySelector('#status').textContent));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#routine-add');
  await page.waitForTimeout(150);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'routines fit a phone');
  await page.screenshot({ path: path.join(OUT, 'tasks-routines-phone.png'), fullPage: true });
  await page.click('#r-cancel');
  await page.setViewportSize({ width: 1100, height: 800 });
  step('Routines: daily routine lands today, done schedules tomorrow; weekly not yet due; edit to last day of month; validation; stop');

  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForFunction(() => /Upkeep: 1 home · 1 vehicle/.test(document.body.textContent));
  assert.notStrictEqual(await page.textContent('#home-pill'), 'Not set up');
  step('dashboard shows live upkeep for homes and vehicles');

  // 8c. Notifications: assigning someone else notifies them, not you; inbox, badge, prefs, test summary.
  await page.evaluate(() => {
    const d = window.__fakeDb.load();
    const hid = d.household_members.find(m => m.user_id === 'u1').household_id;
    d.household_members.push({ household_id: hid, user_id: 'u7', role: 'member', email: 'jenny@example.com', display_name: 'Jenny', created_at: '2026-11-01T00:00:00Z' });
    d.household_notifications.push({ id: 'n-seed', household_id: hid, user_id: 'u1', source_module: 'tasks', kind: 'task_assigned',
      title: 'Jenny assigned you: Call the plumber', body: 'Due Wed, Nov 12', link: '/core/tasks/index.html', ref: 'assign:x', read_at: null, created_at: new Date().toISOString() });
    window.__fakeDb.save(d);
  });
  await page.goto(BASE + '/core/tasks/index.html');
  await page.waitForSelector('#open .gs-task');
  await page.waitForFunction(() => { const b = document.querySelector('.gs-badge'); return b && !b.hidden && b.textContent === '1'; });
  const firstWho = await page.$('#open .gs-task select.gs-task-who');
  await firstWho.selectOption('u7');
  await page.waitForFunction(() => window.__fakeDb.load().household_notifications.some(n => n.user_id === 'u7' && n.kind === 'task_assigned'));
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_notifications.filter(n => n.user_id === 'u1').length), 1, 'assigning someone else does not notify you');
  step('assigning a task notifies the assignee; avatar shows 1 unread');

  await page.click('.gs-account-btn');
  await page.click('#gs-account-menu a:has-text("Notifications")');
  await page.waitForURL(BASE + '/core/notifications/index.html');
  await page.waitForSelector('#inbox .gs-note-unread');
  assert.strictEqual(await page.$$eval('#inbox .gs-note', els => els.length), 1, 'only my notifications are listed');
  await page.click('#read-all');
  await page.waitForSelector('#inbox .gs-note:not(.gs-note-unread)');
  await page.waitForFunction(() => document.querySelector('.gs-badge').hidden);
  await page.waitForSelector('#p-weekly:not([disabled])');
  await page.click('label.gs-pref:has(#p-weekly)');
  await page.waitForFunction(() => /Weekly summary off/.test(document.querySelector('#status').textContent));
  await page.reload();
  await page.waitForSelector('#p-weekly:not([disabled])');
  assert.strictEqual(await page.isChecked('#p-weekly'), false, 'weekly summary preference saved');
  assert.strictEqual(await page.isChecked('#p-assigned'), true);
  await page.click('#test-btn');
  await page.waitForFunction(() => /Sent to jimmy@example\.com/.test(document.querySelector('#test-note').textContent));
  step('Notifications: inbox, mark all read clears the badge, email prefs persist, test summary sends');

  // Morning briefing (0022, ADR-032): off by default; on with a chosen hour; test send.
  assert.strictEqual(await page.isChecked('#p-briefing'), false, 'briefing is off by default');
  assert.strictEqual(await page.isVisible('#p-hour'), false, 'no time picker while off');
  await page.click('.gs-pref-briefing .gs-pref-text');
  await page.waitForFunction(() => /Morning briefing on, around 7 AM/.test(document.querySelector('#status').textContent));
  await page.selectOption('#p-hour', '6');
  await page.waitForFunction(() => /arrives around 6 AM/.test(document.querySelector('#status').textContent));
  await page.reload();
  await page.waitForSelector('#p-briefing:not([disabled])');
  assert.strictEqual(await page.isChecked('#p-briefing'), true, 'briefing choice saved');
  assert.strictEqual(await page.inputValue('#p-hour'), '6', 'briefing hour saved');
  const prefRow = await page.evaluate(() => window.__fakeDb.load().notification_prefs.find((p) => p.user_id === 'u1' && p.household_id === 'h1'));
  assert.strictEqual(prefRow.weekly_digest, false, 'turning the briefing on keeps the weekly choice');
  await page.click('#test-briefing');
  await page.waitForFunction(() => /Sent to jimmy@example\.com/.test(document.querySelector('#test-note').textContent));
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().testBriefings), 1, 'a test briefing was requested');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Notifications fits a phone');
  await page.screenshot({ path: path.join(OUT, 'notifications-briefing-phone.png'), fullPage: true });
  await page.setViewportSize({ width: 1100, height: 800 });
  step('Morning briefing: off by default, switched on at 6 AM and saved, test briefing sends, fits a phone');

  // Roles (ADR-026): an assistant sees and marks done, but can't change homes, schedules or meal plans.
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_members.find(m => m.user_id === 'u1' && m.household_id === 'h1').role = 'assistant'; window.__fakeDb.save(d); });
  await page.goto(BASE + '/modules/home/index.html');
  await page.waitForSelector('.gs-upkeep');
  assert.strictEqual(await page.isVisible('#asset-panel'), false, 'assistant: no add home/vehicle form');
  assert.strictEqual(await page.isVisible('#assistant-note'), true);
  assert.strictEqual(await page.$$eval('.gs-asset-tools .gs-link-btn', els => els.length), 0, 'assistant: no remove/add upkeep');
  assert.strictEqual(await page.$$eval('.gs-upkeep-actions select, .gs-upkeep-actions .gs-icon-btn', els => els.length), 0, 'assistant: no schedule changes');
  assert.ok(await page.$$eval('.gs-upkeep-actions .gs-btn', els => els.length) > 0, 'assistant: can mark done');
  await page.goto(BASE + '/modules/nutrition/index.html');
  await page.waitForSelector('#snap:not([hidden])');
  await page.waitForTimeout(300);
  assert.strictEqual(await page.isVisible('#edit-prefs'), false, 'assistant: no preferences');
  assert.strictEqual(await page.isVisible('#prefs-panel'), false);
  await page.goto(BASE + '/core/settings/index.html');
  await page.waitForSelector('#members li');
  assert.strictEqual(await page.isVisible('#invite-panel'), false, 'assistant: no invites');
  assert.strictEqual(await page.$$eval('.gs-role-select', els => els.length), 0, 'assistant: no role changes');
  await page.goto(BASE + '/core/tasks/index.html');
  await page.waitForSelector('#routines-panel:not([hidden])');
  assert.strictEqual(await page.isVisible('#routine-add'), false, 'assistant: sees routines but cannot add one');
  assert.strictEqual(await page.$$eval('#routines button', els => els.length), 0, 'assistant: cannot edit or stop routines');
  await page.goto(BASE + '/core/genie/index.html');
  await page.waitForSelector('#genie-chat .gs-genie-send:not([disabled])');
  await page.evaluate(() => { window.GenieSphere.ai.request = async () => ({ ok: true, usage: { today: 3, limit: 30 }, result: { reply: 'Tap Approve.', proposals: [{ type: 'routine.add', title: 'Assistant routine', kind: 'daily', weekdays: null, monthDay: null, assignee: null, schedule: 'Every day' }] } }); });
  await page.fill('#genie-chat .gs-genie-input', 'daily routine please');
  await page.press('#genie-chat .gs-genie-input', 'Enter');
  await page.click('.gs-genie-card-routine-add button:has-text("Approve")');
  await page.waitForFunction(() => /Only an adult in the household can add routines/.test(document.querySelector('.gs-genie-card-routine-add .gs-genie-card-note').textContent));
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_routines.some(r => r.title === 'Assistant routine')), false);
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_members.find(m => m.user_id === 'u1' && m.household_id === 'h1').role = 'owner'; window.__fakeDb.save(d); });
  step('assistant role: Home, Nutrition and Settings hide what an assistant cannot change');

  await page.goto(BASE + '/core/settings/index.html');
  await page.waitForSelector('#invite-panel:not([hidden])');
  await page.waitForSelector('.gs-role-select');
  await page.selectOption('.gs-role-select >> nth=0', 'assistant');
  await page.waitForFunction(() => /is now an assistant/.test(document.querySelector('#status').textContent));
  assert.ok(await page.evaluate(() => window.__fakeDb.load().household_members.some(m => m.household_id === 'h1' && m.role === 'assistant')), 'owner changed a role');
  await page.selectOption('#i-role', 'assistant');
  await page.fill('#i-email', 'helper@example.com');
  await page.click('#invite-btn');
  await page.waitForSelector('#invite-result:not([hidden])');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_invites.find(i => i.email === 'helper@example.com').role), 'assistant', 'invite carries the role');
  step('owner: change a member to assistant; invite as assistant');


  // Benefits & Memberships (ADR-027): owner-private, verified terms, append-only usage.
  // Dec 27: monthly and quarterly credits end in 4 days.
  await page.clock.setFixedTime(new Date(2026, 11, 27, 12, 0, 0));
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto(BASE + '/modules/benefits/index.html');
  await page.waitForFunction(() => document.querySelectorAll('#ac-product option').length === 3);
  assert.strictEqual(await page.isVisible('#summary'), false, 'no summary before any card');
  assert.match(await page.textContent('.gs-bn-private'), /Private to you/);
  await page.fill('#ac-nickname', '4111 1111 1111 1111');
  await page.click('#ac-btn');
  await page.waitForFunction(() => /card or account number/.test(document.querySelector('#status').textContent));
  await page.selectOption('#ac-product', 'p-amex');
  await page.fill('#ac-nickname', 'Platinum');
  await page.fill('#ac-fee', '895');
  await page.fill('#ac-opened', '2025-03-15');
  await page.click('#ac-btn');
  await page.waitForSelector('.gs-bn-card');
  const benefitText = (title) => page.$$eval('.gs-bn-benefit', (lis, t) =>
    (lis.find(li => li.querySelector('.gs-task-title').textContent === t) || {}).textContent || '', title);
  assert.match(await benefitText('Uber Cash'), /Used \$0\.00 of \$15\.00\$15\.00 left.*ends Dec 31, 2026.*Verified/);
  assert.match(await benefitText('Walmart+ credit'), /Enter the amount you get/);
  assert.match(await benefitText('Mystery credit'), /Terms not confirmed.*Unverified/);
  assert.match(await benefitText('Resy credit'), /Enrollment required/);
  assert.match(await page.textContent('#attention'), /\$15\.00 of Uber Cash on Platinum ends Dec 31, 2026/);
  assert.match(await page.textContent('#attention'), /Check whether Resy credit on Platinum needs enrollment/);
  const db0 = await page.evaluate(() => window.__fakeDb.load());
  assert.ok(db0.benefits_user_cards.every(c => c.owner_user_id === 'u1') && db0.benefits_periods.length === 3, 'periods only for known terms: ' + db0.benefits_periods.map(p => p.benefit_key));
  assert.strictEqual(db0.household_tasks.filter(t => /Uber|Resy|Platinum/.test(t.title)).length, 0, 'no household tasks from benefits');
  step('Benefits: card number refused; Platinum added; verified terms tracked, unverified and unknown amounts not; nothing in household tasks');

  const row = (title) => page.locator('.gs-bn-benefit', { has: page.locator('.gs-task-title', { hasText: new RegExp('^' + title + '$') }) });
  const logCredit = async (title, amount, pending) => {
    await row(title).locator('button', { hasText: 'Log credit' }).click();
    await row(title).locator('form input[inputmode="decimal"]').first().fill(amount);
    if (pending) await row(title).locator('form input[type="checkbox"]').check();
    await row(title).locator('form button[type="submit"]').click();
  };
  await logCredit('Uber Cash', '5', false);
  await page.waitForFunction(() => /\$10\.00 left/.test(document.querySelector('.gs-bn-card').textContent));
  await logCredit('Uber Cash', '4', true);
  await page.waitForFunction(() => /\$4\.00 pending/.test(document.querySelector('.gs-bn-card').textContent));
  assert.match(await benefitText('Uber Cash'), /\$10\.00 left/, 'pending does not reduce the confirmed balance');
  await logCredit('Uber Cash', '20', false);
  await page.waitForFunction(() => /more than/.test(document.querySelector('#status').textContent));
  assert.match(await benefitText('Uber Cash'), /\$10\.00 left/, 'over-cap entry rejected');
  await row('Uber Cash').locator('button', { hasText: 'Log credit' }).click();   // close the rejected form
  await row('Uber Cash').locator('button', { hasText: /^History/ }).click();
  await row('Uber Cash').locator('button', { hasText: 'Confirm' }).click();
  await page.waitForFunction(() => /\$6\.00 left/.test(document.querySelector('.gs-bn-card').textContent));
  page.once('dialog', d => d.accept('5.00'));
  await row('Uber Cash').locator('.gs-bn-entry', { hasText: '$5.00' }).locator('button', { hasText: 'Reverse' }).click();
  await page.waitForFunction(() => /\$11\.00 left/.test(document.querySelector('.gs-bn-card').textContent));
  step('Benefits: $5 confirmed leaves $10; pending $4 not counted; over-cap rejected; confirming counts it; reversal restores');

  await row('Walmart\\+ credit').locator('button', { hasText: 'Details' }).click();
  await row('Walmart\\+ credit').locator('form input[inputmode="decimal"]').fill('13.95');
  await row('Walmart\\+ credit').locator('form button', { hasText: 'Save amount' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.gs-bn-benefit')].some(li => /Walmart/.test(li.textContent) && /Used \$0\.00 of \$13\.95/.test(li.textContent)));
  assert.match(await benefitText('Walmart+ credit'), /Your amount/);
  const stats = await page.textContent('#summary');
  assert.match(stats, /Annual fees\$895\.00/);
  assert.match(stats, /Saved\$4\.00/);
  assert.match(stats, /Net value−\$891\.00/);
  await page.click('#window [data-window="calendar_year"]');
  await page.waitForFunction(() => /this calendar year/.test(document.querySelector('#summary').textContent));
  await page.click('#window [data-window="card_year"]');
  await page.screenshot({ path: path.join(OUT, 'benefits-desktop.png'), fullPage: true });
  step('Benefits: your own amount for Walmart+ starts tracking; fees, saved and net value per card year');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.waitForSelector('.gs-bn-card');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390), 'no horizontal overflow on phones');
  assert.strictEqual(await page.$$eval('.gs-bottomnav a', els => els.length), 5, 'phone bar still 5 tabs');
  await page.screenshot({ path: path.join(OUT, 'benefits-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForFunction(() => document.querySelector('#benefits-pill').textContent === '1 card · private');
  step('Benefits: phone layout fits, bottom bar unchanged; dashboard tile counts only your cards');

  // Another adult in the same household sees none of it.
  await page.evaluate(() => {
    const d = window.__fakeDb.load();
    d.users.push({ id: 'u9', email: 'spouse@example.com', password: 'pw' });
    d.household_members.push({ household_id: 'h1', user_id: 'u9', role: 'adult', email: 'spouse@example.com', display_name: 'Spouse', created_at: '2026-10-02T00:00:00Z' });
    d.session = { user: { id: 'u9', email: 'spouse@example.com' } };
    window.__fakeDb.save(d);
  });
  await page.goto(BASE + '/modules/benefits/index.html');
  await page.waitForFunction(() => document.querySelectorAll('#ac-product option').length === 3);
  assert.strictEqual(await page.$$eval('.gs-bn-card', els => els.length), 0, 'spouse sees no cards');
  assert.strictEqual(await page.isVisible('#attention'), false, 'spouse sees no reminders');
  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForFunction(() => document.querySelector('#benefits-pill').textContent === 'Not set up');
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.session = { user: { id: 'u1', email: 'jimmy@example.com' } }; window.__fakeDb.save(d); });
  await page.goto(BASE + '/modules/benefits/index.html');
  await page.waitForSelector('.gs-bn-card');
  page.once('dialog', d => d.accept());
  await page.click('.gs-bn-card .gs-asset-tools button:has-text("Archive")');
  await page.waitForSelector('#archived:not([hidden])');
  assert.strictEqual(await page.$$eval('.gs-bn-card', els => els.length), 0);
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().benefits_usage.length), 3, 'archived card keeps its history');
  await page.click('#archived-list button:has-text("Restore")');
  await page.waitForSelector('.gs-bn-card');
  step('Benefits: an unshared adult in the household sees no cards or reminders; archive keeps history and restores');

  // An account in no household (another product sharing this project's auth, ADR-028).
  await page.evaluate(() => {
    const d = window.__fakeDb.load();
    d.users.push({ id: 'u8', email: 'traveler@example.com', password: 'pw' });
    d.session = { user: { id: 'u8', email: 'traveler@example.com' } };
    window.__fakeDb.save(d);
  });
  await page.goto(BASE + '/modules/benefits/index.html');
  await page.waitForFunction(() => /not part of a household/.test(document.querySelector('#status').textContent));
  assert.strictEqual(await page.isVisible('#add-panel'), false, 'no add-card form outside a household');
  assert.strictEqual(await page.$$eval('.gs-bn-card', els => els.length), 0, 'outsider sees no cards');
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.session = { user: { id: 'u1', email: 'jimmy@example.com' } }; window.__fakeDb.save(d); });
  step('Benefits: an account outside every household gets no add-card form');

  // Advisers (ADR-029): only their assigned tasks; Home only with the owner's toggle; access can end.
  await page.evaluate(() => {
    const d = window.__fakeDb.load();
    d.users.push({ id: 'u6', email: 'cpa@example.com', password: 'pw' });
    d.household_members.push({ household_id: 'h1', user_id: 'u6', role: 'adviser', email: 'cpa@example.com', display_name: 'Pat',
      adviser_label: 'CPA', can_view_homes: false, access_until: null, created_at: '2026-10-03T00:00:00Z' });
    d.household_tasks.push({ id: 't-cpa', household_id: 'h1', title: 'Send 1099s', status: 'todo', completed_at: null, due_at: null, assigned_to: 'u6', created_by: 'u1' });
    d.user_household_context = d.user_household_context.filter((c) => c.user_id !== 'u6');
    d.session = { user: { id: 'u6', email: 'cpa@example.com' } };
    window.__fakeDb.save(d);
  });
  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForURL(/\/core\/tasks\/index\.html/);
  await page.waitForSelector('.gs-task');
  assert.deepStrictEqual(await page.$$eval('#open .gs-task-title', (els) => els.map((e) => e.textContent)), ['Send 1099s'], 'adviser sees only their task');
  assert.strictEqual(await page.isVisible('#add-panel'), false, 'adviser cannot add tasks');
  assert.strictEqual(await page.$$eval('#open .gs-task-who', (els) => els.length), 0, 'adviser cannot reassign');
  const nav = await page.$$eval('.gs-topnav a[data-key]', (els) => els.map((e) => e.dataset.key));
  assert.deepStrictEqual(nav, ['tasks'], 'adviser nav shows only Tasks: ' + nav);
  assert.strictEqual(await page.$$eval('.gs-genie-fab', (els) => els.length), 0, 'no Genie for advisers');
  await page.click('#open .gs-task input[type=checkbox]');
  await page.waitForSelector('#done-panel:not([hidden])');
  assert.strictEqual(await page.evaluate(() => !!window.__fakeDb.load().household_tasks.find((t) => t.id === 't-cpa').completed_at), true, 'adviser completed their task');
  step('Adviser: dashboard goes to Tasks; only their task, no add, assign or Genie; they can complete it');

  for (const url of ['/modules/grocery/index.html', '/modules/benefits/index.html', '/modules/home/index.html']) {
    await page.goto(BASE + url);
    await page.waitForSelector('.gs-blocked');
    assert.ok(/Not available to advisers/.test(await page.textContent('.gs-blocked')), url + ' is blocked for advisers');
  }
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_members.find((m) => m.user_id === 'u6').can_view_homes = true; window.__fakeDb.save(d); });
  await page.goto(BASE + '/modules/home/index.html');
  await page.waitForFunction(() => /view only/.test(document.querySelector('#household-label').textContent));
  assert.strictEqual(await page.$$eval('.gs-upkeep-actions', (els) => els.length), 0, 'adviser cannot mark upkeep done');
  assert.strictEqual(await page.$$eval('.gs-blocked', (els) => els.length), 0, 'Home opens once the owner allows it');
  step('Adviser: grocery, Benefits blocked; Home only with the owner’s toggle, and read-only');

  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_members.find((m) => m.user_id === 'u6').access_until = '2020-01-01'; window.__fakeDb.save(d); });
  await page.goto(BASE + '/core/tasks/index.html');
  await page.waitForSelector('.gs-blocked');
  assert.ok(/access as an adviser ended/.test(await page.textContent('.gs-blocked')), 'expired adviser is told access ended');
  step('Adviser: after the end date the app says access ended');

  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_members.find((m) => m.user_id === 'u6').access_until = null; d.session = { user: { id: 'u1', email: 'jimmy@example.com' } }; window.__fakeDb.save(d); });
  await page.goto(BASE + '/core/settings/index.html');
  await page.waitForFunction(() => /CPA/.test(document.querySelector('#members').textContent));
  assert.ok(/CPA · homes and vehicles/.test(await page.textContent('#members')), 'owner sees the adviser with their access');
  await page.selectOption('#i-role', 'adviser');
  assert.strictEqual(await page.isVisible('#i-adviser'), true, 'adviser fields appear in the invite form');
  await page.goto(BASE + '/core/tasks/index.html');
  await page.waitForFunction(() => document.querySelectorAll('#t-who option').length > 1);
  assert.ok((await page.$$eval('#t-who option', (els) => els.map((e) => e.textContent))).includes('Pat (CPA)'), 'owner can assign tasks to the adviser');
  step('Owner: sees the adviser’s access, can invite advisers and assign them tasks');

  // Vendors & staff (0020, ADR-030)
  await page.goto(BASE + '/modules/home/index.html');
  await page.waitForSelector('#vendor-panel:not([hidden]) .gs-vendor-empty');
  await page.click('#vendor-add');
  await page.fill('#v-name', 'Joe’s HVAC');
  await page.fill('#v-trade', 'HVAC');
  await page.fill('#v-phone', '(630) 555-0142 x12');
  await page.fill('#v-notes', 'Gate code 4821');
  await page.click('#v-save');
  await page.waitForFunction(() => /Leave codes, PINs and passwords out/.test(document.querySelector('#status').textContent));
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_vendors.length), 0, 'a gate code in notes is never saved');
  await page.fill('#v-notes', 'Ask for Rick.');
  await page.click('#v-save');
  await page.waitForFunction(() => /Joe’s HVAC was added/.test(document.querySelector('#status').textContent));
  assert.strictEqual(await page.getAttribute('.gs-vendor:has-text("Joe’s HVAC") a[aria-label^="Call"]', 'href'), 'tel:6305550142', 'call link drops the extension');
  await page.click('#vendor-add');
  await page.click('#v-kind [data-kind=staff]');
  await page.fill('#v-name', 'Maria');
  await page.fill('#v-trade', 'Housekeeper');
  await page.click('#v-save');
  await page.waitForFunction(() => /Maria was added/.test(document.querySelector('#status').textContent));
  assert.ok(/Staff · Housekeeper/.test(await page.textContent('.gs-vendor:has-text("Maria")')), 'staff are labelled');
  const firstItem = await page.$('.gs-asset li.gs-upkeep');
  const firstTitle = await firstItem.$eval('.gs-task-title', (e) => e.textContent);
  const joeId = await page.evaluate(() => window.__fakeDb.load().household_vendors.find((v) => v.kind === 'vendor').id);
  await (await firstItem.$('.gs-upkeep-who')).selectOption(joeId);
  await page.waitForFunction(() => /Joe’s HVAC does it/.test(document.querySelector('#status').textContent));
  assert.ok(await page.$('.gs-asset li.gs-upkeep a.gs-upkeep-vendor[href="tel:6305550142"]'), 'the upkeep row shows who does it, with a call link');
  assert.ok((await page.textContent('.gs-vendor:has-text("Joe’s HVAC")')).includes(firstTitle), 'the vendor lists the jobs they do');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Home with vendors fits a phone');
  await page.screenshot({ path: path.join(OUT, 'home-vendors-phone.png'), fullPage: true });
  await page.setViewportSize({ width: 1100, height: 800 });
  step('Vendors: code in notes refused; vendor and staff added; tap to call; upkeep names who does it; fits a phone');

  await page.evaluate(() => { const d = window.__fakeDb.load(); d.session = { user: { id: 'u6', email: 'cpa@example.com' } }; window.__fakeDb.save(d); });
  await page.goto(BASE + '/modules/home/index.html');
  await page.waitForFunction(() => document.querySelectorAll('.gs-vendor').length === 2);
  assert.strictEqual(await page.isVisible('#vendor-add'), false, 'adviser cannot add vendors');
  assert.strictEqual(await page.$$eval('.gs-vendor .gs-link-btn', (els) => els.length), 0, 'adviser cannot edit or remove vendors');
  assert.strictEqual(await page.$$eval('.gs-upkeep-who', (els) => els.length), 0, 'adviser cannot change who does upkeep');
  assert.ok(await page.$('.gs-vendor a[href^="tel:"]'), 'adviser with the homes toggle can call a vendor');
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.session = { user: { id: 'u1', email: 'jimmy@example.com' } }; window.__fakeDb.save(d); });
  await page.goto(BASE + '/modules/home/index.html');
  await page.waitForSelector('.gs-vendor:has-text("Maria")');
  page.once('dialog', (d) => d.accept());
  await page.click('.gs-vendor:has-text("Maria") button:has-text("Remove")');
  await page.waitForFunction(() => /Maria was removed/.test(document.querySelector('#status').textContent));
  assert.strictEqual(await page.$$eval('.gs-vendor', (els) => els.length), 1, 'removed staff leave the list');
  step('Vendors: adviser with homes access reads and calls only; owner removes staff');

  // Activity log (0021, ADR-031)
  await page.goto(BASE + '/core/settings/index.html');
  await page.waitForSelector('#activity-panel:not([hidden]) .gs-activity-row');
  const activity = await page.$$eval('.gs-activity-text', (els) => els.map((e) => e.textContent));
  assert.ok(activity.includes('Jimmy added vendor “Joe’s HVAC” (HVAC)'), 'vendor added is logged: ' + activity.join(' | '));
  assert.ok(activity.includes('Jimmy removed staff “Maria” (Housekeeper)'), 'staff removed is logged');
  assert.ok(activity.some((t) => /^Jimmy set Joe’s HVAC to do /.test(t)), 'upkeep vendor is logged');
  assert.ok(activity.every((t) => !/555|Rick/.test(t)), 'no phone numbers or notes in the log');
  assert.strictEqual(await page.textContent('.gs-activity-day'), 'Today');
  await page.selectOption('#activity-who', 'system');
  await page.waitForFunction(() => /Nothing recorded yet/.test(document.querySelector('#activity').textContent));
  await page.selectOption('#activity-who', 'u1');
  await page.waitForSelector('.gs-activity-row');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_activity.length > 0), true);
  await page.screenshot({ path: path.join(OUT, 'settings-activity.png'), fullPage: true });
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_members.find((m) => m.user_id === 'u1' && m.household_id === 'h1').role = 'assistant'; window.__fakeDb.save(d); });
  await page.goto(BASE + '/core/settings/index.html');
  await page.waitForSelector('#members li');
  await page.waitForTimeout(200);
  assert.strictEqual(await page.isVisible('#activity-panel'), false, 'assistants do not see the activity log');
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_members.find((m) => m.user_id === 'u1' && m.household_id === 'h1').role = 'owner'; window.__fakeDb.save(d); });
  step('Activity: owner sees who did what by day, filter by person or GenieSphere; assistants do not see it');

  // Setup checklist: done steps tick off; hidden stays hidden; assistants never see it.
  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForFunction(() => document.querySelector('#household-name').textContent === 'Nguyen Home');
  await page.waitForTimeout(300);
  assert.strictEqual(await page.isVisible('#setup'), false, 'a fully set-up household shows no checklist');
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_vendors.forEach(v => { v.active = false; }); window.__fakeDb.save(d); });
  await page.reload();
  await page.waitForSelector('#setup:not([hidden])');
  assert.strictEqual(await page.textContent('#setup-count'), '5 of 6', 'only the vendors step is left');
  assert.strictEqual(await page.textContent('.gs-setup-step.is-next .gs-item-title'), 'Add your vendors and staff');
  assert.strictEqual(await page.$$eval('.gs-setup-step.is-done', els => els.length), 5);
  await page.screenshot({ path: path.join(OUT, 'dashboard-setup.png'), fullPage: false });
  await page.click('#setup-hide');
  await page.waitForFunction(() => document.querySelector('#setup').hidden);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#household-name').textContent === 'Nguyen Home');
  await page.waitForTimeout(300);
  assert.strictEqual(await page.isVisible('#setup'), false, 'hidden stays hidden');
  assert.ok(await page.evaluate(() => window.__fakeDb.load().household_member_prefs.some(p => p.user_id === 'u1' && p.household_id === 'h1' && p.setup_hidden_at)), 'hide saved for this person and household');
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_member_prefs = []; d.household_members.find(m => m.user_id === 'u1' && m.household_id === 'h1').role = 'assistant'; window.__fakeDb.save(d); });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#household-name').textContent === 'Nguyen Home');
  await page.waitForTimeout(300);
  assert.strictEqual(await page.isVisible('#setup'), false, 'assistants never see the checklist');
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_members.find(m => m.user_id === 'u1' && m.household_id === 'h1').role = 'owner'; window.__fakeDb.save(d); });
  step('setup checklist: done steps tick off, the next one is highlighted; Hide is remembered; assistants never see it');

  // Homes & vehicles: edit, remove, duplicate names (0026, ADR-040).
  await page.goto(BASE + '/modules/home/index.html');
  await page.waitForSelector('.gs-asset');
  const truck = await page.evaluate(() => window.__fakeDb.load().household_assets.find(a => a.name === 'F-150' && a.active !== false));
  assert.ok(truck, 'the F-150 from earlier is there');
  assert.ok(await page.isVisible('#asset-' + truck.id + ' .gs-asset-edit'), 'each home or vehicle has an Edit button');
  // Adding the same vehicle again is caught as you type, and refused.
  await page.click('#kind [data-kind=vehicle]');
  await page.fill('#as-name', 'f150');
  await page.waitForSelector('#as-dup:not([hidden])');
  assert.match(await page.textContent('#as-dup'), /You already have “F-150”/);
  const before = await page.evaluate(() => window.__fakeDb.load().household_assets.length);
  await page.click('#as-btn');
  assert.match(await page.textContent('#status'), /already have “F-150”/);
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_assets.length), before, 'no duplicate saved');
  await page.fill('#as-name', 'F-150 (Lan’s)');
  assert.strictEqual(await page.isVisible('#as-dup'), false, 'a distinguishing word clears the warning');
  await page.fill('#as-name', '');
  // Edit: same form, kind locked, saves in place.
  await page.click('#asset-' + truck.id + ' .gs-asset-edit');
  await page.waitForFunction(() => document.querySelector('#asset-panel-title').textContent === 'Edit F-150');
  assert.strictEqual(await page.inputValue('#as-name'), 'F-150');
  assert.strictEqual(await page.inputValue('#as-usage'), 'business');
  assert.strictEqual(await page.inputValue('#as-owner'), 'Victoria Nails');
  assert.ok(await page.$eval('#kind [data-kind=place]', b => b.disabled), 'a vehicle can\u2019t turn into a home');
  await page.fill('#as-name', 'Work truck');
  await page.fill('#as-desc', '2021 Ford F-150 XLT');
  await page.click('#as-btn');
  await page.waitForFunction(() => /Saved Work truck/.test(document.querySelector('#status').textContent));
  const edited = await page.evaluate((id) => window.__fakeDb.load().household_assets.find(a => a.id === id), truck.id);
  assert.deepStrictEqual([edited.name, edited.description, edited.usage, edited.owner_label], ['Work truck', '2021 Ford F-150 XLT', 'business', 'Victoria Nails']);
  assert.strictEqual(await page.textContent('#asset-' + truck.id + ' .gs-panel-title'), 'Work truck');
  assert.strictEqual(await page.textContent('#asset-panel-title'), 'Add another home, vehicle or person', 'the form goes back to adding');
  // A duplicate made before this check is flagged; Edit → Remove clears it.
  await page.evaluate(() => { const d = window.__fakeDb.load(); const home = d.household_assets.find(a => a.kind === 'place' && a.active !== false);
    d.household_assets.push({ id: 'dup-home', household_id: home.household_id, kind: 'place', name: home.name.toUpperCase(), description: null, usage: 'personal', owner_label: null, active: true, created_at: '2026-11-11T00:00:00Z' });
    window.__fakeDb.save(d); });
  await page.reload();
  await page.waitForSelector('#dup-note:not([hidden])');
  assert.match(await page.textContent('#dup-note'), /You have two of “Main house”/i);
  assert.ok(await page.isVisible('#asset-dup-home .gs-pill.warn'), 'both cards say they share a name');
  await page.click('#asset-dup-home .gs-asset-edit');
  await page.waitForSelector('#as-remove:not([hidden])');
  assert.strictEqual(await page.textContent('#as-remove'), 'Remove home');
  await page.click('#as-btn');
  assert.match(await page.textContent('#as-dup'), /already have “Main house”/, 'saving an old duplicate unchanged still asks to rename it');
  page.once('dialog', d => { assert.match(d.message(), /^Remove MAIN HOUSE\?/); d.accept(); });
  await page.click('#as-remove');
  await page.waitForFunction(() => /Removed MAIN HOUSE/.test(document.querySelector('#status').textContent));
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_assets.find(a => a.id === 'dup-home').active), false);
  assert.strictEqual(await page.isVisible('#dup-note'), false, 'no duplicates left');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#asset-' + truck.id + ' .gs-asset-edit');
  await page.waitForSelector('#as-remove:not([hidden])');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the edit form fits a phone');
  assert.ok(await page.evaluate((id) => document.getElementById('asset-' + id).nextElementSibling.id === 'asset-panel', truck.id), 'the form opens right under the card');
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, 'home-edit-phone.png'), fullPage: false });
  await page.click('#as-cancel');
  await page.setViewportSize({ width: 1100, height: 800 });
  step('Homes & vehicles: Edit in place (kind locked), Remove from Edit, duplicates caught as you type and refused, old ones flagged');

  // Family documents (0028, ADR-042): a person, their passport by exact expiry date, renewed, date corrected.
  await page.click('#kind [data-kind=person]');
  assert.ok(await page.$eval('#as-usage-wrap', e => e.hidden), 'a person has no Personal/Business choice');
  assert.strictEqual(await page.textContent('#as-btn'), 'Next: choose documents');
  await page.fill('#as-name', 'Lan');
  await page.fill('#as-desc', 'Daughter');
  await page.click('#as-btn');
  await page.waitForFunction(() => document.querySelector('#setup-title').textContent === 'Which documents does Lan have?');
  assert.ok(await page.isChecked('#setup-list input[aria-label="Passport"]'), 'passport is picked by default');
  assert.ok(await page.isChecked('#setup-list input[aria-label="Driver’s license"]'), 'so is the license');
  assert.strictEqual(await page.$$eval('#setup-list input[type=date]', els => els.length), 4, 'every document asks for its exact expiry date');
  await page.fill('#setup-list input[aria-label="Expires: Passport"]', '2027-06-03');
  await page.click('#start-btn');
  await page.waitForFunction(() => /Lan is set up.*Skipped \(no date yet\): Driver’s license/.test(document.querySelector('#status').textContent));
  const lan = await page.evaluate(() => window.__fakeDb.load().household_assets.find(a => a.kind === 'person' && a.name === 'Lan'));
  const pp = await page.evaluate((id) => window.__fakeDb.load().home_maintenance_items.filter(i => i.asset_id === id), lan.id);
  assert.strictEqual(pp.length, 1, 'only the dated document is tracked');
  assert.deepStrictEqual([pp[0].template_key, pp[0].next_due, pp[0].every_days, pp[0].lead_days, pp[0].is_renewal, pp[0].term_from_renewal],
    ['passport', '2027-06-03', 3650, 270, true, true]);
  assert.ok(!Object.keys(pp[0]).some(k => /number|num/.test(k)), 'no document number is stored');
  assert.ok(await page.evaluate(() => window.__fakeDb.load().household_tasks.some(t => t.title === 'Passport · Lan' && !t.completed_at)),
    'a passport 7 months out already has a task (many countries need 6 months left)');
  assert.strictEqual(await page.textContent('#asset-' + lan.id + ' .gs-upkeep .gs-pill'), 'Renew now · expires Jun 3, 2027');
  assert.ok(await page.isVisible('#asset-' + lan.id + ' .gs-panel-icon svg'), 'a person card has its icon');
  assert.strictEqual(await page.$$eval('#asset-' + lan.id + ' .gs-upkeep-who', els => els.length), 0, 'documents have no vendor picker');
  await page.click('#asset-' + lan.id + ' .gs-upkeep button:has-text("Renewed")');
  await page.waitForFunction(() => /Passport: renewed\. Next expiry .*change it here/.test(document.querySelector('#status').textContent));
  const renewed = await page.evaluate((id) => window.__fakeDb.load().home_maintenance_items.find(i => i.asset_id === id), lan.id);
  assert.strictEqual(renewed.next_due, await page.evaluate(() => GenieSphere.home.addDays(GenieSphere.home.today(), 3650)),
    'a renewed passport runs 10 years from today, not from the old expiry');
  assert.ok(await page.evaluate(() => !window.__fakeDb.load().household_tasks.some(t => t.title === 'Passport · Lan' && !t.completed_at)), 'its task closed');
  assert.match(await page.textContent('#asset-' + lan.id + ' .gs-upkeep .gs-task-meta'), /^Valid 10 years · renewed /);
  await page.fill('#asset-' + lan.id + ' input.gs-upkeep-date', '2036-10-30');
  await page.waitForFunction(() => /Passport: expires Oct 30, 2036/.test(document.querySelector('#status').textContent));
  assert.strictEqual(await page.evaluate((id) => window.__fakeDb.load().home_maintenance_items.find(i => i.asset_id === id).next_due, lan.id), '2036-10-30',
    'the date from the new passport can be corrected');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Home with a person fits a phone');
  await page.$eval('#asset-' + lan.id, el => el.scrollIntoView());
  await page.screenshot({ path: path.join(OUT, 'home-person-phone.png'), fullPage: false });
  await page.setViewportSize({ width: 1100, height: 800 });
  step('Family documents: a person, passport by exact date (no number), flagged 9 months ahead, renewed from today, date corrected');

  // Approvals inbox (0025, ADR-039): the Genies suggest; the owner approves, writes the vendor message, dismisses.
  await page.evaluate(() => {
    const d = window.__fakeDb.load();
    d.household_tasks.push({ id: 't-agent', household_id: 'h1', title: 'Return library books', status: 'todo', completed_at: null, assigned_to: null, due_at: '2026-11-05T12:00:00Z' },
      { id: 't-agent2', household_id: 'h1', title: 'Wash the car', status: 'todo', completed_at: null, assigned_to: null, due_at: '2026-11-06T12:00:00Z' });
    d.household_vendors.push({ id: 'v-agent', household_id: 'h1', kind: 'vendor', name: 'Mike HVAC', trade: 'HVAC', phone: '(630) 555-0100 x12', email: null, active: true });
    d.home_maintenance_items.push({ id: 'i-agent', household_id: 'h1', title: 'Furnace filter', every_days: 90, next_due: '2026-11-15', active: true, vendor_id: 'v-agent' });
    const base = { status: 'pending', created_at: '2026-11-11T10:40:00Z' };
    d.household_suggestions.push(
      Object.assign({ id: 'sg1', household_id: 'h1', agent: 'chores', kind: 'chores.assign', title: 'Give “Return library books” to Jimmy',
        detail: '6 days overdue and nobody has it. Jimmy has the fewest open tasks.', payload: { taskId: 't-agent', userId: 'u1', fromUserId: '' } }, base),
      Object.assign({ id: 'sg2', household_id: 'h1', agent: 'chores', kind: 'chores.routine', title: 'Make “Water the lawn” a routine',
        detail: 'Done 3 times since Oct 24. Every Sat would keep it on the list without anyone adding it.',
        payload: { title: 'Water the lawn', kind: 'weekly', weekdays: [6], monthDay: null, userId: null, label: 'Every Sat' } }, base),
      Object.assign({ id: 'sg3', household_id: 'h1', agent: 'upkeep', kind: 'upkeep.book_vendor', title: 'Book Mike HVAC: Furnace filter',
        detail: 'Due Sun, Nov 15', payload: { itemId: 'i-agent', vendorId: 'v-agent', due: '2026-11-15' } }, base),
      Object.assign({ id: 'sg4', household_id: 'h1', agent: 'chores', kind: 'chores.assign', title: 'Give “Wash the car” to Jimmy',
        detail: '5 days overdue and nobody has it.', payload: { taskId: 't-agent2', userId: 'u1', fromUserId: '' } }, base),
      Object.assign({ id: 'sg5', household_id: 'h2', agent: 'chores', kind: 'chores.assign', title: 'Other household', detail: '', payload: {} }, base));
    d.agentRuns = 0;
    window.__fakeDb.save(d);
  });
  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForSelector('#inbox:not([hidden]) .gs-inbox-item');
  assert.strictEqual(await page.$$eval('#inbox-list > li', els => els.length), 4, 'this household\u2019s 4 suggestions, not the other household\u2019s');
  assert.strictEqual(await page.textContent('#inbox-count'), '4 suggestions');
  assert.ok(await page.evaluate(() => window.__fakeDb.load().agentRuns >= 1), 'opening the dashboard runs the agents for the household');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_tasks.find(t => t.id === 't-agent').assigned_to), null, 'nothing changed before Approve');
  await page.screenshot({ path: path.join(OUT, 'dashboard-inbox.png'), fullPage: false });
  const item = (n) => '#inbox-list > li:nth-child(' + n + ')';
  await page.click(item(1) + ' button:has-text("Approve")');
  await page.waitForSelector(item(1) + '.is-decided');
  assert.match(await page.textContent(item(1) + ' .gs-inbox-note'), /on their list/);
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_tasks.find(t => t.id === 't-agent').assigned_to), 'u1', 'approve assigns the task');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_suggestions.find(x => x.id === 'sg1').status), 'approved');
  await page.click(item(2) + ' button:has-text("Approve")');
  await page.waitForSelector(item(2) + '.is-decided');
  assert.strictEqual(await page.textContent(item(2) + ' .gs-inbox-note'), '✓ Routine added: every Sat.');
  const lawn = await page.evaluate(() => window.__fakeDb.load().household_routines.find(r => r.title === 'Water the lawn'));
  assert.ok(lawn && lawn.kind === 'weekly' && JSON.stringify(lawn.weekdays) === '[6]', 'approve adds the routine');
  // Vendor message: the plain template when AI isn't available, then the AI's.
  await page.evaluate(() => { window.GenieSphere.ai.request = async () => { throw new Error('busy'); }; });
  await page.click(item(3) + ' button:has-text("Write the message")');
  await page.waitForSelector(item(3) + ' .gs-inbox-text');
  assert.match(await page.inputValue(item(3) + ' .gs-inbox-text'), /^Hi Mike, our furnace filter is due around .*Could you come by that week\?/);
  assert.match(await page.getAttribute(item(3) + ' a:has-text("Open in Messages")', 'href'), /^sms:6305550100\?&body=Hi%20Mike/, 'texts the vendor\u2019s number, without the extension');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_suggestions.find(x => x.id === 'sg3').status), 'pending', 'writing it decides nothing');
  await page.click(item(3) + ' button:has-text("Not now")');
  await page.evaluate(() => { window.GenieSphere.ai.request = async (o) => ({ ok: true, result: { channel: 'text', subject: '', body: 'Hi Mike, this is Jimmy. Our furnace filter is due mid-November. Which day works for you? Thanks, Jimmy' }, _task: o.task }); });
  await page.click(item(3) + ' button:has-text("Write the message")');
  await page.waitForFunction((sel) => /which day works/i.test((document.querySelector(sel) || {}).value || ''), item(3) + ' .gs-inbox-text');
  await page.fill(item(3) + ' .gs-inbox-text', 'Hi Mike, could you come Tuesday?');
  assert.match(await page.getAttribute(item(3) + ' a:has-text("Open in Messages")', 'href'), /body=Hi%20Mike%2C%20could%20you%20come%20Tuesday%3F$/, 'the link follows edits');
  await page.click(item(3) + ' button:has-text("Copy")');
  await page.waitForSelector(item(3) + '.is-decided');
  assert.match(await page.textContent(item(3) + ' .gs-inbox-note'), /Copied/);
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_suggestions.find(x => x.id === 'sg3').status), 'approved');
  await page.click(item(4) + ' button:has-text("Dismiss")');
  await page.waitForSelector(item(4) + '.is-decided');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_suggestions.find(x => x.id === 'sg4').status), 'dismissed');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_tasks.find(t => t.id === 't-agent2').assigned_to), null, 'dismiss changes nothing');
  assert.strictEqual(await page.textContent('#inbox-count'), 'All done');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the inbox fits a phone');
  await page.screenshot({ path: path.join(OUT, 'dashboard-inbox-phone.png'), fullPage: true });
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#household-name').textContent === 'Nguyen Home');
  await page.waitForTimeout(300);
  assert.strictEqual(await page.isVisible('#inbox'), false, 'nothing pending: no inbox');
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_suggestions.push({ id: 'sg6', household_id: 'h1', agent: 'chores', kind: 'chores.assign', title: 'For adults only', detail: '', payload: {}, status: 'pending', created_at: '2026-11-11T10:40:00Z' });
    d.household_members.find(m => m.user_id === 'u1' && m.household_id === 'h1').role = 'assistant'; d.agentRuns = 0; window.__fakeDb.save(d); });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#household-name').textContent === 'Nguyen Home');
  await page.waitForTimeout(300);
  assert.strictEqual(await page.isVisible('#inbox'), false, 'assistants don\u2019t see the inbox');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().agentRuns), 0, 'nor run the agents');
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_members.find(m => m.user_id === 'u1' && m.household_id === 'h1').role = 'owner';
    d.household_suggestions = d.household_suggestions.filter(x => x.id !== 'sg6'); window.__fakeDb.save(d); });
  step('Approvals inbox: suggestions change nothing until approved; assign, routine, vendor message (template, AI, edited), dismiss; adults only; fits a phone');

  // Finance Genie (0027, ADR-041): private card-credit suggestions.
  await page.evaluate(() => {
    const d = window.__fakeDb.load();
    let card = (d.benefits_user_cards || []).find(c => c.owner_user_id === 'u1' && !c.archived_at);
    if (!card) { card = { id: 'card-fin', owner_user_id: 'u1', household_id: 'h1', product_id: 'p-amex', nickname: 'Platinum', usage: 'personal', archived_at: null, created_at: '2026-11-01T00:00:00Z' }; d.benefits_user_cards.push(card); }
    const base = { status: 'pending', created_at: '2026-11-11T13:00:00Z', household_id: 'h1', agent: 'finance', kind: 'finance.credit_expiring' };
    d.household_suggestions.push(
      Object.assign({ id: 'fin1', for_user_id: 'u1', title: 'Use $15.00 of Uber Cash on Platinum', detail: 'Ends in 3 days (last day Nov 30).',
        payload: { cardId: card ? card.id : null, benefitKey: 'uber_cash', lastDay: '2026-11-30', remainingCents: 1500 } }, base),
      Object.assign({ id: 'fin2', for_user_id: 'u1', title: 'Use $100.00 of Resy credit on Platinum', detail: 'Ends in 6 days.',
        payload: { cardId: card ? card.id : null, benefitKey: 'resy', lastDay: '2026-12-31', remainingCents: 10000 } }, base),
      Object.assign({ id: 'fin3', for_user_id: 'u-someone-else', title: 'Someone else\u2019s credit', detail: '', payload: {} }, base));
    window.__fakeDb.save(d);
    window.__finCard = card ? card.id : null;
  });
  const finCard = await page.evaluate(() => { const d = window.__fakeDb.load(); const c = (d.benefits_user_cards || []).find(x => x.owner_user_id === 'u1' && !x.archived_at); return c ? c.id : null; });
  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForSelector('#inbox:not([hidden]) .gs-inbox-item');
  const finTitles = await page.$$eval('#inbox-list .gs-item-title', els => els.map(e => e.textContent));
  assert.ok(finTitles.includes('Use $15.00 of Uber Cash on Platinum') && !finTitles.some(t => /Someone else/.test(t)), 'my credits, not anyone else\u2019s');
  const fin = (id) => '#inbox-list > li:has(.gs-item-title:text-is("' + id + '"))';
  assert.ok(await page.isVisible(fin('Use $15.00 of Uber Cash on Platinum') + ' .gs-inbox-private'), 'marked private');
  assert.strictEqual(await page.textContent(fin('Use $15.00 of Uber Cash on Platinum') + ' .gs-inbox-agent'), 'Finance Genie');
  await page.click(fin('Use $100.00 of Resy credit on Platinum') + ' button:has-text("Remind me in 2 days")');
  await page.waitForFunction(() => /comes back in 2 days/.test(document.querySelector('#inbox-list').textContent));
  const snoozed = await page.evaluate(() => window.__fakeDb.load().household_suggestions.find(x => x.id === 'fin2'));
  assert.ok(snoozed.status === 'pending' && snoozed.snoozed_until, 'snoozed, still open');
  await page.reload();
  await page.waitForSelector('#inbox:not([hidden]) .gs-inbox-item');
  assert.strictEqual(await page.$(fin('Use $100.00 of Resy credit on Platinum')), null, 'a snoozed credit stays out of the inbox for 2 days');
  await page.click(fin('Use $15.00 of Uber Cash on Platinum') + ' button:has-text("I used it")');
  await page.waitForURL(/\/modules\/benefits\/index\.html/);
  assert.ok(finCard && page.url().endsWith('#card-' + finCard), 'opens that card in Benefits');
  await page.waitForSelector('#card-' + finCard);
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_suggestions.find(x => x.id === 'fin1').status), 'approved');
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_suggestions = d.household_suggestions.filter(x => x.agent !== 'finance'); window.__fakeDb.save(d); });
  step('Finance Genie: private credit suggestions; snooze hides for 2 days; I used it opens the card in Benefits');

  // Insurance Genie mission (0029, ADR-043): shop the car insurance renewal.
  await page.evaluate(() => {
    const d = window.__fakeDb.load();
    d.household_assets.push({ id: 'car-a', household_id: 'h1', kind: 'vehicle', name: 'Tesla', description: '2024 Tesla Model Y', usage: 'personal', active: true },
      { id: 'car-b', household_id: 'h1', kind: 'vehicle', name: 'Van', description: 'Sprinter van', usage: 'business', active: true });
    d.home_maintenance_items.push({ id: 'ins-a', household_id: 'h1', asset_id: 'car-a', title: 'Car insurance', template_key: 'insurance', is_renewal: true, every_days: 182, next_due: '2026-12-10', active: true },
      { id: 'ins-b', household_id: 'h1', asset_id: 'car-b', title: 'Car insurance', template_key: 'insurance', is_renewal: true, every_days: 182, next_due: '2026-12-10', active: true });
    d.household_vendors.push({ id: 'v-sara', household_id: 'h1', kind: 'vendor', name: 'Sara Lee', trade: 'Insurance agent', company: 'Lee Insurance', email: 'sara@example.com', active: true },
      { id: 'v-tom', household_id: 'h1', kind: 'vendor', name: 'Tom Ortiz', trade: 'Insurance agent', email: 'tom@example.com', active: true });
    d.household_suggestions.push({ id: 'ins1', household_id: 'h1', agent: 'insurance', kind: 'insurance.start_mission', status: 'pending', created_at: '2026-11-11T10:42:00Z',
      title: 'Shop car insurance before it renews Dec 10', detail: '2024 Tesla Model Y and Sprinter van. I’ll put together a quote packet and draft requests to your agents; you send each one from your own Mail.',
      payload: { due: '2026-12-10', itemIds: ['ins-a', 'ins-b'], vehicles: ['2024 Tesla Model Y', 'Sprinter van'] } });
    window.__fakeDb.save(d);
  });
  await page.goto(BASE + '/core/dashboard/index.html');
  const insRow = '#inbox-list > li:has-text("Shop car insurance")';
  await page.waitForSelector(insRow);
  assert.match(await page.textContent(insRow + ' .gs-inbox-agent'), /Insurance Genie/);
  await page.click(insRow + ' button:has-text("Start mission")');
  await page.waitForURL(/\/core\/agents\/mission\.html\?id=/);
  await page.waitForSelector('#packet-panel:not([hidden])');
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_suggestions.find(x => x.id === 'ins1').status), 'approved', 'starting approves the suggestion');
  assert.match(await page.textContent('#mission-label'), /Renews December 10, 2026 · 2024 Tesla Model Y, Sprinter van \(business use\)/);
  assert.strictEqual(await page.textContent('#steps li[aria-current="step"]'), 'Packet');
  // Packet: never-store numbers are refused.
  await page.fill('#p-insurer', 'State Farm');
  await page.fill('#p-premium', '1,840');
  await page.fill('#p-coverage', 'Same as now, VIN 5YJ3E1EA7KF317000');
  await page.click('#p-save');
  await page.waitForFunction(() => /Leave out license, policy and VIN numbers/.test(document.getElementById('status').textContent));
  assert.strictEqual(await page.evaluate(() => Object.keys(window.__fakeDb.load().household_missions[0].data.packet).length), 0, 'nothing saved');
  await page.fill('#p-coverage', '250/500 liability, $500 deductible');
  await page.click('#p-save');
  await page.waitForFunction(() => /Packet saved/.test(document.getElementById('status').textContent));
  const packet = await page.evaluate(() => window.__fakeDb.load().household_missions[0].data.packet);
  assert.strictEqual(packet.premiumCents, 184000);
  assert.strictEqual(packet.termDays, 182);
  assert.deepStrictEqual(packet.drivers, ['Jimmy', 'Lan', 'Spouse'], 'drivers default to the household’s adults; family documents people are listed, unticked');
  assert.strictEqual(await page.textContent('#steps li[aria-current="step"]'), 'Agents');
  // Agents: insurance agents only; AI writes the first request.
  await page.evaluate(() => {
    document.addEventListener('click', (e) => { const a = e.target.closest('a[href^="mailto:"]'); if (a) { window.__mailto = a.href; e.preventDefault(); } }, true);
    window.GenieSphere.ai.request = async (o) => ({ ok: true, result: { channel: 'email', subject: 'Auto quote for Dec 10', body: 'Hi Sara, our two cars renew Dec 10 with State Farm. Could you quote 6 months? Thanks, Jimmy' }, _task: o.task, _input: o.input });
  });
  assert.deepStrictEqual(await page.$$eval('#agent-add option', os => os.map(o => o.textContent)), ['Sara Lee · Insurance agent', 'Tom Ortiz · Insurance agent'], 'agents with an email; Mike (no email) is left out');
  await page.click('#agent-add button');
  await page.waitForSelector('#requests li:has-text("Sara Lee")');
  await page.click('#requests li:has-text("Sara Lee") button:has-text("Write request")');
  await page.waitForSelector('#requests li:has-text("Sara Lee") textarea');
  assert.match(await page.inputValue('#requests li:has-text("Sara Lee") textarea'), /Could you quote 6 months/);
  assert.match(await page.textContent('#requests li:has-text("Sara Lee") .gs-inbox-note'), /Written by Genie/);
  await page.fill('#requests li:has-text("Sara Lee") textarea', 'Hi Sara, could you quote our two cars?');
  await page.click('#requests li:has-text("Sara Lee") a:has-text("Open in Mail")');
  await page.waitForSelector('#requests li:has-text("Sara Lee") .gs-pill:text-matches("^Sent ")');
  assert.match(await page.evaluate(() => window.__mailto), /^mailto:sara%40example\.com\?subject=Auto%20quote%20for%20Dec%2010&body=Hi%20Sara%2C%20could%20you%20quote%20our%20two%20cars%3F$/, 'opens the edited draft in the user’s own Mail');
  // The template when AI isn't available.
  await page.evaluate(() => { window.GenieSphere.ai.request = async () => { throw new Error('busy'); }; });
  await page.click('#agent-add button');
  await page.waitForSelector('#requests li:has-text("Tom Ortiz")');
  await page.click('#requests li:has-text("Tom Ortiz") button:has-text("Write request")');
  await page.waitForSelector('#requests li:has-text("Tom Ortiz") textarea');
  const tpl = await page.inputValue('#requests li:has-text("Tom Ortiz") textarea');
  assert.match(tpl, /^Hi Tom,\n\nOur auto insurance renews on December 10, 2026 \(currently with State Farm\)/);
  assert.match(tpl, /Vehicles: 2024 Tesla Model Y and Sprinter van \(business use\)\.\nDrivers: Jimmy, Lan and Spouse\./);
  await page.click('#requests li:has-text("Tom Ortiz") a:has-text("Open in Mail")');
  await page.waitForSelector('#requests li:has-text("Tom Ortiz") .gs-pill:text-matches("^Sent ")');
  assert.strictEqual(await page.$('#agent-add select'), null, 'no more agents to add');
  // 3 days without a reply: follow up.
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_missions[0].data.requests.find(r => r.vendorId === "v-tom").sentAt = new Date(Date.now() - 4 * 864e5).toISOString(); window.__fakeDb.save(d); });
  await page.reload();
  await page.waitForSelector('#requests li:has-text("Tom Ortiz") .gs-pill:has-text("Follow up")');
  await page.click('#requests li:has-text("Tom Ortiz") button:has-text("Write follow-up")');
  assert.match(await page.inputValue('#requests li:has-text("Tom Ortiz") textarea'), /Just following up/);
  await page.click('#requests li:has-text("Tom Ortiz") a:has-text("Open in Mail")');
  await page.waitForSelector('#requests li:has-text("Tom Ortiz") .gs-pill:has-text("Followed up")');
  // Quotes and the comparison.
  await page.click('#requests li:has-text("Sara Lee") button:has-text("Add quote")');
  const qf = '#requests li:has-text("Sara Lee") form';
  await page.fill(qf + ' input >> nth=0', 'Chubb');
  await page.fill(qf + ' input >> nth=1', '1,620');
  await page.click(qf + ' button:has-text("Save quote")');
  await page.waitForSelector('#requests li:has-text("Sara Lee") .gs-pill:has-text("Quote in")');
  await page.click('#requests li:has-text("Tom Ortiz") button:has-text("Add quote")');
  const qt = '#requests li:has-text("Tom Ortiz") form';
  await page.fill(qt + ' input >> nth=0', 'Progressive');
  await page.fill(qt + ' input >> nth=1', '3500');
  await page.selectOption(qt + ' select', '365');
  await page.click(qt + ' button:has-text("Save quote")');
  await page.waitForSelector('#requests li:has-text("Tom Ortiz") .gs-pill:has-text("Quote in")');
  const rows = await page.$$eval('#compare > li', ls => ls.map(l => l.textContent));
  assert.strictEqual(rows.length, 3, 'current policy plus 2 quotes');
  assert.match(rows[0], /Now: State Farm.*\$3,680\/yr/);
  assert.match(rows[1], /Chubb Lowest.*Saves \$440 a year.*\$3,240\/yr/);
  assert.match(rows[2], /Progressive.*\$180 a year less|Progressive.*Saves \$180 a year/);
  assert.strictEqual(await page.isChecked('#choices input[value="q:v-sara"]'), true, 'the lowest quote is preselected as quotes come in');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the mission fits a phone');
  await page.screenshot({ path: path.join(OUT, 'mission-phone.png'), fullPage: true });
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.screenshot({ path: path.join(OUT, 'mission.png'), fullPage: true });
  // The dashboard shows where it is.
  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForSelector('#inbox-list > li.gs-inbox-mission');
  assert.match(await page.textContent('#inbox-list > li.gs-inbox-mission'), /Car insurance renews December 10.*2 of 2 sent · 2 quotes in/);
  await page.click('#inbox-list > li.gs-inbox-mission a:has-text("Open mission")');
  await page.waitForSelector('#decide-panel:not([hidden])');
  // Decide: switch to Chubb; both cars' renewals move on 6 months.
  assert.strictEqual(await page.isChecked('#choices input[value="q:v-sara"]'), true, 'the lowest quote is preselected');
  await page.click('#finish');
  await page.waitForSelector('#done-panel:not([hidden])');
  assert.strictEqual(await page.textContent('#done-title'), 'Switching to Chubb');
  assert.match(await page.textContent('#done-text'), /\$1,620 for 6 months\. Next renewal June 10, 2027\..*cancel the old policy/);
  const after = await page.evaluate(() => { const d = window.__fakeDb.load(); return { m: d.household_missions[0], items: d.home_maintenance_items.filter(i => i.id.indexOf('ins-') === 0).map(i => i.next_due) }; });
  assert.strictEqual(after.m.status, 'done');
  assert.deepStrictEqual(after.items, ['2027-06-10', '2027-06-10'], 'both cars renew on the new date');
  assert.ok(!/[0-9]{9,}/.test(JSON.stringify(after.m.data).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '')), 'no long numbers stored');
  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForFunction(() => document.querySelector('#household-name').textContent === 'Nguyen Home');
  await page.waitForTimeout(300);
  assert.strictEqual(await page.$('#inbox-list > li.gs-inbox-mission'), null, 'a finished mission leaves the dashboard');
  step('Insurance mission: start from the inbox, packet (numbers refused), AI and template requests opened in own Mail, follow-up after 3 days, quotes compared per year, finish moves both renewals; fits a phone');

  // Genie Home actions (ADR-044): add a vehicle and its renewal, a passport by date, a vendor, mark upkeep done.
  await page.goto(BASE + '/modules/home/index.html');
  await page.waitForSelector('#assets');
  const homeIds = await page.evaluate(() => { const d = window.__fakeDb.load();
    return { lan: d.household_assets.find(a => a.kind === 'person' && a.name === 'Lan').id, filter: d.home_maintenance_items.find(i => i.id === 'i-agent') }; });
  await page.click('.gs-genie-fab');
  await page.waitForSelector('.gs-genie-sheet:not([hidden]) .gs-genie-send:not([disabled])');
  await page.evaluate((lan) => { window.GenieSphere.ai.request = async () => ({ ok: true, usage: { today: 3, limit: 30 }, result: { reply: 'Tap Approve on each.', proposals: [
    { type: 'home.item.add', assetId: null, assetName: 'Genie Van', assetKind: 'vehicle', key: 'registration', title: 'Registration / plate sticker', everyDays: null, renewal: true, expires: '2027-03-31', lastDone: null },
    { type: 'home.asset.add', kind: 'vehicle', name: 'Genie Van', description: '2023 Ford Transit', business: true },
    { type: 'home.item.add', assetId: lan, assetName: 'Lan', assetKind: 'person', key: 'passport', title: 'Passport', everyDays: null, renewal: true, expires: '2031-04-02', lastDone: null },
    { type: 'vendor.add', kind: 'vendor', name: 'Joe Ruiz', trade: 'Plumber', company: null, phone: '(630) 555-0142', email: null },
    { type: 'home.item.done', itemId: 'i-agent', title: 'Furnace filter', assetName: null, renewal: false }
  ] } }); }, homeIds.lan);
  await page.fill('.gs-genie-sheet .gs-genie-input', 'new van, plates expire end of March; Lan’s passport expires April 2, 2031; add Joe Ruiz plumber 630-555-0142; furnace filter done');
  await page.press('.gs-genie-sheet .gs-genie-input', 'Enter');
  const gcard = (n) => '.gs-genie-sheet .gs-genie-card:nth-of-type(' + n + ')';
  await page.waitForSelector('.gs-genie-sheet .gs-genie-card-vendor-add');
  assert.strictEqual(await page.$$eval('.gs-genie-sheet .gs-genie-card', cs => cs.length), 5);
  assert.match(await page.textContent('.gs-genie-sheet .gs-genie-card-home-item-add'), /Registration \/ plate sticker · Genie VanExpires Mar 31, 2027/);
  assert.strictEqual(await page.evaluate(() => window.__fakeDb.load().household_assets.some(a => a.name === 'Genie Van')), false, 'nothing saved before Approve');
  // The renewal for a vehicle not yet added asks for the vehicle first.
  const regCard = '.gs-genie-sheet .gs-genie-card-home-item-add >> nth=0';
  await page.click(regCard + ' >> button:has-text("Approve")');
  await page.waitForFunction(() => /Approve “Genie Van” above first/.test(document.querySelector('.gs-genie-sheet .gs-genie-card-home-item-add .gs-genie-card-note').textContent));
  await page.click('.gs-genie-sheet .gs-genie-card-home-asset-add button:has-text("Approve")');
  await page.waitForSelector('.gs-genie-sheet .gs-genie-card-home-asset-add.gs-genie-card-done');
  await page.waitForFunction(() => /Genie Van/.test(document.querySelector('#assets').textContent));
  await page.click(regCard + ' >> button:has-text("Approve")');
  await page.waitForSelector('.gs-genie-sheet .gs-genie-card-home-item-add.gs-genie-card-done');
  await page.click('.gs-genie-sheet .gs-genie-card-home-item-add:not(.gs-genie-card-done) button:has-text("Approve")');
  await page.waitForFunction(() => document.querySelectorAll('.gs-genie-sheet .gs-genie-card-home-item-add.gs-genie-card-done').length === 2);
  await page.click('.gs-genie-sheet .gs-genie-card-vendor-add button:has-text("Approve")');
  await page.click('.gs-genie-sheet .gs-genie-card-home-item-done button:has-text("Approve")');
  await page.waitForSelector('.gs-genie-sheet .gs-genie-card-home-item-done.gs-genie-card-done');
  await page.waitForSelector('.gs-genie-sheet .gs-genie-card-vendor-add.gs-genie-card-done');
  const g = await page.evaluate(() => { const d = window.__fakeDb.load(); const van = d.household_assets.find(a => a.name === 'Genie Van');
    return { van, reg: d.home_maintenance_items.find(i => i.asset_id === van.id), pass: d.home_maintenance_items.filter(i => i.title === 'Passport' && i.next_due === '2031-04-02'),
      joe: d.household_vendors.find(v => v.name === 'Joe Ruiz'), filter: d.home_maintenance_items.find(i => i.id === 'i-agent') }; });
  assert.ok(g.van.kind === 'vehicle' && g.van.usage === 'business' && g.van.description === '2023 Ford Transit');
  assert.ok(g.reg.is_renewal && g.reg.next_due === '2027-03-31' && g.reg.template_key === 'registration', 'renewal from the catalog, by its expiry');
  assert.ok(g.pass.length === 1 && g.pass[0].term_from_renewal && g.pass[0].lead_days === 270, 'passport by date, flagged 9 months ahead');
  assert.ok(g.joe && g.joe.trade === 'Plumber' && g.joe.phone === '(630) 555-0142');
  assert.notStrictEqual(g.filter.next_due, homeIds.filter.next_due, 'marked done: next one scheduled');
  assert.match(await page.textContent('#assets'), /Passport/);
  assert.deepStrictEqual(await page.$$eval('.gs-genie-sheet .gs-genie-card-home-item-add .gs-genie-card-kind', ks => ks.map(k => k.textContent)), ['Renewal', 'Document']);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, 'genie-home-phone.png') });
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.click('.gs-genie-sheet .gs-genie-card-vendor-add button:has-text("Undo")');
  await page.waitForFunction(() => window.__fakeDb.load().household_vendors.find(v => v.name === 'Joe Ruiz').active === false);
  await page.click('.gs-genie-sheet .gs-genie-card-home-item-done button:has-text("Undo")');
  await page.waitForFunction((d) => window.__fakeDb.load().home_maintenance_items.find(i => i.id === 'i-agent').next_due === d, homeIds.filter.next_due);
  await page.keyboard.press('Escape');
  step('Genie Home actions: vehicle then its renewal (order enforced), passport by date, vendor, mark done; Home refreshes; Undo');

  // Chat or browse (0030, ADR-045): asked once, per person; login and the logo honour it.
  await page.goto(BASE + '/core/dashboard/index.html');
  await page.waitForSelector('#start-choice:not([hidden])');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, 'start-choice-phone.png') });
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.click('#start-browse');
  await page.waitForSelector('#start-choice[hidden]', { state: 'attached' });
  assert.match(await page.textContent('#status'), /open here/);
  const myPrefs = () => page.evaluate(() => { const d = window.__fakeDb.load(); const me = d.session.user.id;
    return d.household_member_prefs.filter(r => r.user_id === me).map(r => r.start_view); });
  assert.deepStrictEqual(await myPrefs(), ['browse']);
  await page.goto(BASE + '/core/dashboard/index.html?start=1');
  await page.waitForFunction(() => location.search === '' && !/Loading/.test(document.getElementById('household-name').textContent));
  assert.strictEqual(await page.isHidden('#start-choice'), true, 'asked only once');
  await page.goto(BASE + '/core/settings/index.html');
  await page.waitForSelector('#start-panel:not([hidden])');
  assert.strictEqual(await page.getAttribute('#start-browse', 'aria-pressed'), 'true');
  await page.click('#start-chat');
  await page.waitForFunction(() => document.getElementById('start-chat').getAttribute('aria-pressed') === 'true');
  assert.deepStrictEqual(await myPrefs(), ['chat']);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { document.getElementById('start-panel').scrollIntoView(); window.scrollBy(0, -90); });
  await page.screenshot({ path: path.join(OUT, 'start-settings-phone.png') });
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.click('.gs-topbar-brand');
  await page.waitForURL(BASE + '/core/genie/index.html');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, 'start-genie-phone.png') });
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.click('a:has-text("Browse the pages")');
  await page.waitForURL(BASE + '/core/dashboard/index.html');
  await page.waitForFunction(() => !/Loading/.test(document.getElementById('household-name').textContent));
  assert.strictEqual(page.url(), BASE + '/core/dashboard/index.html', 'the Dashboard link still opens the dashboard');
  // Not chosen yet: picking Chat opens Genie now.
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_member_prefs = d.household_member_prefs.filter(r => r.user_id !== d.session.user.id); window.__fakeDb.save(d); });
  await page.reload();
  await page.click('#start-chat');
  await page.waitForURL(BASE + '/core/genie/index.html');
  await page.waitForSelector('.gs-genie-input, textarea');
  assert.deepStrictEqual(await myPrefs(), ['chat']);
  await page.evaluate(() => { const d = window.__fakeDb.load(); d.household_member_prefs.forEach(r => { if (r.user_id === d.session.user.id) r.start_view = 'browse'; }); window.__fakeDb.save(d); });
  step('Chat or browse: asked once on the dashboard; Settings switches it; the logo opens Genie for chat people; Browse the pages still reaches the dashboard');

  // 9. Sign out from the shell
  await page.click('.gs-account-btn');
  await page.click('#gs-account-menu button:has-text("Sign out")');
  await page.waitForURL(/\/core\/auth\/login\.html/);
  await page.goto(BASE + '/modules/grocery/index.html');
  await page.waitForURL(/\/core\/auth\/login\.html\?next=%2Fmodules%2Fgrocery%2Findex\.html/);
  step('sign out → login; grocery requires a session');
  for (const url of ['/core/tasks/index.html', '/modules/home/index.html', '/modules/benefits/index.html']) {
    await page.goto(BASE + url);
    await page.waitForURL(/\/core\/auth\/login\.html\?next=/);
  }
  step('Tasks, Home and Benefits require a session');

  assert.deepStrictEqual(errors, [], 'console errors: ' + errors.join(' | '));
  step('no console errors');
  await browser.close();
  console.log('ALL PASSED');
})().catch(async e => { console.error('FAILED:', e.message); process.exit(1); });
