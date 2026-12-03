/**
 * Home Genie: recurring upkeep for the household's places and vehicles, and
 * the family's documents (module service).
 *
 *   GenieSphere.home.catalogFor(asset)               upkeep to offer for a place or vehicle; documents for a person
 *   GenieSphere.home.FREQUENCIES / LAST_DONE / USES
 *   GenieSphere.home.expiryOptions()                 [[date|null, label]] for renewals
 *   await GenieSphere.home.listAssets(householdId)   -> [asset] places, then vehicles, then people
 *   await GenieSphere.home.addAsset(householdId, { kind, name, description?, usage, ownerLabel? })
 *   await GenieSphere.home.updateAsset(asset, { name, description?, usage, ownerLabel? })   kind can't change
 *   await GenieSphere.home.removeAsset(assetId)      // stops tracking it and its upkeep
 *   GenieSphere.home.findDuplicate(assets, kind, name, exceptId?) -> asset | null   same name, any case/spacing (0026)
 *   GenieSphere.home.duplicateMessage(name)         the message for one
 *   await GenieSphere.home.list(householdId)         -> [item] sorted by next_due
 *   await GenieSphere.home.add(householdId, assetId, [{ key?, title, everyDays, renewal?, leadDays?,
 *                                                      lastDone? | daysAgo? | nextDue? }])
 *   await GenieSphere.home.update(itemId, { everyDays, nextDue })   nextDue: also a document's new expiry date
 *   await GenieSphere.home.markDone(item)            // done today (renewal: next period), rescheduled
 *   await GenieSphere.home.remove(itemId)
 *   GenieSphere.home.status(item, now)               -> { tone, label, days }
 *   await GenieSphere.home.setVendor(itemId, vendorId|null)   who does it (0020)
 *
 * Vendors & staff (0020, ADR-030): adults and the assistant add and edit,
 * adults remove; advisers read only with the homes toggle (RLS).
 *   GenieSphere.home.TRADES                          suggestions for "trade"
 *   GenieSphere.home.checkNotes(text)                -> error message | null (never-store)
 *   await GenieSphere.home.listVendors(householdId)  -> [vendor] staff after vendors, by name
 *   await GenieSphere.home.saveVendor(householdId, { id?, kind, name, trade, company, phone, email, notes })
 *   await GenieSphere.home.removeVendor(vendorId)    // adults; unlinks its upkeep
 *   GenieSphere.home.telHref(phone) / smsHref(phone) -> 'tel:+16305550142' | null
 *
 * Asset:  { id, kind 'place'|'vehicle'|'person', name, description, usage 'personal'|'business', owner_label }
 * Item:   { id, asset_id, template_key, title, every_days, next_due, last_done, is_renewal, lead_days, vendor_id, term_from_renewal }
 *
 * Family documents (0028, ADR-042): a person's passport, license, Global Entry
 * or PreCheck is a renewal item with an exact expiry date. Only the date is
 * kept, never a document number. Its term restarts when it is renewed
 * (term_from_renewal), so "Renewed" sets the next expiry to today + term; the
 * new date can then be corrected from the document.
 * Vendor: { id, kind 'vendor'|'staff', name, trade, company, phone, email, notes }
 *
 * Tasks are not created here: the database (0009, 0011) adds a household task
 * `lead_days` before each item is due (a week; a renewal about a month), titled
 * "Oil change · F-150", and completing that task, here or on the Tasks page,
 * reschedules the item. Core tasks stay the one task list (CLAUDE.md).
 * Requires gs-client.js. Tables: household_assets, home_maintenance_items,
 * household_vendors (RLS: members; advisers per ADR-029).
 */
(function () {
  window.GenieSphere = window.GenieSphere || {};
  function db() { return window.GenieSphere.getSupabase(); }
  function check(res) { if (res.error) throw res.error; return res.data; }
  function assetKey(name) { return String(name || '').toLowerCase().replace(/[\s._,'"\/()-]+/g, ''); }
  function duplicateMessage(name) {
    var n = String(name || '').trim();
    return 'You already have “' + n + '”. If it’s a second one, add something to tell them apart, e.g. “' + n + ' (Lan’s)”.';
  }
  // Columns a person can set (kind is set once, on add).
  function assetRow(a) {
    var business = a.kind === 'vehicle' && a.usage === 'business';
    return {
      name: String(a.name || '').trim().slice(0, 60), description: (a.description || '').trim().slice(0, 80) || null,
      usage: business ? 'business' : 'personal',
      owner_label: business ? ((a.ownerLabel || '').trim().slice(0, 80) || null) : null
    };
  }
  var COLS = 'id, asset_id, template_key, title, every_days, next_due, last_done, is_renewal, lead_days, vendor_id, term_from_renewal, active, created_at';
  var VENDOR_COLS = 'id, kind, name, trade, company, phone, email, notes, created_at';
  var TRADES = ['Plumber', 'Electrician', 'HVAC', 'Handyman', 'Landscaper', 'Lawn care', 'Snow removal', 'Pool & spa', 'Pest control',
    'Roofer', 'Gutters', 'Cleaning service', 'Window cleaning', 'Painter', 'Appliance repair', 'Garage door', 'Security system',
    'Locksmith', 'Septic', 'Tree service', 'Mechanic', 'Car detailing', 'Insurance agent', 'Housekeeper', 'Nanny', 'House manager', 'Chef', 'Driver'];
  // Mirrors 0020's household_vendors_notes_no_codes check (never-store list).
  var CODE_RE = /(code|pin|passcode|password|combo|combination)[^0-9a-z]{0,4}[0-9]{3,}/i;
  function clean(v, max) { var t = String(v == null ? '' : v).trim().slice(0, max); return t || null; }
  function digits(phone) { return String(phone || '').replace(/[^0-9+]/g, ''); }
  var ASSET_COLS = 'id, kind, name, description, usage, owner_label, created_at';

  var PLACE_CATALOG = [
    { key: 'hvac_filter', title: 'Replace HVAC air filter', every: 90, hint: 'Better air, lower energy bills', common: true },
    { key: 'smoke_test', title: 'Test smoke and CO alarms', every: 30, hint: 'Press the test button on each one', common: true },
    { key: 'smoke_batteries', title: 'Replace smoke and CO alarm batteries', every: 365, hint: 'Many people do it when clocks change', common: true },
    { key: 'furnace_service', title: 'Furnace service', every: 365, hint: 'Book before the first cold snap', common: true },
    { key: 'ac_service', title: 'AC service', every: 365, hint: 'Book in spring, before the heat' },
    { key: 'gutters', title: 'Clean gutters', every: 180, hint: 'Spring and late fall', common: true },
    { key: 'water_heater', title: 'Flush water heater', every: 365, hint: 'Removes sediment, extends its life', common: true },
    { key: 'dryer_vent', title: 'Clean dryer vent', every: 365, hint: 'A leading cause of house fires', common: true },
    { key: 'fridge_filter', title: 'Replace fridge water filter', every: 180, hint: 'Check the model in the door' },
    { key: 'sump_pump', title: 'Test sump pump', every: 90, hint: 'Pour a bucket of water into the pit' },
    { key: 'dishwasher_filter', title: 'Clean dishwasher filter', every: 30, hint: 'Twist out, rinse, put back' },
    { key: 'outdoor_faucets', title: 'Winterize outdoor faucets', every: 365, hint: 'Before the first freeze' },
    { key: 'home_insurance', title: 'Home insurance renewal', every: 365, hint: 'A month ahead leaves time to compare quotes', renewal: true, lead: 30 }
  ];
  var VEHICLE_CATALOG = [
    { key: 'oil_change', title: 'Oil change', every: 180, hint: 'Or at the mileage on the sticker, whichever comes first', common: true },
    { key: 'tire_rotation', title: 'Rotate tires', every: 180, hint: 'Often done with the oil change', common: true },
    { key: 'engine_air_filter', title: 'Replace engine air filter', every: 365, hint: 'Ask at the oil change', common: true },
    { key: 'cabin_filter', title: 'Replace cabin air filter', every: 365, hint: 'Musty smell from the vents means it’s overdue' },
    { key: 'wipers', title: 'Replace wiper blades', every: 365, hint: 'Before winter' },
    { key: 'brake_check', title: 'Brake inspection', every: 365, hint: 'Most shops check them free with a tire rotation', common: true },
    { key: 'battery_test', title: 'Test the battery', every: 365, hint: 'Cold mornings finish off weak batteries' },
    { key: 'registration', title: 'Registration / plate sticker', every: 365, hint: 'Expiry month is on the sticker', common: true, renewal: true, lead: 45 },
    { key: 'insurance', title: 'Insurance renewal', every: 182, hint: 'Every 6 months for most auto policies', common: true, renewal: true, lead: 30 },
    { key: 'emissions', title: 'Emissions test', every: 730, hint: 'Illinois: every 2 years for most cars 4+ years old; due before the sticker', renewal: true, lead: 45 }
  ];
  // Documents: exact expiry dates, flagged well ahead (lead days), and a term
  // that starts again when renewed. Never the document number.
  var PERSON_CATALOG = [
    { key: 'passport', title: 'Passport', every: 3650, terms: [3650, 1825], common: true, renewal: true, exact: true, lead: 270,
      hint: 'Many countries require 6 months left on it, and renewal takes weeks: flagged 9 months ahead. Under 16: every 5 years.' },
    { key: 'drivers_license', title: 'Driver’s license', every: 1460, terms: [1460, 2920], common: true, renewal: true, exact: true, lead: 90,
      hint: 'Flying in the US needs a REAL ID (star in the corner) or a passport.' },
    { key: 'global_entry', title: 'Global Entry', every: 1825, terms: [1825], renewal: true, exact: true, lead: 240,
      hint: 'You can apply to renew up to a year early; interviews can take a while.' },
    { key: 'tsa_precheck', title: 'TSA PreCheck', every: 1825, terms: [1825], renewal: true, exact: true, lead: 180,
      hint: 'Renew online up to 6 months before it expires.' }
  ];
  var TERMS = [[1460, 'Every 4 years'], [1825, 'Every 5 years'], [2920, 'Every 8 years'], [3650, 'Every 10 years']];
  var KIND_ORDER = { place: 0, vehicle: 1, person: 2 };
  var FREQUENCIES = [[30, 'Every month'], [90, 'Every 3 months'], [182, 'Every 6 months'], [180, 'Every 6 months'], [365, 'Every year'], [730, 'Every 2 years']];
  // Rental properties are managed in Rental Genie, not here (ADR-021).
  var USES = [['personal', 'Personal'], ['business', 'Business']];

  function iso(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function addDays(dateStr, days) {
    var p = dateStr.split('-');
    return iso(new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + days));
  }
  function today() { return iso(new Date()); }
  function parse(d) { var p = d.split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); }

  // Setup asks roughly when each job was last done (days ago, mid-range).
  // null = not sure. "Over a year ago" makes anything up to yearly due now.
  var LAST_DONE = [
    [null, 'Last done: not sure'],
    [15, 'Within the last month'],
    [60, '1–3 months ago'],
    [135, '3–6 months ago'],
    [270, '6–12 months ago'],
    [400, 'Over a year ago']
  ];

  window.GenieSphere.home = {
    FREQUENCIES: FREQUENCIES.filter(function (f) { return f[0] !== 182; }),
    LAST_DONE: LAST_DONE,
    USES: USES,
    usageLabel: function (asset) {
      var u = USES.find(function (x) { return x[0] === asset.usage; });
      return (u ? u[1] : 'Personal') + (asset.owner_label ? ' · ' + asset.owner_label : '');
    },
    catalogFor: function (asset) {
      if (asset.kind === 'vehicle') return VEHICLE_CATALOG;
      if (asset.kind === 'person') return PERSON_CATALOG;
      return PLACE_CATALOG;
    },
    findTemplate: function (key) {
      return PLACE_CATALOG.concat(VEHICLE_CATALOG, PERSON_CATALOG).find(function (c) { return c.key === key; }) || null;
    },
    // Document terms ([[days, label]]): a template's own, or all of them.
    termsFor: function (template) {
      var keep = template && template.terms;
      return TERMS.filter(function (t) { return !keep || keep.indexOf(t[0]) !== -1; });
    },
    // Renewals: the end of one of the next 12 months (stickers and policies run to month end).
    expiryOptions: function () {
      var now = new Date(), out = [[null, 'Expires: not sure']];
      for (var i = 0; i < 12; i++) {
        var end = new Date(now.getFullYear(), now.getMonth() + i + 1, 0);
        out.push([iso(end), 'Expires ' + end.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })]);
      }
      return out;
    },
    frequencyLabel: function (days) {
      var f = FREQUENCIES.concat(TERMS).find(function (x) { return x[0] === days; });
      return f ? f[1] : 'Every ' + days + ' days';
    },

    async listAssets(householdId) {
      var rows = check(await db().from('household_assets').select(ASSET_COLS)
        .eq('household_id', householdId).eq('active', true).order('created_at', { ascending: true }));
      return rows.sort(function (a, b) { return (KIND_ORDER[a.kind] || 0) - (KIND_ORDER[b.kind] || 0); });
    },
    // Same rule as the database (gs_asset_key, 0026): no case, spaces or punctuation.
    assetKey: assetKey,
    findDuplicate: function (assets, kind, name, exceptId) {
      var k = assetKey(name);
      if (!k) return null;
      return (assets || []).find(function (a) { return a.kind === kind && a.id !== exceptId && a.active !== false && assetKey(a.name) === k; }) || null;
    },
    duplicateMessage: duplicateMessage,
    async addAsset(householdId, a) {
      var row = assetRow(a);
      row.household_id = householdId;
      row.kind = a.kind === 'vehicle' || a.kind === 'person' ? a.kind : 'place';
      if (!row.name) throw new Error(row.kind === 'person' ? 'Add their name, e.g. “Lan”.' : 'Give it a name, e.g. “Lake house” or “F-150”.');
      var out = check(await db().from('household_assets').insert(row).select(ASSET_COLS));
      return out[0];
    },
    async updateAsset(asset, a) {
      var row = assetRow({ kind: asset.kind, name: a.name, description: a.description, usage: a.usage, ownerLabel: a.ownerLabel });
      if (!row.name) throw new Error('Give it a name, e.g. “Lake house” or “F-150”.');
      row.updated_at = new Date().toISOString();
      var out = check(await db().from('household_assets').update(row).eq('id', asset.id).select(ASSET_COLS));
      if (!out || !out.length) throw new Error('Only an adult in the household can change homes and vehicles.');
      return out[0];
    },
    // The database stops tracking its upkeep too (0011 trigger).
    async removeAsset(assetId) {
      check(await db().from('household_assets').update({ active: false, updated_at: new Date().toISOString() }).eq('id', assetId));
    },

    TRADES: TRADES,
    checkNotes: function (text) {
      return CODE_RE.test(String(text || '')) ? 'Leave codes, PINs and passwords out of GenieSphere. Share them with the person directly.' : null;
    },
    async listVendors(householdId) {
      var rows = check(await db().from('household_vendors').select(VENDOR_COLS)
        .eq('household_id', householdId).eq('active', true).order('name', { ascending: true }));
      return rows.sort(function (a, b) { return (a.kind === b.kind ? 0 : a.kind === 'vendor' ? -1 : 1); });
    },
    async saveVendor(householdId, v) {
      var row = {
        kind: v.kind === 'staff' ? 'staff' : 'vendor', name: clean(v.name, 80), trade: clean(v.trade, 40), company: clean(v.company, 80),
        phone: clean(v.phone, 30), email: clean(v.email, 254) ? clean(v.email, 254).toLowerCase() : null, notes: clean(v.notes, 300)
      };
      if (!row.name) throw new Error('Add a name, e.g. “Joe’s HVAC” or “Maria”.');
      if (row.phone && (!/^[0-9+(). x-]{7,30}$/.test(row.phone) || digits(row.phone).replace('+', '').length < 7)) throw new Error('Check the phone number.');
      if (row.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) throw new Error('Check the email address.');
      var bad = this.checkNotes(row.notes);
      if (bad) throw new Error(bad);
      if (v.id) {
        var upd = check(await db().from('household_vendors').update(row).eq('id', v.id).select(VENDOR_COLS));
        if (!upd || !upd.length) throw new Error('Could not save the changes.');
        return upd[0];
      }
      row.household_id = householdId;
      return check(await db().from('household_vendors').insert(row).select(VENDOR_COLS))[0];
    },
    // The database unlinks upkeep that named them (0020 trigger).
    async removeVendor(vendorId) {
      var out = check(await db().from('household_vendors').update({ active: false }).eq('id', vendorId).select('id'));
      if (!out || !out.length) throw new Error('Only an adult in the household can remove someone from the list.');
    },
    // The number without an extension ("x12"), for tel: and sms: links.
    telHref: function (phone) { var d = digits(String(phone || '').split(/x/i)[0]); return d.replace('+', '').length >= 7 ? 'tel:' + d : null; },
    smsHref: function (phone) { var d = digits(String(phone || '').split(/x/i)[0]); return d.replace('+', '').length >= 7 ? 'sms:' + d : null; },
    async setVendor(itemId, vendorId) {
      check(await db().from('home_maintenance_items').update({ vendor_id: vendorId || null, updated_at: new Date().toISOString() }).eq('id', itemId));
    },

    async list(householdId) {
      return check(await db().from('home_maintenance_items').select(COLS)
        .eq('household_id', householdId).eq('active', true).order('next_due', { ascending: true }));
    },
    // New items: next due = an expiry date (renewals), or last done + frequency
    // (an exact lastDone, or an approximate daysAgo, not stored as a date);
    // with none of these, the first ones are spread out (1, 2, 3... weeks).
    async add(householdId, assetId, items) {
      var t = today();
      var spread = 0;
      var rows = items.map(function (it) {
        var every = Number(it.everyDays) || 365;
        var next = it.nextDue ? it.nextDue
          : it.lastDone ? addDays(it.lastDone, every)
          : it.daysAgo != null ? addDays(t, every - Number(it.daysAgo))
          : addDays(t, 7 * (++spread));
        if (next < t) next = t;
        return { household_id: householdId, asset_id: assetId, template_key: it.key || null, title: String(it.title).trim().slice(0, 120),
          every_days: every, last_done: it.lastDone || null, next_due: next,
          is_renewal: !!it.renewal, lead_days: it.renewal ? Math.min(Math.max(Number(it.leadDays) || 30, 7), 300) : 7,
          term_from_renewal: !!(it.renewal && it.termFromRenewal) };
      });
      return check(await db().from('home_maintenance_items').insert(rows).select(COLS));
    },
    async update(itemId, changes) {
      var row = { updated_at: new Date().toISOString() };
      if (changes.everyDays) row.every_days = Number(changes.everyDays);
      if (changes.nextDue) row.next_due = changes.nextDue;
      check(await db().from('home_maintenance_items').update(row).eq('id', itemId));
    },
    // Done today. A renewal moves on by one period from its expiry date, not
    // from today (renewing a sticker early doesn't change its month); a
    // document's new term starts today.
    nextAfterDone: function (item) {
      var t = today();
      if (!item.is_renewal || item.term_from_renewal) return addDays(t, item.every_days);
      var next = addDays(item.next_due, item.every_days);
      while (next <= t) next = addDays(next, item.every_days);
      return next;
    },
    async markDone(item) {
      check(await db().from('home_maintenance_items').update({
        last_done: today(), next_due: this.nextAfterDone(item), updated_at: new Date().toISOString()
      }).eq('id', item.id));
    },
    async remove(itemId) {
      check(await db().from('home_maintenance_items').update({ active: false, updated_at: new Date().toISOString() }).eq('id', itemId));
    },
    status: function (item, now) {
      var due = parse(item.next_due);
      var days = Math.round((due - parse(iso(now || new Date()))) / 864e5);
      var when = due.toLocaleDateString(undefined, due.getFullYear() === (now || new Date()).getFullYear()
        ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
      var lead = item.lead_days || 7;
      if (item.is_renewal) {
        if (days < 0) return { tone: 'urgent', label: 'Expired · ' + when, days: days };
        if (days <= lead) return { tone: 'warn', label: days === 0 ? 'Expires today' : days <= 31 ? 'Expires in ' + days + (days === 1 ? ' day' : ' days')
          : 'Renew now · expires ' + when, days: days };
        return { tone: 'ok', label: 'Expires ' + when, days: days };
      }
      if (days < 0) return { tone: 'urgent', label: 'Overdue · ' + when, days: days };
      if (days === 0) return { tone: 'warn', label: 'Due today', days: days };
      if (days <= 7) return { tone: 'warn', label: 'Due in ' + days + (days === 1 ? ' day' : ' days'), days: days };
      return { tone: 'ok', label: 'Next ' + when, days: days };
    },
    addDays: addDays,
    today: today
  };
})();
