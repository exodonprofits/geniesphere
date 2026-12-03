// In-memory stand-in for supabase-js v2 (only what the Core 0.1 pages use).
(function () {
  var KEY = 'fake-sb-db';
  function load() {
    try {
      var s = JSON.parse(localStorage.getItem(KEY));
      if (s) { ['household_meal_plans', 'household_nutrition_prefs', 'gs_ai_usage', 'household_invites', 'home_maintenance_items', 'household_notifications', 'notification_prefs', 'household_assets', 'household_vendors', 'household_activity', 'household_stores', 'household_member_prefs', 'item_store_memory', 'household_routines', 'household_suggestions', 'household_missions'].concat(BENEFIT_TABLES).forEach(function (t) { s[t] = s[t] || []; }); seedCatalog(s); return s; }
    } catch (e) {}
    return {
      session: null,
      users: [{ id: 'u1', email: 'jimmy@example.com', password: 'pw' }],
      households: [{ id: 'h1', owner_id: 'u1', name: 'Nguyen Home' }, { id: 'h2', owner_id: 'u1', name: 'Lake House' }],
      household_members: [{ household_id: 'h1', user_id: 'u1', role: 'owner', email: 'jimmy@example.com', display_name: 'Jimmy', created_at: '2026-10-01T00:00:00Z' },
        { household_id: 'h2', user_id: 'u1', role: 'owner', email: 'jimmy@example.com', display_name: 'Jimmy', created_at: '2026-10-01T00:00:00Z' }],
      user_household_context: [],
      household_tasks: [
        { id: 't1', household_id: 'h1', title: 'Change HVAC filter', status: 'todo', completed_at: null, due_at: '2026-10-20T00:00:00Z' },
        { id: 't2', household_id: 'h1', title: 'Old done task', status: 'done', completed_at: '2026-10-01T00:00:00Z', due_at: null }
      ],
      shopping_lists: [], shopping_items: [],
      household_meal_plans: [], household_nutrition_prefs: [], gs_ai_usage: [], household_invites: [], home_maintenance_items: [], household_notifications: [], notification_prefs: [], household_assets: [], household_vendors: [], household_activity: [], household_stores: [], household_member_prefs: [], item_store_memory: [], household_routines: [], household_suggestions: [], household_missions: [], seq: 0,
      benefits_card_catalog: [], benefits_catalog_versions: [], benefits_user_cards: [], benefits_card_benefits: [], benefits_enrollments: [], benefits_periods: [], benefits_usage: []
    };
  }
  // Benefits (0013/0014): a small catalog. v2 terms are verified (synthetic
  // amounts kept close to the seeded ones); one benefit stays unverified.
  var BENEFIT_TABLES = ['benefits_card_catalog', 'benefits_catalog_versions', 'benefits_user_cards', 'benefits_card_benefits', 'benefits_enrollments', 'benefits_periods', 'benefits_usage'];
  function seedCatalog(db) {
    BENEFIT_TABLES.forEach(function (t) { db[t] = db[t] || []; });
    if (db.benefits_card_catalog.length) return;
    db.benefits_card_catalog.push({ id: 'p-amex', product_key: 'amex_platinum_us', issuer: 'American Express', country: 'US', variant: 'Personal (consumer)', display_name: 'The Platinum Card from American Express', active: true },
      { id: 'p-united', product_key: 'chase_united_club_business_us', issuer: 'Chase', country: 'US', variant: 'Business', display_name: 'United Club Business Card', active: true });
    function v(id, product, key, version, title, kind, cap, cadence, extra) {
      db.benefits_catalog_versions.push(Object.assign({ id: id, product_id: product, benefit_key: key, version: version, effective_from: version === 2 ? '2026-11-30' : null,
        effective_to: null, title: title, kind: kind, cap_cents: cap, currency: 'USD', cadence: cadence, enrollment_required: null, eligibility: null,
        terms_summary: null, source_url: version === 2 ? 'https://example.test/terms' : null, verified_on: version === 2 ? '2026-11-30' : null,
        verification: version === 2 ? 'verified' : 'unverified' }, extra || {}));
    }
    v('cv1', 'p-amex', 'uber_cash', 2, 'Uber Cash', 'credit', 1500, 'month', { terms_summary: '$15 in Uber Cash each month.', enrollment_required: false });
    v('cv2', 'p-amex', 'resy', 2, 'Resy credit', 'credit', 10000, 'quarter', { enrollment_required: true });
    v('cv3', 'p-amex', 'walmart_plus', 2, 'Walmart+ credit', 'credit', null, 'month', { eligibility: 'Up to $12.95 plus applicable taxes each month: enter your own monthly amount.' });
    v('cv4', 'p-amex', 'lounge_access', 2, 'Airport lounge access', 'access', null, 'none', { enrollment_required: true });
    v('cv5', 'p-amex', 'mystery', 1, 'Mystery credit', 'credit', null, null);
    v('cv6', 'p-united', 'rideshare', 2, 'Rideshare credit', 'credit', 1200, 'month', { enrollment_required: true });
    v('cv7', 'p-united', 'jsx', 2, 'JSX credit', 'credit', 20000, 'card_year');
  }
  // Mirrors 0013's guards on benefits_usage (simplified): duplicate
  // submissions, dates outside the period, over-cap confirmed totals.
  function usageGuard(db, row, before) {
    var period = db.benefits_periods.find(function (p) { return p.id === row.period_id && p.owner_user_id === row.owner_user_id; });
    if (!period) return { message: 'Unknown benefit period.', code: '42501' };
    if (!before && db.benefits_usage.some(function (u) { return u.card_id === row.card_id && u.idempotency_key === row.idempotency_key; }))
      return { message: 'duplicate key value violates unique constraint "benefits_usage_card_id_idempotency_key_key"', code: '23505' };
    if (row.entry === 'use' && (row.used_on < period.period_start || row.used_on >= period.period_end))
      return { message: 'That date is outside this benefit period.', code: '23514' };
    if (row.status === 'confirmed' && row.entry === 'use' && period.allowance_cents != null) {
      var used = db.benefits_usage.filter(function (u) { return u.period_id === period.id && u.status === 'confirmed' && u.id !== row.id; })
        .reduce(function (s, u) { return s + (u.entry === 'use' ? u.credited_cents : -u.credited_cents); }, 0);
      if (used + row.credited_cents > period.allowance_cents) return { message: 'That is more than the ' + (period.allowance_cents - used) + ' cents left in this period.', code: '23514' };
    }
    return null;
  }
  function save(db) { localStorage.setItem(KEY, JSON.stringify(db)); }

  // Mirrors 0009/0011's database triggers: an item due within its lead time
  // (7 days; renewals ~30) gets one open household task titled
  // "Item · Asset"; finishing that task reschedules the item; removing an
  // asset stops its items.
  function isoDay(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function plusDays(day, n) { var p = day.split('-'); return isoDay(new Date(+p[0], +p[1] - 1, +p[2] + n)); }
  function homeSync(db) {
    var today = isoDay(new Date());
    (db.household_assets || []).forEach(function (a) {
      if (a.active === false) db.home_maintenance_items.forEach(function (it) { if (it.asset_id === a.id) it.active = false; });
    });
    db.home_maintenance_items.forEach(function (it) {
      var ref = 'home:' + it.id;
      var lead = it.lead_days || 7;
      var asset = (db.household_assets || []).find(function (a) { return a.id === it.asset_id; });
      var open = db.household_tasks.find(function (t) { return t.source_ref === ref && !t.completed_at; });
      if (it.active !== false && it.next_due <= plusDays(today, lead) && !open) {
        db.household_tasks.push({ id: 'task-' + (++db.seq), household_id: it.household_id, title: it.title + (asset ? ' · ' + asset.name : ''), notes: null,
          due_at: it.next_due + 'T12:00:00Z', assigned_to: null, source_module: 'home', source_ref: ref, status: 'todo',
          completed_at: null, created_at: new Date().toISOString() });
      } else if (open && it.active === false) {
        db.household_tasks = db.household_tasks.filter(function (t) { return t !== open; });
      } else if (open && it.next_due > plusDays(today, lead)) {
        open.status = 'done'; open.completed_at = new Date().toISOString();
      }
    });
  }
  function homeTaskDone(db, task) {
    if (!task.source_ref || task.source_ref.indexOf('home:') !== 0 || !task.completed_at) return;
    var it = db.home_maintenance_items.find(function (i) { return 'home:' + i.id === task.source_ref; });
    if (!it) return;
    var day = isoDay(new Date(task.completed_at));
    var fromExpiry = it.is_renewal && !it.term_from_renewal;   // 0028: a document's term restarts when renewed
    var next = fromExpiry ? plusDays(it.next_due, it.every_days) : plusDays(day, it.every_days);
    while (fromExpiry && next <= day) next = plusDays(next, it.every_days);
    it.last_done = day; it.next_due = next;
  }
  // Mirrors 0010's notify_task_assigned trigger.
  function notifyAssigned(db, task, before, uid) {
    if (!task.assigned_to || task.completed_at || task.assigned_to === uid || before === task.assigned_to) return;
    var who = db.household_members.find(function (m) { return m.household_id === task.household_id && m.user_id === uid; });
    var ref = 'assign:' + task.id;
    var title = ((who && who.display_name) || 'Someone') + ' assigned you: ' + task.title;
    var body = task.due_at ? 'Due ' + new Date(task.due_at.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }) : null;
    var ex = db.household_notifications.find(function (n) { return n.user_id === task.assigned_to && n.ref === ref; });
    if (ex) { ex.title = title; ex.body = body; ex.read_at = null; ex.created_at = new Date().toISOString(); return; }
    db.household_notifications.push({ id: 'note-' + (++db.seq), household_id: task.household_id, user_id: task.assigned_to, source_module: task.source_module || 'tasks',
      kind: 'task_assigned', title: title, body: body, link: '/core/tasks/index.html', ref: ref, read_at: null, created_at: new Date().toISOString() });
  }
  // Mirrors 0021's activity triggers for the changes the pages make (simplified wording).
  function logActivity(db, uid, householdId, area, action, summary, ref) {
    var m = db.household_members.find(function (x) { return x.household_id === householdId && x.user_id === uid; });
    db.household_activity.push({ id: ++db.seq, household_id: householdId, actor_id: uid || null,
      actor_name: uid ? ((m && (m.display_name || m.email)) || 'Someone') : null, area: area, action: action, summary: summary,
      ref: ref || null, created_at: new Date().toISOString() });
  }
  function activityFor(db, table, row, before, uid) {
    var q = function (t) { return '“' + t + '”'; };
    if (table === 'household_tasks') {
      if (!before) logActivity(db, uid, row.household_id, 'tasks', 'added', 'added task ' + q(row.title), row.id);
      else if (!before.completed_at !== !row.completed_at) logActivity(db, uid, row.household_id, 'tasks', row.completed_at ? 'completed' : 'reopened', (row.completed_at ? 'completed ' : 'reopened ') + q(row.title), row.id);
      else if (before.assigned_to !== row.assigned_to) {
        var who = db.household_members.find(function (m) { return m.household_id === row.household_id && m.user_id === row.assigned_to; });
        logActivity(db, uid, row.household_id, 'tasks', 'assigned', row.assigned_to ? 'assigned ' + q(row.title) + ' to ' + ((who && (who.display_name || who.email)) || 'someone') : 'unassigned ' + q(row.title), row.id);
      }
    }
    if (table === 'household_vendors') {
      var what = (row.kind === 'staff' ? 'staff ' : 'vendor ') + q(row.name) + (row.trade ? ' (' + row.trade + ')' : '');
      if (!before) logActivity(db, uid, row.household_id, 'vendors', 'added', 'added ' + what, row.id);
      else if (before.active && !row.active) logActivity(db, uid, row.household_id, 'vendors', 'removed', 'removed ' + what, row.id);
      else logActivity(db, uid, row.household_id, 'vendors', 'edited', 'edited ' + what, row.id);
    }
    if (table === 'home_maintenance_items' && before && before.vendor_id !== row.vendor_id) {
      var v = db.household_vendors.find(function (x) { return x.id === row.vendor_id; });
      logActivity(db, uid, row.household_id, 'home', 'upkeep_vendor', v ? 'set ' + v.name + ' to do ' + q(row.title) : 'cleared who does ' + q(row.title), row.id);
    }
  }
  // Mirrors 0023: an item added with no store goes under the remembered one;
  // choosing a store remembers it, "Any store" forgets it.
  function itemKey(n) { return String(n || '').trim().replace(/\s+/g, ' ').toLowerCase(); }
  function storeDefault(db, row) {
    if (row.store_id) return;
    var m = db.item_store_memory.find(function (x) { return x.household_id === row.household_id && x.key === itemKey(row.name); });
    var st = m && db.household_stores.find(function (s) { return s.id === m.store_id && s.active !== false; });
    row.store_id = st ? st.id : null;
  }
  function storeRemember(db, row, before) {
    if (!('store_id' in row)) return;
    db.item_store_memory = db.item_store_memory.filter(function (x) { return !(x.household_id === row.household_id && x.key === itemKey(row.name)); });
    if (row.store_id) db.item_store_memory.push({ household_id: row.household_id, key: itemKey(row.name), store_id: row.store_id });
  }
  // Mirrors 0024: routine schedules and their one open task.
  function routineNext(r, after) {
    var p = after.split('-'), base = new Date(+p[0], +p[1] - 1, +p[2]);
    function at(n) { return new Date(base.getFullYear(), base.getMonth(), base.getDate() + n); }
    if (r.kind === 'daily') return isoDay(at(1));
    if (r.kind === 'weekly' || r.kind === 'biweekly') {
      var a = r.anchor_on.split('-'), anchor = new Date(+a[0], +a[1] - 1, +a[2]);
      var monday = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - ((anchor.getDay() + 6) % 7));
      for (var i = 1; i <= 21; i++) {
        var d = at(i);
        var weeks = Math.floor(Math.round((d - monday) / 864e5) / 7);
        if (r.weekdays.indexOf(d.getDay()) !== -1 && (r.kind === 'weekly' || weeks % 2 === 0)) return isoDay(d);
      }
      return null;
    }
    for (var k = 0; k < 3; k++) {
      var month = new Date(base.getFullYear(), base.getMonth() + k, 1);
      var c = r.month_day === 0 ? new Date(month.getFullYear(), month.getMonth() + 1, 0) : new Date(month.getFullYear(), month.getMonth(), r.month_day);
      if (isoDay(c) > after) return isoDay(c);
    }
    return null;
  }
  function routineSync(db) {
    var today = isoDay(new Date());
    db.household_routines.forEach(function (r) {
      var ref = 'routine:' + r.id;
      var open = db.household_tasks.find(function (t) { return t.source_ref === ref && !t.completed_at; });
      if (!r.active) { if (open) db.household_tasks = db.household_tasks.filter(function (t) { return t !== open; }); return; }
      if (r.next_due && r.next_due <= today && !open) {
        db.household_tasks.push({ id: 'task-' + (++db.seq), household_id: r.household_id, title: r.title, notes: null, due_at: r.next_due + 'T12:00:00Z',
          assigned_to: r.assigned_to || null, source_module: 'routine', source_ref: ref, status: 'todo', completed_at: null, created_at: new Date().toISOString() });
      }
    });
  }
  function routineTaskDone(db, task, before) {
    if (!task.source_ref || task.source_ref.indexOf('routine:') !== 0 || !before || !before.completed_at === !task.completed_at) return;
    var r = db.household_routines.find(function (x) { return 'routine:' + x.id === task.source_ref; });
    if (!r) return;
    var due = task.due_at ? task.due_at.slice(0, 10) : isoDay(new Date());
    if (task.completed_at) { var doneDay = isoDay(new Date(task.completed_at)); r.next_due = routineNext(r, doneDay > due ? doneDay : due); }
    else r.next_due = due;
  }
  window.__fakeDb = { load: load, save: save };

  function Query(table, db) {
    this.t = table; this.db = db; this.filters = []; this.orders = []; this.lim = null;
    this.op = 'select'; this.payload = null; this.cols = '*'; this._one = null; this.ret = false;
  }
  Query.prototype.select = function (cols, opts) { if (this.op === 'select') { this.cols = cols || '*'; this.head = !!(opts && opts.head); } else this.ret = true; return this; };
  Query.prototype.eq = function (c, v) { this.filters.push(function (r) { return r[c] === v; }); return this; };
  Query.prototype.in = function (c, vs) { this.filters.push(function (r) { return vs.indexOf(r[c]) !== -1; }); return this; };
  Query.prototype.lt = function (c, v) { this.filters.push(function (r) { return r[c] < v; }); return this; };
  Query.prototype.gte = function (c, v) { this.filters.push(function (r) { return r[c] >= v; }); return this; };
  Query.prototype.is = function (c, v) { this.filters.push(function (r) { return (r[c] === undefined ? null : r[c]) === v; }); return this; };
  Query.prototype.not = function (c, op, v) { var vals = v.replace(/[()]/g, '').split(','); this.filters.push(function (r) { return vals.indexOf(r[c]) === -1; }); return this; };
  // PostgREST or(): "col.is.null,col.eq.v,col.lte.v" (the forms the app uses).
  Query.prototype.or = function (expr) {
    var parts = String(expr).split(',').map(function (p) { var m = /^([\w]+)\.(is|eq|lt|lte|gt|gte)\.(.*)$/.exec(p); return m && [m[1], m[2], m[3]]; });
    this.filters.push(function (r) {
      return parts.some(function (p) {
        if (!p) return false;
        var v = r[p[0]] === undefined ? null : r[p[0]];
        if (p[1] === 'is') return p[2] === 'null' ? v === null : String(v) === p[2];
        if (v === null) return false;
        return p[1] === 'eq' ? String(v) === p[2] : p[1] === 'lt' ? v < p[2] : p[1] === 'lte' ? v <= p[2] : p[1] === 'gt' ? v > p[2] : v >= p[2];
      });
    });
    return this;
  };
  Query.prototype.order = function (c, o) { this.orders.push([c, !o || o.ascending !== false]); return this; };
  Query.prototype.limit = function (n) { this.lim = n; return this; };
  Query.prototype.maybeSingle = function () { this._one = 'maybe'; return this; };
  Query.prototype.single = function () { this._one = 'one'; return this; };
  Query.prototype.insert = function (p) { this.op = 'insert'; this.payload = p; return this; };
  Query.prototype.update = function (p) { this.op = 'update'; this.payload = p; return this; };
  Query.prototype.delete = function () { this.op = 'delete'; return this; };
  Query.prototype.upsert = function (p, o) { this.op = 'upsert'; this.payload = p; this.conflict = (o && o.onConflict ? o.onConflict : 'user_id').split(','); this.ignoreDup = !!(o && o.ignoreDuplicates); return this; };
  Query.prototype.then = function (res, rej) { return Promise.resolve().then(this.run.bind(this)).then(res, rej); };
  Query.prototype.run = function () {
    var db = this.db, rows = db[this.t], self = this, uid = db.session && db.session.user.id;
    if (!rows) return { data: null, error: { message: 'relation ' + this.t + ' does not exist' } };
    if (!uid) return { data: null, error: { message: 'not signed in' } };
    // Approximate RLS: household-scoped tables visible only to members.
    // Advisers (0019) are not "members": they get only what is granted below.
    var today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
    var mine = db.household_members.filter(function (m) { return m.user_id === uid && m.role !== 'adviser'; }).map(function (m) { return m.household_id; });
    var advising = db.household_members.filter(function (m) { return m.user_id === uid && m.role === 'adviser' && (!m.access_until || m.access_until >= today); });
    var adv = advising.map(function (m) { return m.household_id; });
    var advHomes = advising.filter(function (m) { return m.can_view_homes; }).map(function (m) { return m.household_id; });
    var owned = db.household_members.filter(function (m) { return m.user_id === uid && m.role === 'owner'; }).map(function (m) { return m.household_id; });
    var adults = db.household_members.filter(function (m) { return m.user_id === uid && (m.role === 'owner' || m.role === 'adult'); }).map(function (m) { return m.household_id; });
    function visible(r) {
      if (self.t === 'household_invites') return owned.indexOf(r.household_id) !== -1;
      if (self.t === 'household_member_prefs') return r.user_id === uid && mine.indexOf(r.household_id) !== -1;
      if (self.t === 'household_notifications' || self.t === 'notification_prefs') return r.user_id === uid && (mine.indexOf(r.household_id) !== -1 || adv.indexOf(r.household_id) !== -1);
      if (self.t === 'households') return mine.indexOf(r.id) !== -1 || adv.indexOf(r.id) !== -1 || r.owner_id === uid;
      if (self.t === 'household_members') return mine.indexOf(r.household_id) !== -1 || r.user_id === uid || (adv.indexOf(r.household_id) !== -1 && r.role === 'owner');
      if (self.t === 'household_tasks' && adv.indexOf(r.household_id) !== -1) return r.assigned_to === uid;
      if ((self.t === 'household_assets' || self.t === 'home_maintenance_items' || self.t === 'household_vendors') && advHomes.indexOf(r.household_id) !== -1) return true;
      // Activity (0021): owners and adults only.
      if (self.t === 'household_activity') return adults.indexOf(r.household_id) !== -1;
      // Suggestions (0025): owners and adults only.
      if (self.t === 'household_suggestions') return r.for_user_id ? r.for_user_id === uid : adults.indexOf(r.household_id) !== -1;
      // Missions (0029): owners and adults only.
      if (self.t === 'household_missions') return adults.indexOf(r.household_id) !== -1;
      // Benefits: catalog readable by everyone signed in; the rest owner-only (ADR-027).
      if (self.t === 'benefits_card_catalog' || self.t === 'benefits_catalog_versions') return true;
      if (self.t.indexOf('benefits_') === 0) return r.owner_user_id === uid;
      return r.household_id === undefined || mine.indexOf(r.household_id) !== -1 || r.user_id === uid;
    }
    function match(r) { return visible(r) && self.filters.every(function (f) { return f(r); }); }
    if (this.op === 'insert' || this.op === 'upsert') {
      var list = Array.isArray(this.payload) ? this.payload : [this.payload], out = [];
      for (var i = 0; i < list.length; i++) {
        var row = Object.assign({}, list[i]);
        if (this.t === 'household_member_prefs') { if (!row.user_id) row.user_id = uid; if (row.user_id !== uid) return { data: null, error: { message: 'new row violates row-level security policy', code: '42501' } }; }
        if (this.t === 'household_stores' && db.household_stores.some(function (x) { return x.household_id === row.household_id && x.active !== false && x.name.toLowerCase() === String(row.name).toLowerCase(); }))
          return { data: null, error: { message: 'duplicate key value violates unique constraint "household_stores_name_idx"', code: '23505' } };
        if (this.t === 'shopping_items') storeDefault(db, row);
        if (this.t === 'benefits_card_catalog' || this.t === 'benefits_catalog_versions' || this.t === 'household_activity') return { data: null, error: { message: 'permission denied for table ' + this.t, code: '42501' } };
        if (this.t === 'household_vendors' && /(code|pin|passcode|password|combo|combination)[^0-9a-z]{0,4}[0-9]{3,}/i.test(row.notes || ''))
          return { data: null, error: { message: 'new row for relation "household_vendors" violates check constraint "household_vendors_notes_no_codes"', code: '23514' } };
        if (this.t.indexOf('benefits_') === 0) {
          if (row.owner_user_id && row.owner_user_id !== uid) return { data: null, error: { message: 'new row violates row-level security policy', code: '42501' } };
          row.owner_user_id = uid;
          if (/([0-9][ -]?){12,}/.test([row.nickname, row.variant, row.business_label, row.title, row.note].join(' ')))
            return { data: null, error: { message: 'new row for relation "' + this.t + '" violates check constraint "' + this.t + '_no_card_number"', code: '23514' } };
        }
        if (this.t === 'benefits_usage') {
          if (!row.entry) row.entry = 'use';
          if (!row.status) row.status = 'confirmed';
          var bad = usageGuard(db, row, null);
          if (bad) return { data: null, error: bad };
        }
        if (row.household_id !== undefined && row.household_id !== null && mine.indexOf(row.household_id) === -1) return { data: null, error: { message: 'new row violates row-level security policy' } };
        if (this.t === 'shopping_items' && !db.shopping_lists.some(function (l) { return l.id === row.shopping_list_id && l.household_id === row.household_id; }))
          return { data: null, error: { message: 'violates foreign key constraint' } };
        if (this.op === 'upsert') { var keys = this.conflict; var ex = rows.find(function (r) { return keys.every(function (k) { return r[k] === row[k]; }); }); if (ex) { if (!this.ignoreDup) Object.assign(ex, row); out.push(ex); continue; } }
        if (!row.id && this.t !== 'user_household_context') row.id = this.t + '-' + (++db.seq);
        if (this.t === 'shopping_items') { if (row.checked === undefined) row.checked = false; }
        if ((this.t === 'home_maintenance_items' || this.t === 'household_assets' || this.t === 'benefits_card_benefits' || this.t === 'household_vendors' || this.t === 'household_stores') && row.active === undefined) row.active = true;
        if (this.t === 'household_stores' && row.position === undefined) row.position = 0;
        if (this.t === 'household_routines') {
          if (adults.indexOf(row.household_id) === -1) return { data: null, error: { message: 'new row violates row-level security policy for table "household_routines"', code: '42501' } };
          if (row.active === undefined) row.active = true;
          row.anchor_on = isoDay(new Date());
          row.next_due = routineNext(row, plusDays(isoDay(new Date()), -1));
        }
        if (this.t === 'benefits_enrollments') { if (!row.state) row.state = 'unknown'; if (row.reminders_off === undefined) row.reminders_off = false; }
        if (this.t === 'benefits_periods' && !row.eligibility) row.eligibility = 'unknown';
        if (this.t === 'benefits_user_cards') { if (!row.usage) row.usage = 'personal'; if (row.archived_at === undefined) row.archived_at = null; }
        row.created_at = new Date(Date.now() + db.seq).toISOString();
        rows.push(row); out.push(row);
        if (this.t === 'household_tasks') notifyAssigned(db, row, null, uid);
        activityFor(db, this.t, row, null, uid);
        if (this.t === 'shopping_items' && row.store_id) storeRemember(db, row, null);
      }
      if (this.t === 'household_routines') routineSync(db);
      if (this.t === 'home_maintenance_items') homeSync(db);
      save(db);
      return { data: this._one ? out[0] : (this.ret ? out : null), error: null };
    }
    if (this.op === 'update') {
      var changed = rows.filter(match);
      if (this.t === 'household_activity') return { data: null, error: { message: 'permission denied for table household_activity', code: '42501' } };
      if (this.t === 'household_routines') changed = changed.filter(function (r) { return adults.indexOf(r.household_id) !== -1; });
      // 0029: data only, and only while the mission is active.
      if (this.t === 'household_missions') {
        if (Object.keys(this.payload).some(function (k) { return k !== 'data' && k !== 'updated_at'; })) return { data: null, error: { message: 'permission denied for table household_missions', code: '42501' } };
        if (/[0-9]{9,}/.test(JSON.stringify(this.payload.data || {}).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '')))
          return { data: null, error: { message: 'new row for relation "household_missions" violates check constraint "household_missions_data_numbers"', code: '23514' } };
        changed = changed.filter(function (r) { return r.status === 'active'; });
      }
      // 0020 guard: only owners and adults remove a vendor.
      if (this.t === 'household_vendors' && 'active' in this.payload && changed.some(function (r) { return adults.indexOf(r.household_id) === -1; }))
        return { data: null, error: { message: 'Only an adult in the household can remove a vendor.', code: '42501' } };
      if (this.t === 'household_vendors' && /(code|pin|passcode|password|combo|combination)[^0-9a-z]{0,4}[0-9]{3,}/i.test(this.payload.notes || ''))
        return { data: null, error: { message: 'new row for relation "household_vendors" violates check constraint "household_vendors_notes_no_codes"', code: '23514' } };
      if (this.t === 'benefits_usage') {
        for (var c = 0; c < changed.length; c++) {
          var u = changed[c];
          if (u.status !== 'pending' || Object.keys(self.payload).some(function (key) { return key !== 'status'; }))
            return { data: null, error: { message: 'Only a pending entry can be confirmed or cancelled.', code: '42501' } };
          if (self.payload.status === 'confirmed') { var b2 = usageGuard(db, Object.assign({}, u, { status: 'confirmed' }), u); if (b2) return { data: null, error: b2 }; }
        }
      }
      changed.forEach(function (r) {
        var before = r.assigned_to, snapshot = Object.assign({}, r);
        Object.assign(r, self.payload);
        if (self.t === 'household_tasks') { homeTaskDone(db, r); notifyAssigned(db, r, before, uid); }
        activityFor(db, self.t, r, snapshot, uid);
        if (self.t === 'shopping_items' && 'store_id' in self.payload) storeRemember(db, r, snapshot);
        if (self.t === 'household_tasks') routineTaskDone(db, r, snapshot);
        if (self.t === 'household_routines') {
          var ref = 'routine:' + r.id;
          if (JSON.stringify([snapshot.kind, snapshot.weekdays, snapshot.month_day]) !== JSON.stringify([r.kind, r.weekdays, r.month_day])) {
            r.anchor_on = isoDay(new Date());
            r.next_due = routineNext(r, plusDays(isoDay(new Date()), -1));
            db.household_tasks = db.household_tasks.filter(function (t) { return !(t.source_ref === ref && !t.completed_at); });
          } else {
            db.household_tasks.forEach(function (t) { if (t.source_ref === ref && !t.completed_at) { t.title = r.title; t.assigned_to = r.assigned_to || null; } });
          }
        }
        // 0023: removing a store sends its items to "Any store" and forgets it.
        if (self.t === 'household_stores' && snapshot.active !== false && r.active === false) {
          db.shopping_items.forEach(function (i) { if (i.store_id === r.id) i.store_id = null; });
          db.item_store_memory = db.item_store_memory.filter(function (x) { return x.store_id !== r.id; });
        }
        // 0020: removing a vendor unlinks its upkeep.
        if (self.t === 'household_vendors' && snapshot.active && r.active === false)
          db.home_maintenance_items.forEach(function (i) { if (i.vendor_id === r.id) i.vendor_id = null; });
      });
      if (this.t === 'home_maintenance_items' || this.t === 'household_tasks' || this.t === 'household_assets') homeSync(db);
      if (this.t === 'household_routines' || this.t === 'household_tasks') routineSync(db);
      save(db); return { data: this.ret ? changed.map(function (r) { return Object.assign({}, r); }) : null, error: null };
    }
    if (this.op === 'delete') {
      var gone = rows.filter(match);
      db[this.t] = rows.filter(function (r) { return !match(r); }); save(db);
      return { data: this.ret ? gone : null, error: null };
    }
    var data = rows.filter(match).map(function (r) { return Object.assign({}, r); });
    if (this.t === 'household_members' && /households/.test(this.cols))
      // The embedded household follows its own RLS (an adviser whose access ended gets null).
      data.forEach(function (r) { r.households = db.households.find(function (h) { return h.id === r.household_id && (mine.indexOf(h.id) !== -1 || adv.indexOf(h.id) !== -1); }) || null; });
    this.orders.slice().reverse().forEach(function (o) {
      data.sort(function (a, b) { var x = a[o[0]], y = b[o[0]]; if (x === y) return 0; if (x === null || x === undefined) return 1; if (y === null || y === undefined) return -1; return (x < y ? -1 : 1) * (o[1] ? 1 : -1); });
    });
    if (this.head) return { data: null, count: data.length, error: null };
    if (this.lim !== null) data = data.slice(0, this.lim);
    if (this._one === 'maybe') return { data: data[0] || null, error: null };
    if (this._one === 'one') return data.length === 1 ? { data: data[0], error: null } : { data: null, error: { message: 'expected one row' } };
    return { data: data, error: null };
  };

  // Mirrors supabase/functions/gs-household-invite (tokens kept in clear here).
  function fakeInvite(db, body) {
    var uid = db.session && db.session.user.id;
    function fail(message) { return { data: null, error: { message: message, context: { json: async function () { return { error: message }; } } } }; }
    function ok(data) { save(db); return { data: Object.assign({ ok: true }, data), error: null }; }
    function find(token) { return db.household_invites.find(function (i) { return i._token === token; }); }
    function statusOf(inv) {
      if (!inv) return null;
      if (inv.revoked_at) return 'revoked';
      if (inv.accepted_at) return 'accepted';
      return new Date(inv.expires_at) < new Date() ? 'expired' : 'open';
    }
    if (body.action === 'create') {
      if (!uid) return fail('Sign in to use this.');
      if (!db.household_members.some(function (m) { return m.household_id === body.household_id && m.user_id === uid && m.role === 'owner'; }))
        return fail('Only the household owner can invite people.');
      if (db.household_members.some(function (m) { return m.household_id === body.household_id && m.email === body.email; }))
        return fail(body.email + ' is already a member of this household.');
      db.household_invites.forEach(function (i) { if (i.household_id === body.household_id && i.email === body.email && !i.accepted_at && !i.revoked_at) i.revoked_at = new Date().toISOString(); });
      var token = 'tok' + (++db.seq) + 'x' + Math.random().toString(36).slice(2);
      var inv = { id: 'inv' + db.seq, household_id: body.household_id, email: body.email, display_name: body.display_name || null, role: body.role === 'assistant' ? 'assistant' : 'adult',
        created_by: uid, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 7 * 864e5).toISOString(),
        accepted_at: null, revoked_at: null, _token: token };
      db.household_invites.push(inv);
      return ok({ token: token, invite_id: inv.id, expires_at: inv.expires_at, emailed: !db.emailOff });
    }
    if (body.action === 'revoke') {
      var r = db.household_invites.find(function (i) { return i.id === body.invite_id; });
      if (!r || !db.household_members.some(function (m) { return m.household_id === r.household_id && m.user_id === uid && m.role === 'owner'; }))
        return fail('Invitation not found.');
      r.revoked_at = new Date().toISOString();
      return ok({});
    }
    var invite = find(body.token);
    if (!invite) return fail('This invitation link is not valid.');
    var household = db.households.find(function (h) { return h.id === invite.household_id; });
    var inviter = db.household_members.find(function (m) { return m.user_id === invite.created_by; });
    var account = db.users.find(function (u) { return u.email === invite.email; });
    if (body.action === 'preview') {
      return ok({ household_name: household.name, inviter_name: (inviter && inviter.display_name) || 'The household owner',
        email: invite.email, display_name: invite.display_name, status: statusOf(invite), has_account: !!account });
    }
    if (body.action === 'accept') {
      if (statusOf(invite) !== 'open') return fail('This invitation can no longer be used.');
      var userId;
      if (account) {
        if (!uid || uid !== account.id) return fail('Sign in as ' + invite.email + ' to join.');
        userId = account.id;
      } else {
        if (!body.password || body.password.length < 10) return fail('Use a password of at least 10 characters.');
        userId = 'u' + (++db.seq);
        db.users.push({ id: userId, email: invite.email, password: body.password });
      }
      db.household_members.push({ household_id: invite.household_id, user_id: userId, role: invite.role || 'adult', email: invite.email,
        display_name: body.display_name || invite.display_name || null, created_at: new Date().toISOString() });
      invite.accepted_at = new Date().toISOString();
      return ok({ household_id: invite.household_id });
    }
    return fail('Unknown action.');
  }

  window.supabase = {
    createClient: function (url, key) {
      window.__createClientCalls = (window.__createClientCalls || 0) + 1;
      window.__createClientArgs = [url, key];
      return {
        auth: {
          getSession: async function () { var db = load(); return { data: { session: db.session }, error: null }; },
          signInWithPassword: async function (c) {
            var db = load(); var u = db.users.find(function (x) { return x.email === c.email && x.password === c.password; });
            if (!u) return { data: null, error: { message: 'Invalid login credentials' } };
            db.session = { user: { id: u.id, email: u.email } }; save(db); return { data: { session: db.session }, error: null };
          },
          signOut: async function () { var db = load(); db.session = null; save(db); return { error: null }; },
          updateUser: async function (attrs) {
            var db = load(); if (!db.session) return { data: null, error: { message: 'Auth session missing!' } };
            var u = db.users.find(function (x) { return x.id === db.session.user.id; });
            if (attrs.password) u.password = attrs.password; save(db); return { data: { user: db.session.user }, error: null };
          }
        },
        from: function (t) { return new Query(t, load()); },
        // 0025: the agents run in the database; the test seeds suggestions, so a run adds none.
        rpc: async function (name, args) {
          var db = load(), uid = db.session && db.session.user.id;
          function adult(h) { return db.household_members.some(function (m) { return m.household_id === h && m.user_id === uid && (m.role === 'owner' || m.role === 'adult'); }); }
          var denied = { data: null, error: { message: 'Only an adult in the household can see suggestions.', code: '42501' } };
          if (name === 'gs_agents_run_mine') { if (!adult(args.p_household)) return denied; db.agentRuns = (db.agentRuns || 0) + 1; save(db); return { data: 0, error: null }; }
          if (name === 'gs_suggestion_decide') {
            var sg = db.household_suggestions.find(function (x) { return x.id === args.p_id; });
            if (!sg || !(sg.for_user_id ? sg.for_user_id === uid : adult(sg.household_id))) return denied;
            if (sg.status !== 'pending') return { data: false, error: null };
            if (args.p_decision === 'snoozed') { sg.snoozed_until = new Date(Date.now() + 2 * 864e5).toISOString(); save(db); return { data: true, error: null }; }
            sg.status = args.p_decision; sg.decided_by = uid; sg.decided_at = new Date().toISOString(); save(db);
            return { data: true, error: null };
          }
          // 0029 missions, simplified: start from a suggestion, finish, stop.
          if (name === 'gs_mission_start') {
            var ss = db.household_suggestions.find(function (x) { return x.id === args.p_suggestion; });
            if (!ss || ss.kind !== 'insurance.start_mission' || !adult(ss.household_id)) return denied;
            var pl = ss.payload || {};
            var mm = db.household_missions.find(function (x) { return x.household_id === ss.household_id && x.due_date === pl.due; });
            if (!mm) {
              mm = { id: '00000000-0000-4000-8000-' + String(++db.seq).padStart(12, '0'), household_id: ss.household_id, kind: 'insurance.auto_renewal', due_date: pl.due, item_ids: pl.itemIds || [],
                status: 'active', data: { vehicles: pl.vehicles || [], packet: {}, requests: [] }, created_by: uid, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
              db.household_missions.push(mm);
            }
            if (ss.status === 'pending') { ss.status = 'approved'; ss.decided_by = uid; ss.decided_at = new Date().toISOString(); }
            save(db);
            return { data: mm.id, error: null };
          }
          if (name === 'gs_mission_close' || name === 'gs_mission_cancel') {
            var mc = db.household_missions.find(function (x) { return x.id === args.p_id; });
            if (!mc || !adult(mc.household_id)) return { data: null, error: { message: 'Only an adult in the household can change this mission.', code: '42501' } };
            if (mc.status !== 'active') return { data: false, error: null };
            if (name === 'gs_mission_cancel') { mc.status = 'cancelled'; mc.closed_at = new Date().toISOString(); save(db); return { data: true, error: null }; }
            var ch = args.p_choice || {}, term = ch.termDays;
            if ((term !== 182 && term !== 365) || !String(ch.insurer || '').trim()) return { data: null, error: { message: 'Pick a 6- or 12-month term and an insurer.', code: '22023' } };
            var today = isoDay(new Date()), next = plusDays(mc.due_date, term);
            while (next <= today) next = plusDays(next, term);
            db.home_maintenance_items.forEach(function (i) {
              if (mc.item_ids.indexOf(i.id) !== -1 && i.next_due === mc.due_date) { i.every_days = term; i.next_due = next; i.last_done = today; }
            });
            mc.status = 'done'; mc.closed_at = new Date().toISOString();
            mc.data = Object.assign({}, mc.data, { decision: { insurer: String(ch.insurer).trim(), termDays: term, kept: !!ch.kept, premiumCents: ch.premiumCents == null ? null : ch.premiumCents, decidedBy: uid, nextRenewal: next } });
            save(db);
            return { data: true, error: null };
          }
          return { data: null, error: { message: 'Unknown function ' + name } };
        },
        functions: {
          invoke: async function (name, opts) {
            var db = load(), body = (opts && opts.body) || {};
            if (name === 'gs-household-invite') return fakeInvite(db, body);
            if (name === 'gs-password-reset') { db.resetRequests = (db.resetRequests || []).concat([body.email]); save(db); return { data: { ok: true }, error: null }; }
            if (!db.session) return { data: null, error: { message: 'Sign in to use this.' } };
            if (name === 'gs-notify') {
              var me = db.session.user;
              if ((body.action !== 'test_digest' && body.action !== 'test_briefing') || !db.household_members.some(function (m) { return m.household_id === body.householdId && m.user_id === me.id; }))
                return { data: null, error: { message: 'Unknown request.' } };
              var horizon = plusDays(isoDay(new Date()), body.action === 'test_briefing' ? 0 : 7);
              if (body.action === 'test_briefing') db.testBriefings = (db.testBriefings || 0) + 1;
              var n = db.household_tasks.filter(function (t) { return t.household_id === body.householdId && !t.completed_at && t.due_at && t.due_at.slice(0, 10) <= horizon && (!t.assigned_to || t.assigned_to === me.id); }).length;
              db.testDigests = (db.testDigests || 0) + 1; save(db);
              return { data: { ok: true, email: me.email, tasks: n }, error: null };
            }
            if (name !== 'gs-ai-gateway' || body.task !== 'meal_plan.generate') return { data: null, error: { message: 'Unknown task.' } };
            var uid = db.session.user.id;
            var gm = db.household_members.find(function (m) { return m.household_id === body.household_id && m.user_id === uid; });
            if (!gm) return { data: null, error: { message: 'You are not a member of this household.' } };
            if (['owner', 'adult', 'member'].indexOf(gm.role) < 0) return { data: null, error: { message: 'Only an adult in the household can plan meals.' } };
            var today = new Date().toISOString().slice(0, 10);
            var used = db.gs_ai_usage.filter(function (u) { return u.household_id === body.household_id && u.created_at.slice(0, 10) === today; }).length;
            if (used >= 10) return { data: null, error: { message: "Your household has used today's 10 meal plans." } };
            db.gs_ai_usage.push({ id: 'u' + (++db.seq), household_id: body.household_id, user_id: uid, task: body.task, created_at: new Date().toISOString() });
            save(db);
            var names = ['Lemongrass chicken rice bowl', 'Pho ga', 'Salmon with greens', 'Tofu stir-fry', 'Shrimp spring rolls', 'Beef and broccoli', 'Vegetable curry'];
            var days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(function (label, i) {
              return { day: i + 1, label: label, meals: ['breakfast', 'lunch', 'dinner'].map(function (t, j) {
                return { mealType: t, title: (j === 2 ? names[i] : (t === 'breakfast' ? 'Greek yogurt & berries' : 'Chicken salad wrap')),
                  prepTimeMinutes: 10, cookTimeMinutes: 15 + j * 5,
                  ingredients: [{ name: 'Chicken breast', amount: '300 g' }, { name: 'Jasmine rice', amount: '1 cup' }],
                  steps: ['Prep the ingredients.', 'Cook and serve.'],
                  nutrition: { calories: 450 + j * 50, protein_g: 30, carbs_g: 40, fat_g: 15 } };
              }) };
            });
            var grocery = [
              { item: 'Chicken breast', quantity: '2 lb', category: 'Protein' }, { item: 'Jasmine rice', quantity: '5 lb', category: 'Pantry' },
              { item: 'Milk', quantity: '1 gal', category: 'Dairy' }, { item: 'Bok choy', quantity: '4 heads', category: 'Produce' },
              { item: 'Lemongrass', quantity: '3 stalks', category: 'Produce' }
            ];
            // Mirror the gateway's allergen flagging for the one allergen the sample can contain.
            if ((body.input.allergies || []).indexOf('shellfish') !== -1) {
              days.forEach(function (d) { d.meals.forEach(function (m) { if (/shrimp/i.test(m.title)) m.allergenWarning = ['shrimp']; }); });
            }
            return { data: { ok: true, task: body.task, model: 'fake', prefs: body.input, result: { days: days, grocery: grocery,
              macro: { calories: 1650, protein: 110, carbs: 160, fat: 55 } }, usage: { today: used + 1, limit: 10 } }, error: null };
          }
        }
      };
    }
  };
})();
