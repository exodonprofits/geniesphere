/**
 * Benefits & Memberships page (modules/benefits/index.html). ADR-027.
 * UI only: data goes through GenieSphere.benefits (benefits-api.js) and every
 * number comes from GenieSphere.benefitsRules (benefits-rules.js).
 * Owner-private: nothing here touches household tasks, notifications or Genie.
 */
(function () {
  'use strict';
  var GS = window.GenieSphere;
  var B = GS.benefits;
  var R = GS.benefitsRules;

  var CADENCE_ORDER = ['month', 'quarter', 'half_year', 'calendar_year', 'card_year', 'one_time', 'per_trip', 'none', null];
  var GROUP_LABELS = {
    month: 'Monthly', quarter: 'Quarterly', half_year: 'Every 6 months', calendar_year: 'Each calendar year',
    card_year: 'Each card year', one_time: 'One time', per_trip: 'Per trip', none: 'Memberships & access',
    'null': 'Terms to confirm'
  };
  var KINDS = [['credit', 'Credit ($)'], ['access', 'Access'], ['membership', 'Membership'], ['status', 'Status'], ['protection', 'Protection'], ['other', 'Other']];
  var ENROLL = [['unknown', 'Enrollment: not sure'], ['enrolled', 'Enrolled'], ['not_enrolled', 'Not enrolled'], ['not_required', 'No enrollment needed']];

  var state = {
    data: null, today: R.today(), ctx: null, filter: 'all', window: 'card_year',
    open: {},        // 'cardId:key:log|history|details' -> true
    keys: {},        // idempotency key per open form
    showHidden: {}, editing: {}, addingCustom: {}
  };
  try { state.window = localStorage.getItem('gs-benefits-window') || 'card_year'; } catch (e) {}

  function $(id) { return document.getElementById(id); }
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function icon(name, cls) { var s = el('span', cls); s.appendChild(GS.shell.icon(name)); return s; }
  function button(text, cls, onClick, label) {
    var b = el('button', cls || 'gs-link-btn', text);
    b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function field(labelText, input, hint) {
    var l = el('label', 'gs-label', labelText);
    if (hint) { l.appendChild(document.createTextNode(' ')); l.appendChild(el('span', 'gs-label-hint', hint)); }
    l.appendChild(input);
    return l;
  }
  function input(type, value, attrs) {
    var i = el('input', 'gs-input');
    i.type = type;
    if (value != null) i.value = value;
    Object.keys(attrs || {}).forEach(function (k) { i.setAttribute(k, attrs[k]); });
    return i;
  }
  function select(options, value, label) {
    var s = el('select', 'gs-input');
    options.forEach(function (o) { s.appendChild(new Option(o[1], o[0])); });
    if (value != null) s.value = value;
    if (label) s.setAttribute('aria-label', label);
    return s;
  }
  function show(message, isError) {
    $('status').textContent = message || '';
    $('status').classList.toggle('gs-error', !!isError);
  }
  function shortDate(d) {
    if (!d) return '';
    var p = d.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function money(c) { return R.formatMoney(c); }
  function moneyInput(value, placeholder) {
    var i = input('text', value == null ? '' : (value / 100).toFixed(2), { inputmode: 'decimal', autocomplete: 'off', placeholder: placeholder || '0.00' });
    return i;
  }
  function readMoney(i, optional) {
    var t = i.value.trim();
    if (!t) return optional ? null : undefined;
    var c = R.parseMoney(t);
    if (c == null) throw new Error('Enter an amount like 12.50.');
    return c;
  }
  function k(card, b, what) { return card.id + ':' + b.key + ':' + what; }
  function freshKey(id) { state.keys[id] = B.newKey(); return state.keys[id]; }

  // ── Derived data ─────────────────────────────────────────────────────────
  function product(card) { return state.data.products.filter(function (p) { return p.id === card.product_id; })[0] || null; }
  function enrollment(card, key) {
    return state.data.enrollments.filter(function (e) { return e.card_id === card.id && e.benefit_key === key; })[0] || null;
  }
  function anchor(card) { return card.opened_on || card.renewal_date; }
  function currentPeriod(card, b) {
    var p = b.cadence ? R.periodFor(b.cadence, state.today, anchor(card)) : null;
    if (!p || p.setup) return { calc: p, row: null };
    var row = state.data.periods.filter(function (x) { return x.card_id === card.id && x.benefit_key === b.key && x.period_start === p.start; })[0] || null;
    return { calc: p, row: row };
  }
  function usageFor(periodId) { return state.data.usage.filter(function (u) { return u.period_id === periodId; }); }
  function benefitsOf(card) { return R.effectiveBenefits(card, state.data.versions, state.data.rows, state.today); }
  function activeCards() {
    return state.data.cards.filter(function (c) { return !c.archived_at && (state.filter === 'all' || c.usage === state.filter); });
  }
  function windowFor(card) { return R.reportWindow(state.window, state.today, anchor(card)); }

  /** Saved value of one card in the selected window. */
  function cardValue(card) {
    var win = windowFor(card);
    var savings = 0, credits = 0;
    if (win) {
      var periodKey = {};
      state.data.periods.forEach(function (p) { if (p.card_id === card.id) periodKey[p.id] = p.benefit_key; });
      var kinds = {};
      benefitsOf(card).forEach(function (b) { kinds[b.key] = b.kind; });
      var byKey = {};
      var inWin = {};
      state.data.usage.forEach(function (u) {
        if (u.card_id !== card.id || u.entry !== 'use') return;
        if (u.used_on >= win.start && u.used_on < win.end) inWin[u.id] = true;
      });
      state.data.usage.forEach(function (u) {
        if (u.card_id !== card.id) return;
        if (!(inWin[u.id] || (u.entry === 'reversal' && inWin[u.reversal_of]))) return;
        var key = periodKey[u.period_id];
        (byKey[key] = byKey[key] || []).push(u);
      });
      Object.keys(byKey).forEach(function (key) {
        var r = R.realized(kinds[key] || 'other', byKey[key]);
        savings += r.savings; credits += r.credits;
      });
    }
    var net = R.netValue(card.annual_fee_cents, win, savings);
    return { window: win, savings: savings, credits: credits, net: net };
  }

  function reminderItems(cards) {
    var items = [];
    cards.forEach(function (card) {
      benefitsOf(card).forEach(function (b) {
        if (b.hidden) return;
        var cur = currentPeriod(card, b);
        var e = enrollment(card, b.key);
        var bal = cur.row ? R.balance(cur.row.allowance_cents, usageFor(cur.row.id)) : null;
        items.push({
          key: b.key, title: b.title, card: card.nickname, cardId: card.id, kind: b.kind, cadence: b.cadence,
          period: cur.calc, allowance: cur.row ? cur.row.allowance_cents : b.cap,
          remaining: bal ? bal.remaining : b.cap,
          enrollment: e ? e.state : 'unknown', enrollmentRequired: b.enrollmentRequired,
          remindersOff: !!(e && e.reminders_off), archived: !!card.archived_at,
          eligibility: cur.row ? cur.row.eligibility : 'unknown'
        });
      });
    });
    return items;
  }

  // ── Header: filter and window ────────────────────────────────────────────
  function renderFilter() {
    var box = $('filter');
    box.textContent = '';
    var cards = state.data.cards.filter(function (c) { return !c.archived_at; });
    var uses = [['personal', 'Personal'], ['business', 'Business']].filter(function (u) {
      return cards.some(function (c) { return c.usage === u[0]; });
    });
    box.hidden = uses.length < 2;
    if (box.hidden) { state.filter = 'all'; return; }
    [['all', 'All']].concat(uses).forEach(function (u) {
      var n = u[0] === 'all' ? cards.length : cards.filter(function (c) { return c.usage === u[0]; }).length;
      var b = button(u[1] + ' · ' + n, 'gs-seg-btn', function () { state.filter = u[0]; render(); });
      b.setAttribute('aria-pressed', String(state.filter === u[0]));
      box.appendChild(b);
    });
  }
  $('window').addEventListener('click', function (e) {
    var b = e.target.closest('.gs-seg-btn');
    if (!b) return;
    state.window = b.dataset.window;
    try { localStorage.setItem('gs-benefits-window', state.window); } catch (err) {}
    render();
  });
  function renderWindow() {
    $('window').querySelectorAll('.gs-seg-btn').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.window === state.window)); });
    $('window').hidden = !activeCards().length;
  }

  // ── Summary ──────────────────────────────────────────────────────────────
  function stat(label, value, note, tone) {
    var d = el('div', 'gs-stat gs-bn-stat' + (tone ? ' gs-bn-' + tone : ''));
    d.appendChild(el('p', 'gs-stat-label', label));
    d.appendChild(el('p', 'gs-stat-value', value));
    if (note) d.appendChild(el('p', 'gs-stat-note', note));
    return d;
  }
  function renderSummary(cards) {
    var box = $('summary');
    box.textContent = '';
    box.hidden = !cards.length;
    if (!cards.length) return;
    var fees = 0, feeUnknown = 0, saved = 0, net = 0, netCards = 0, incomplete = 0, left = 0, pending = 0;
    cards.forEach(function (card) {
      if (card.annual_fee_cents == null) feeUnknown++; else fees += card.annual_fee_cents;
      var v = cardValue(card);
      saved += v.savings;
      if (v.net.complete) { net += v.net.net; netCards++; } else incomplete++;
      benefitsOf(card).forEach(function (b) {
        if (b.hidden || b.kind !== 'credit' || b.capSource == null) return;
        var cur = currentPeriod(card, b);
        if (!cur.row || cur.row.eligibility === 'not_eligible') return;
        var e = enrollment(card, b.key);
        if (e && e.state === 'not_enrolled') return;
        var bal = R.balance(cur.row.allowance_cents, usageFor(cur.row.id));
        left += bal.remaining || 0;
        pending += bal.pending;
      });
    });
    var winLabel = state.window === 'card_year' ? 'each card’s membership year' : 'this calendar year';
    box.appendChild(stat('Annual fees', money(fees), feeUnknown ? feeUnknown + ' card' + (feeUnknown === 1 ? '' : 's') + ' without a fee entered' : 'What you pay'));
    box.appendChild(stat('Saved', money(saved), 'Confirmed, ' + winLabel));
    box.appendChild(netCards
      ? stat('Net value', money(net), incomplete ? 'Incomplete: ' + incomplete + ' card' + (incomplete === 1 ? '' : 's') + ' left out' : 'Saved minus fees', net >= 0 ? 'good' : 'bad')
      : stat('Net value', 'Incomplete', 'Add the fee and renewal or opened date'));
    box.appendChild(stat('Credits left', money(left), pending ? money(pending) + ' pending, not counted' : 'This period, verified or yours'));
  }

  // ── Needs attention ──────────────────────────────────────────────────────
  function renderAttention(cards) {
    var list = $('attention-list');
    list.textContent = '';
    var rem = R.reminders(reminderItems(cards), cards, state.today);
    $('attention').hidden = !rem.length;
    rem.slice(0, 10).forEach(function (r) {
      var li = el('li', 'gs-bn-alert');
      var tone = r.type === 'expiring' ? (r.daysLeft <= 2 ? 'urgent' : 'warn') : r.type === 'renewal' ? 'accent' : '';
      li.appendChild(el('span', 'gs-pill ' + tone, r.type === 'expiring' ? (r.daysLeft === 0 ? 'Ends today' : r.daysLeft + (r.daysLeft === 1 ? ' day' : ' days'))
        : r.type === 'renewal' ? 'Renewal' : 'Set up'));
      var text = r.type === 'expiring' ? money(r.remaining) + ' of ' + r.title + ' on ' + r.card + ' ends ' + shortDate(r.due) + '.'
        : r.type === 'renewal' ? r.card + ' renews ' + shortDate(r.due) + '. Worth keeping? Compare what you saved with the fee.'
        : r.text;
      li.appendChild(el('p', 'gs-bn-alert-text', text));
      var target = state.data.cards.filter(function (c) { return c.nickname === r.card; })[0];
      if (target) li.appendChild(button('View', 'gs-link-btn', function () {
        var node = $('card-' + target.id);
        if (node) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 'View ' + r.card));
      list.appendChild(li);
    });
    if (rem.length > 10) list.appendChild(el('li', 'gs-empty', '…and ' + (rem.length - 10) + ' more below.'));
  }

  // ── One benefit row ──────────────────────────────────────────────────────
  function benefitRow(card, b) {
    var li = el('li', 'gs-bn-benefit' + (b.hidden ? ' gs-bn-hidden' : ''));
    var cur = currentPeriod(card, b);
    var e = enrollment(card, b.key);
    var monetary = b.kind === 'credit';
    var bal = cur.row ? R.balance(cur.row.allowance_cents, usageFor(cur.row.id)) : null;

    var top = el('div', 'gs-bn-benefit-top');
    var main = el('div', 'gs-bn-benefit-main');
    main.appendChild(el('p', 'gs-task-title', b.title));
    var meta = el('p', 'gs-task-meta');
    if (monetary && bal && bal.allowance != null) {
      meta.appendChild(el('span', null, 'Used ' + money(bal.used) + ' of ' + money(bal.allowance)));
      meta.appendChild(el('strong', 'gs-bn-left', money(bal.remaining) + ' left'));
      if (bal.pending) meta.appendChild(el('span', null, money(bal.pending) + ' pending'));
      if (!cur.calc.open) meta.appendChild(el('span', null, 'ends ' + shortDate(R.lastDay(cur.calc))));
    } else if (monetary && b.cap == null) {
      meta.appendChild(el('span', null, b.verified ? 'Enter the amount you get' : 'Terms not confirmed'));
    } else if (cur.calc && cur.calc.setup) {
      meta.appendChild(el('span', null, 'Add the card’s opened or renewal date to track this'));
    } else if (!b.cadence) {
      meta.appendChild(el('span', null, 'Terms not confirmed'));
    } else {
      var uses = cur.row ? usageFor(cur.row.id).filter(function (u) { return u.entry === 'use' && u.status === 'confirmed'; }).length : 0;
      meta.appendChild(el('span', null, uses ? 'Used ' + uses + (uses === 1 ? ' time' : ' times') + (cur.calc.open ? '' : ' this period')
        : (b.terms || R.CADENCE_LABELS[b.cadence])));
    }
    main.appendChild(meta);
    var tags = el('p', 'gs-bn-tags');
    if (b.custom) tags.appendChild(el('span', 'gs-pill', 'Custom'));
    else if (b.capSource === 'you') tags.appendChild(el('span', 'gs-pill accent', 'Your amount'));
    else if (b.verified) tags.appendChild(el('span', 'gs-pill ok', 'Verified ' + shortDate(b.verifiedOn)));
    else tags.appendChild(el('span', 'gs-pill warn', 'Unverified'));
    if (e && e.state === 'enrolled') tags.appendChild(el('span', 'gs-pill ok', 'Enrolled'));
    else if (e && e.state === 'not_enrolled') tags.appendChild(el('span', 'gs-pill', 'Not enrolled'));
    else if (b.enrollmentRequired) tags.appendChild(el('span', 'gs-pill warn', 'Enrollment required'));
    if (cur.row && cur.row.eligibility === 'not_eligible') tags.appendChild(el('span', 'gs-pill', 'Not eligible'));
    main.appendChild(tags);
    top.appendChild(main);

    var actions = el('div', 'gs-bn-actions');
    if (cur.row && !card.archived_at) {
      actions.appendChild(button(monetary ? 'Log credit' : 'Log use', 'gs-btn gs-btn-sm', function () {
        toggle(k(card, b, 'log'));
      }, (monetary ? 'Log credit: ' : 'Log use: ') + b.title));
    }
    var hist = state.data.usage.filter(function (u) {
      return u.card_id === card.id && state.data.periods.some(function (p) { return p.id === u.period_id && p.benefit_key === b.key; });
    });
    if (hist.length) actions.appendChild(button('History (' + hist.length + ')', 'gs-link-btn', function () { toggle(k(card, b, 'history')); }, 'History: ' + b.title));
    actions.appendChild(button('Details', 'gs-link-btn', function () { toggle(k(card, b, 'details')); }, 'Details: ' + b.title));
    top.appendChild(actions);
    li.appendChild(top);

    if (state.open[k(card, b, 'log')] && cur.row) li.appendChild(logForm(card, b, cur, bal));
    if (state.open[k(card, b, 'history')]) li.appendChild(historyList(card, b, hist));
    if (state.open[k(card, b, 'details')]) li.appendChild(details(card, b, cur, e));
    return li;
  }

  function toggle(id) { state.open[id] = !state.open[id]; render(); }

  function logForm(card, b, cur, bal) {
    var id = k(card, b, 'log');
    var key = state.keys[id] || freshKey(id);
    var monetary = b.kind === 'credit';
    var form = el('form', 'gs-bn-form gs-form-grid');
    form.noValidate = true;
    var last = cur.calc.open ? state.today : (R.lastDay(cur.calc) < state.today ? R.lastDay(cur.calc) : state.today);
    var date = input('date', last, { min: cur.calc.open ? '' : cur.calc.start, max: last });
    var amount = moneyInput(null, monetary && bal && bal.remaining ? (bal.remaining / 100).toFixed(2) : '0.00');
    var worth = moneyInput(null, monetary ? 'same as the credit' : 'e.g. 45.00');
    var pending = input('checkbox');
    var note = input('text', '', { maxlength: '140', autocomplete: 'off', placeholder: 'e.g. Uber Eats order' });
    if (monetary) form.appendChild(field('Credit amount', amount));
    form.appendChild(field('Date', date, monetary ? '(the purchase date)' : null));
    form.appendChild(field(monetary ? 'Worth to you' : 'Value to you', worth, monetary ? '(optional, if less than the credit)' : '(optional; counts as savings)'));
    form.appendChild(field('Note', note, '(optional)'));
    if (monetary) {
      var pl = el('label', 'gs-bn-check gs-span-2');
      pl.appendChild(pending);
      pl.appendChild(el('span', null, 'The credit hasn’t posted yet (pending)'));
      form.appendChild(pl);
    }
    var foot = el('div', 'gs-span-2 gs-bn-form-foot');
    foot.appendChild(el('p', 'gs-hint', monetary && bal && bal.allowance != null
      ? money(bal.remaining) + ' left until ' + shortDate(R.lastDay(cur.calc)) + '. Pending credits don’t count until you confirm them.'
      : 'Logged uses are kept as history.'));
    var save = el('button', 'gs-btn gs-btn-primary gs-btn-sm', 'Save');
    save.type = 'submit';
    foot.appendChild(save);
    form.appendChild(foot);
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      save.disabled = true;
      try {
        var cents = monetary ? readMoney(amount) : 1;   // non-monetary: one use per entry
        if (cents == null) throw new Error('Enter the credit amount.');
        var res = await B.logUse({ period: cur.row, usedOn: date.value, cents: cents, realizedCents: readMoney(worth, true),
                                   pending: monetary && pending.checked, note: note.value, key: key });
        state.open[id] = false;
        delete state.keys[id];
        show(res === 'duplicate' ? 'Already saved.' : (monetary ? money(cents) + (pending.checked ? ' pending on ' : ' logged on ') : 'Logged use of ') + b.title + '.');
        await reload();
      } catch (err) { show(err.message, true); save.disabled = false; }
    });
    return form;
  }

  function historyList(card, b, hist) {
    var box = el('div', 'gs-bn-history');
    var periods = state.data.periods.filter(function (p) { return p.card_id === card.id && p.benefit_key === b.key; })
      .sort(function (a, c) { return a.period_start < c.period_start ? 1 : -1; });
    var monetary = b.kind === 'credit';
    periods.forEach(function (p) {
      var rows = hist.filter(function (u) { return u.period_id === p.id; });
      if (!rows.length) return;
      var open = p.period_end > '9000-01-01';
      box.appendChild(el('p', 'gs-bn-history-head', open ? 'All uses' : shortDate(p.period_start) + ' – ' + shortDate(R.addDays(p.period_end, -1))
        + (p.allowance_cents != null ? ' · ' + money(R.balance(p.allowance_cents, rows).remaining) + ' left' : '')));
      var ul = el('ul', 'gs-list');
      rows.slice().reverse().forEach(function (u) {
        var li = el('li', 'gs-bn-entry');
        var main = el('div', 'gs-grow');
        var what = u.entry === 'reversal' ? 'Reversal ' + money(u.credited_cents) : (monetary ? money(u.credited_cents) : 'Used');
        main.appendChild(el('p', 'gs-task-title', what + ' · ' + shortDate(u.used_on)));
        var bits = [];
        if (u.realized_value_cents != null) bits.push('worth ' + money(u.realized_value_cents));
        if (u.note) bits.push(u.note);
        if (bits.length) main.appendChild(el('p', 'gs-task-meta', bits.join(' · ')));
        li.appendChild(main);
        var tone = { pending: 'warn', confirmed: 'ok', cancelled: '' }[u.status];
        li.appendChild(el('span', 'gs-pill ' + tone, u.entry === 'reversal' ? 'Reversed' : u.status[0].toUpperCase() + u.status.slice(1)));
        if (u.status === 'pending') {
          li.appendChild(button('Confirm', 'gs-btn gs-btn-sm', async function () {
            try { await B.confirm(u.id); show('Confirmed.'); await reload(); } catch (err) { show(err.message, true); }
          }, 'Confirm ' + what));
          li.appendChild(button('Cancel', 'gs-link-btn', async function () {
            try { await B.cancel(u.id); show('Cancelled.'); await reload(); } catch (err) { show(err.message, true); }
          }, 'Cancel ' + what));
        } else if (u.entry === 'use' && u.status === 'confirmed' && monetary) {
          var reversed = hist.filter(function (x) { return x.reversal_of === u.id && x.status === 'confirmed'; })
            .reduce(function (s, x) { return s + x.credited_cents; }, 0);
          if (reversed < u.credited_cents) li.appendChild(button('Reverse', 'gs-link-btn', function () { reverseFlow(u, u.credited_cents - reversed); }, 'Reverse ' + what));
        }
        ul.appendChild(li);
      });
      box.appendChild(ul);
    });
    return box;
  }

  async function reverseFlow(use, max) {
    var text = window.prompt('Amount to reverse (refund or credit taken back), up to ' + money(max) + ':', (max / 100).toFixed(2));
    if (text == null) return;
    var cents = R.parseMoney(text);
    if (cents == null || cents < 1 || cents > max) { show('Enter an amount up to ' + money(max) + '.', true); return; }
    try {
      var res = await B.reverse(use, { cents: cents, usedOn: state.today, key: B.newKey() });
      show(res === 'duplicate' ? 'Already saved.' : 'Reversed ' + money(cents) + '.');
      await reload();
    } catch (err) { show(err.message, true); }
  }

  function details(card, b, cur, e) {
    var box = el('div', 'gs-bn-details');
    if (b.terms) box.appendChild(el('p', 'gs-bn-terms', b.terms));
    if (b.eligibility) box.appendChild(el('p', 'gs-hint', b.eligibility));
    if (b.sourceUrl) {
      var src = el('p', 'gs-hint');
      src.appendChild(document.createTextNode(b.verified ? 'Checked ' + shortDate(b.verifiedOn) + ' on ' : 'Source: '));
      var a = el('a', 'gs-item-action', 'the issuer’s page');
      a.href = b.sourceUrl; a.target = '_blank'; a.rel = 'noopener noreferrer';
      src.appendChild(a);
      src.appendChild(document.createTextNode('. Your account’s terms win if they differ.'));
      box.appendChild(src);
    } else if (!b.custom) {
      box.appendChild(el('p', 'gs-hint', 'Not verified from the issuer’s terms. Check your account, then enter your own amount below.'));
    }

    var grid = el('div', 'gs-form-grid gs-bn-form');
    var en = select(ENROLL, e ? e.state : 'unknown', 'Enrollment: ' + b.title);
    en.addEventListener('change', async function () {
      try { await B.setEnrollment(card.id, b.key, { state: en.value }); show(b.title + ': saved.'); await reload(); }
      catch (err) { show(err.message, true); }
    });
    grid.appendChild(field('Enrollment', en));

    var remind = el('label', 'gs-bn-check');
    var sw = input('checkbox');
    sw.className = 'gs-switch';
    sw.checked = !(e && e.reminders_off);
    sw.addEventListener('change', async function () {
      try { await B.setEnrollment(card.id, b.key, { remindersOff: !sw.checked }); await reload(); }
      catch (err) { show(err.message, true); }
    });
    remind.appendChild(sw);
    remind.appendChild(el('span', null, 'Remind me here before it ends'));
    grid.appendChild(remind);

    box.appendChild(grid);

    if (b.kind === 'credit' || b.custom) {
      var amountForm = el('form', 'gs-form-grid gs-bn-form');
      amountForm.noValidate = true;
      var amt = moneyInput(b.capSource === 'you' ? b.cap : null, b.cap != null ? (b.cap / 100).toFixed(2) : '0.00');
      var cad = select([['', 'How often…']].concat(R.CADENCES.map(function (c) { return [c, R.CADENCE_LABELS[c]]; })), b.cadence || '', 'How often: ' + b.title);
      amountForm.appendChild(field('Your amount per period', amt, '(from your account)'));
      amountForm.appendChild(field('Resets', cad));
      var f = el('div', 'gs-span-2 gs-bn-form-foot');
      f.appendChild(el('p', 'gs-hint', cur.row ? 'Changes apply from the next period; this period keeps ' + (cur.row.allowance_cents != null ? money(cur.row.allowance_cents) : 'its terms') + '.' : 'Tracking starts in the current period.'));
      var sv = el('button', 'gs-btn gs-btn-sm', 'Save amount');
      sv.type = 'submit';
      f.appendChild(sv);
      amountForm.appendChild(f);
      amountForm.addEventListener('submit', async function (ev) {
        ev.preventDefault();
        try {
          var cents = readMoney(amt, true);
          if (!cad.value) throw new Error('Choose how often it resets.');
          var p = { capCents: cents, cadence: cad.value };
          if (b.custom) { p.title = b.title; p.kind = b.kind; } else p.catalogVersionId = b.versionId;
          await B.saveBenefit(card.id, b.key, p);
          show(b.title + ': amount saved.');
          await reload();
        } catch (err) { show(err.message, true); }
      });
      box.appendChild(amountForm);
    }

    var tools = el('p', 'gs-bn-tools');
    if (cur.row) {
      var notEligible = cur.row.eligibility === 'not_eligible';
      tools.appendChild(button(notEligible ? 'Mark eligible this period' : 'Not eligible this period', 'gs-link-btn', async function () {
        try { await B.setEligibility(cur.row.id, notEligible ? 'eligible' : 'not_eligible'); await reload(); }
        catch (err) { show(err.message, true); }
      }));
    }
    var hideLabel = b.custom ? (b.hidden ? 'Restore this benefit' : 'Remove this benefit') : (b.hidden ? 'Show this benefit' : 'Hide this benefit');
    tools.appendChild(button(hideLabel, 'gs-link-btn gs-link-quiet', async function () {
      if (b.custom && !b.hidden && !window.confirm('Remove ' + b.title + '? Its history stays.')) return;
      try {
        if (b.rowId) await B.setBenefitActive(b.rowId, b.hidden);
        else await B.saveBenefit(card.id, b.key, { active: false, catalogVersionId: b.versionId });
        await reload();
      } catch (err) { show(err.message, true); }
    }));
    box.appendChild(tools);
    return box;
  }

  // ── One card ─────────────────────────────────────────────────────────────
  function cardPanel(card) {
    var p = product(card);
    var section = el('section', 'gs-panel gs-bn-card');
    section.id = 'card-' + card.id;
    var head = el('div', 'gs-panel-head');
    var left = el('div', 'gs-panel-head-left');
    left.appendChild(icon('card', 'gs-panel-icon'));
    var titles = el('div');
    titles.appendChild(el('h2', 'gs-panel-title', card.nickname));
    var sub = el('p', 'gs-panel-sub gs-asset-sub');
    sub.appendChild(el('span', null, (p ? p.display_name : 'Custom card') + (card.variant ? ' · ' + card.variant : '')));
    sub.appendChild(el('span', 'gs-pill gs-asset-use' + (card.usage === 'business' ? ' gs-use-business' : ''),
      card.usage === 'business' ? 'Business' + (card.business_label ? ' · ' + card.business_label : '') : 'Personal'));
    titles.appendChild(sub);
    left.appendChild(titles);
    head.appendChild(left);
    head.appendChild(el('span', 'gs-pill gs-pill-lg', card.annual_fee_cents == null ? 'Fee not set' : 'Fee ' + money(card.annual_fee_cents)));
    section.appendChild(head);

    var v = cardValue(card);
    var meta = el('div', 'gs-panel-body gs-bn-card-meta');
    meta.appendChild(el('p', 'gs-task-meta', card.renewal_date ? 'Renews ' + shortDate(card.renewal_date) : 'Renewal date not set'));
    if (v.net.complete) {
      meta.appendChild(el('p', 'gs-bn-net ' + (v.net.net >= 0 ? 'gs-bn-good' : 'gs-bn-bad'),
        'Saved ' + money(v.savings) + ' − fee ' + money(card.annual_fee_cents) + ' = ' + money(v.net.net) +
        ' (' + shortDate(v.window.start) + ' – ' + shortDate(R.addDays(v.window.end, -1)) + ')'));
    } else {
      meta.appendChild(el('p', 'gs-task-meta', 'Saved ' + money(v.savings) + (v.window ? ' this ' + (state.window === 'card_year' ? 'card year' : 'calendar year') : '') +
        ' · net value incomplete: ' + (card.annual_fee_cents == null ? 'add the fee you pay' : 'add the renewal or opened date')));
    }
    section.appendChild(meta);

    if (state.editing[card.id]) section.appendChild(editCardForm(card));

    var all = benefitsOf(card);
    var shown = all.filter(function (b) { return !b.hidden || state.showHidden[card.id]; });
    CADENCE_ORDER.forEach(function (c) {
      var group = shown.filter(function (b) { return (b.cadence || null) === c; });
      if (!group.length) return;
      section.appendChild(el('p', 'gs-bn-group', GROUP_LABELS[String(c)]));
      var ul = el('ul', 'gs-list gs-panel-body gs-bn-list');
      group.forEach(function (b) { ul.appendChild(benefitRow(card, b)); });
      section.appendChild(ul);
    });
    if (!all.length) section.appendChild(el('p', 'gs-panel-body gs-empty', 'No benefits yet. Add the ones this card gives you.'));

    if (state.addingCustom[card.id]) section.appendChild(customForm(card));

    var foot = el('div', 'gs-panel-foot gs-asset-foot');
    var hiddenN = all.filter(function (b) { return b.hidden; }).length;
    foot.appendChild(hiddenN ? button(state.showHidden[card.id] ? 'Hide hidden' : 'Show hidden (' + hiddenN + ')', 'gs-link-btn', function () {
      state.showHidden[card.id] = !state.showHidden[card.id]; render();
    }) : el('span'));
    var tools = el('span', 'gs-asset-tools');
    tools.appendChild(button(state.addingCustom[card.id] ? 'Cancel' : '+ Custom benefit', 'gs-link-btn', function () {
      state.addingCustom[card.id] = !state.addingCustom[card.id]; render();
    }));
    tools.appendChild(button(state.editing[card.id] ? 'Close' : 'Edit card', 'gs-link-btn', function () {
      state.editing[card.id] = !state.editing[card.id]; render();
    }));
    tools.appendChild(button('Archive', 'gs-link-btn gs-link-quiet', async function () {
      if (!window.confirm('Archive ' + card.nickname + '? Reminders stop; its history is kept.')) return;
      try { await B.archiveCard(card.id); show(card.nickname + ' archived.'); await reload(); } catch (err) { show(err.message, true); }
    }, 'Archive ' + card.nickname));
    foot.appendChild(tools);
    section.appendChild(foot);
    return section;
  }

  function editCardForm(card) {
    var form = el('form', 'gs-panel-body gs-form-grid gs-bn-form');
    form.noValidate = true;
    var nick = input('text', card.nickname, { maxlength: '60', autocomplete: 'off' });
    var fee = moneyInput(card.annual_fee_cents, 'e.g. 895.00');
    var ren = input('date', card.renewal_date || '');
    var opened = input('date', card.opened_on || '');
    var usage = select([['personal', 'Personal'], ['business', 'Business']], card.usage, 'Use');
    var biz = input('text', card.business_label || '', { maxlength: '80', autocomplete: 'off' });
    form.appendChild(field('Nickname', nick));
    form.appendChild(field('Annual fee you pay', fee, '(blank = unknown)'));
    form.appendChild(field('Next renewal', ren));
    form.appendChild(field('Opened', opened, '(sets the card year)'));
    form.appendChild(field('Use', usage));
    var bizField = field('Business', biz, '(optional)');
    bizField.hidden = card.usage !== 'business';
    usage.addEventListener('change', function () { bizField.hidden = usage.value !== 'business'; });
    form.appendChild(bizField);
    var foot = el('div', 'gs-span-2 gs-bn-form-foot');
    foot.appendChild(el('p', 'gs-hint', 'Changing dates only affects periods that haven’t started yet.'));
    var save = el('button', 'gs-btn gs-btn-primary gs-btn-sm', 'Save card');
    save.type = 'submit';
    foot.appendChild(save);
    form.appendChild(foot);
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      try {
        await B.updateCard(card.id, { nickname: nick.value, annualFeeCents: readMoney(fee, true), renewalDate: ren.value,
                                      openedOn: opened.value, usage: usage.value, businessLabel: biz.value });
        state.editing[card.id] = false;
        show(nick.value.trim() + ' saved.');
        await reload();
      } catch (err) { show(err.message, true); }
    });
    return form;
  }

  function customForm(card) {
    var form = el('form', 'gs-panel-body gs-form-grid gs-bn-form');
    form.noValidate = true;
    var title = input('text', '', { maxlength: '80', autocomplete: 'off', placeholder: 'e.g. Saks credit' });
    var kind = select(KINDS, 'credit', 'Kind');
    var amt = moneyInput(null, 'e.g. 50.00');
    var cad = select(R.CADENCES.map(function (c) { return [c, R.CADENCE_LABELS[c]]; }), 'half_year', 'Resets');
    form.appendChild(field('Benefit', title));
    form.appendChild(field('Kind', kind));
    var amtField = field('Amount per period', amt);
    form.appendChild(amtField);
    form.appendChild(field('Resets', cad));
    kind.addEventListener('change', function () {
      amtField.hidden = kind.value !== 'credit';
      if (kind.value !== 'credit' && cad.value !== 'per_trip') cad.value = 'none';
    });
    var foot = el('div', 'gs-span-2 gs-bn-form-foot');
    foot.appendChild(el('p', 'gs-hint', 'Use your account’s terms. Custom benefits count as savings once you log them.'));
    var save = el('button', 'gs-btn gs-btn-primary gs-btn-sm', 'Add benefit');
    save.type = 'submit';
    foot.appendChild(save);
    form.appendChild(foot);
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      try {
        var name = title.value.trim();
        if (!name) throw new Error('Name the benefit.');
        var cents = kind.value === 'credit' ? readMoney(amt) : null;
        if (kind.value === 'credit' && cents == null) throw new Error('Enter the amount per period.');
        var key = 'custom_' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) + '_' + Date.now().toString(36).slice(-4);
        await B.saveBenefit(card.id, key, { title: name, kind: kind.value, capCents: cents, cadence: cad.value });
        state.addingCustom[card.id] = false;
        show('Added ' + name + '.');
        await reload();
      } catch (err) { show(err.message, true); }
    });
    return form;
  }

  // ── Archived cards ───────────────────────────────────────────────────────
  function renderArchived() {
    var arch = state.data.cards.filter(function (c) { return c.archived_at; });
    $('archived').hidden = !arch.length;
    var list = $('archived-list');
    list.textContent = '';
    arch.forEach(function (card) {
      var li = el('li');
      li.appendChild(el('span', 'gs-grow', card.nickname));
      li.appendChild(button('Restore', 'gs-link-btn', async function () {
        try { await B.restoreCard(card.id); show(card.nickname + ' restored.'); await reload(); } catch (err) { show(err.message, true); }
      }, 'Restore ' + card.nickname));
      list.appendChild(li);
    });
  }

  // ── Add a card ───────────────────────────────────────────────────────────
  function fillProducts() {
    var s = $('ac-product');
    s.textContent = '';
    state.data.products.forEach(function (p) { s.appendChild(new Option(p.display_name + (p.variant ? ' (' + p.variant + ')' : ''), p.id)); });
    s.appendChild(new Option('Another card (I’ll add its benefits)', ''));
    productChanged();
  }
  function productChanged() {
    var p = state.data.products.filter(function (x) { return x.id === $('ac-product').value; })[0];
    $('ac-variant').value = p && p.variant ? p.variant : '';
    $('ac-nickname').placeholder = p ? p.display_name.replace(/^The /, '').replace(/ from American Express$/, '') : 'e.g. Sapphire Reserve';
    if (p && /business/i.test(p.variant || '')) { $('ac-usage').value = 'business'; }
    $('ac-business-wrap').hidden = $('ac-usage').value !== 'business';
    var verified = p ? state.data.versions.filter(function (v) { return v.product_id === p.id && v.verification === 'verified' && !v.effective_to; }).length : 0;
    $('ac-hint').textContent = p ? verified + ' benefits from the issuer’s official terms, checked ' +
      shortDate((state.data.versions.filter(function (v) { return v.product_id === p.id && v.verified_on; })[0] || {}).verified_on) + '.'
      : 'You’ll add this card’s benefits yourself.';
  }
  $('ac-product').addEventListener('change', productChanged);
  $('ac-usage').addEventListener('change', function () { $('ac-business-wrap').hidden = $('ac-usage').value !== 'business'; });
  $('add-form').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var btn = $('ac-btn');
    btn.disabled = true;
    try {
      var feeText = $('ac-fee').value.trim();
      var fee = feeText ? R.parseMoney(feeText) : null;
      if (feeText && fee == null) throw new Error('Enter the fee like 895 or 895.00.');
      var nickname = $('ac-nickname').value.trim() || $('ac-nickname').placeholder.replace(/^e\.g\. /, '');
      var card = await B.addCard({
        productId: $('ac-product').value || null, nickname: nickname, variant: $('ac-variant').value,
        usage: $('ac-usage').value, businessLabel: $('ac-business').value,
        annualFeeCents: fee,
        renewalDate: $('ac-renewal').value, openedOn: $('ac-opened').value,
        householdId: state.ctx ? state.ctx.householdId : null
      });
      ['ac-nickname', 'ac-fee', 'ac-renewal', 'ac-opened', 'ac-business'].forEach(function (id) { $(id).value = ''; });
      show(card.nickname + ' added.' + (card.product_id ? '' : ' Add its benefits below.'));
      if (!card.product_id) state.addingCustom[card.id] = true;
      await reload();
      var node = $('card-' + card.id);
      if (node) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) { show(err.message, true); }
    finally { btn.disabled = false; }
  });

  // ── Load and render ──────────────────────────────────────────────────────
  function render() {
    var cards = activeCards();
    renderFilter();
    renderWindow();
    renderSummary(cards);
    renderAttention(cards);
    var box = $('cards');
    box.textContent = '';
    cards.forEach(function (c) { box.appendChild(cardPanel(c)); });
    $('add-title').textContent = state.data.cards.some(function (c) { return !c.archived_at; }) ? 'Add another card' : 'Add a card';
    renderArchived();
  }

  async function reload() {
    state.today = R.today();
    state.data = await B.load();
    // Create this period's rows for benefits with known terms (idempotent).
    if (await B.ensurePeriods(state.data, state.today)) state.data = await B.load();
    render();
  }

  (async function init() {
    try {
      var session = await GS.auth.requireSession();
      if (!session) return;
      var noHousehold = false;
      try { state.ctx = await GS.household.current(); noHousehold = !state.ctx; } catch (e) { state.ctx = null; }
      // GenieSphere members only (ADR-028); the database enforces the same rule.
      if (noHousehold) {
        $('add-panel').hidden = true;
        $('window').hidden = true;
        show('You are not part of a household yet. Ask the household owner to invite you.');
        return;
      }
      state.data = await B.load();
      fillProducts();
      await reload();
    } catch (err) {
      show(err.message || 'Could not load Benefits.', true);
    }
  })();
})();
