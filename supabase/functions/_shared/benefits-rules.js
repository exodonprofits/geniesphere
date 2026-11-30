/**
 * Benefits & Memberships — deterministic rules (no database, no AI).
 * docs/BENEFITS-SPEC.md §7, ADR-027.
 *
 * Dates are 'YYYY-MM-DD' strings compared as dates only (no clock times, no
 * 30-day months). Money is integer cents. Period ends are exclusive.
 *
 * Anniversary rule (card_year): the anniversary is the anchor's month and day
 * in each year; Feb 29 becomes Feb 28 in years without one. Without an anchor
 * (renewal or opened date) a card-year benefit needs setup; it is never
 * guessed. Time zone: dates are the household's local date
 * (America/Chicago) until an issuer's own time zone is verified.
 *
 * Browser: window.GenieSphere.benefitsRules. Node: module.exports. Deno (gs-notify):
 * globalThis.GenieSphere.benefitsRules, from the identical copy in
 * supabase/functions/_shared/benefits-rules.js (a unit test keeps them equal).
 */
(function (root) {
  'use strict';

  var TZ = 'America/Chicago';
  var OPEN_START = '2000-01-01';
  var OPEN_END = '9999-01-01';
  var CADENCES = ['month', 'quarter', 'half_year', 'calendar_year', 'card_year', 'one_time', 'per_trip', 'none'];
  var CADENCE_LABELS = {
    month: 'Monthly', quarter: 'Quarterly', half_year: 'Every 6 months', calendar_year: 'Yearly (calendar)',
    card_year: 'Yearly (card year)', one_time: 'One time', per_trip: 'Per trip', none: 'Ongoing'
  };
  // Reminder lead times in days (spec §9). Renewal: 30.
  var LEAD_DAYS = { month: 5, quarter: 15, half_year: 15, calendar_year: 30, card_year: 30 };
  var RENEWAL_LEAD_DAYS = 30;

  function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }
  function fmt(y, m, d) { return pad(y, 4) + '-' + pad(m, 2) + '-' + pad(d, 2); }
  function parse(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) throw new Error('Not a date: ' + s);
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) throw new Error('Not a date: ' + s);
    return { y: y, m: mo, d: d };
  }
  function isDate(s) { try { parse(s); return true; } catch (e) { return false; } }
  function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }
  function daysInMonth(y, m) { return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]; }
  function toUTC(s) { var p = parse(s); return Date.UTC(p.y, p.m - 1, p.d); }
  function daysBetween(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 86400000); }
  function addDays(s, n) {
    var t = new Date(toUTC(s) + n * 86400000);
    return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  function firstOfMonth(y, m) {
    while (m > 12) { m -= 12; y += 1; }
    while (m < 1) { m += 12; y -= 1; }
    return fmt(y, m, 1);
  }

  /** Local calendar date in the household's time zone. */
  function today(now, tz) {
    var parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || TZ, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(now || new Date());
    var get = function (t) { return parts.filter(function (p) { return p.type === t; })[0].value; };
    return get('year') + '-' + get('month') + '-' + get('day');
  }

  /** The anchor's month/day in a given year (Feb 29 -> Feb 28 when needed). */
  function anniversaryIn(anchor, year) {
    var a = parse(anchor);
    return fmt(year, a.m, Math.min(a.d, daysInMonth(year, a.m)));
  }

  /**
   * The period containing `on`.
   * Returns {start, end} (end exclusive), {setup: 'anniversary'} when a
   * card-year benefit has no anchor, or null when the cadence is unknown.
   */
  function periodFor(cadence, on, anchor) {
    var p = parse(on);
    switch (cadence) {
      case 'month':
        return { start: fmt(p.y, p.m, 1), end: firstOfMonth(p.y, p.m + 1) };
      case 'quarter': {
        var qm = Math.floor((p.m - 1) / 3) * 3 + 1;
        return { start: fmt(p.y, qm, 1), end: firstOfMonth(p.y, qm + 3) };
      }
      case 'half_year':
        return p.m <= 6 ? { start: fmt(p.y, 1, 1), end: fmt(p.y, 7, 1) }
                        : { start: fmt(p.y, 7, 1), end: fmt(p.y + 1, 1, 1) };
      case 'calendar_year':
        return { start: fmt(p.y, 1, 1), end: fmt(p.y + 1, 1, 1) };
      case 'card_year': {
        if (!anchor || !isDate(anchor)) return { setup: 'anniversary' };
        var thisYear = anniversaryIn(anchor, p.y);
        return on < thisYear ? { start: anniversaryIn(anchor, p.y - 1), end: thisYear }
                             : { start: thisYear, end: anniversaryIn(anchor, p.y + 1) };
      }
      case 'one_time':
      case 'per_trip':
      case 'none':
        return { start: OPEN_START, end: OPEN_END, open: true };
      default:
        return null;
    }
  }

  /** The period right after `period` (contiguous: next.start === period.end). */
  function nextPeriod(cadence, period, anchor) {
    if (!period || period.open || period.setup) return null;
    return periodFor(cadence, period.end, anchor);
  }

  /** Last day a credit can be used in a period (end is exclusive). */
  function lastDay(period) { return addDays(period.end, -1); }

  /**
   * Balance of one period.
   * usages: rows with {entry: 'use'|'reversal', status, credited_cents}.
   * Pending entries are shown separately and never count as used.
   * remaining is null when the allowance is unknown.
   */
  function balance(allowanceCents, usages) {
    var used = 0, pending = 0, reversed = 0;
    (usages || []).forEach(function (u) {
      if (u.status === 'pending' && u.entry === 'use') pending += u.credited_cents;
      if (u.status !== 'confirmed') return;
      if (u.entry === 'use') used += u.credited_cents;
      else if (u.entry === 'reversal') reversed += u.credited_cents;
    });
    var net = used - reversed;
    var allowance = allowanceCents == null ? null : allowanceCents;
    return {
      allowance: allowance,
      used: net,
      pending: pending,
      reversed: reversed,
      remaining: allowance == null ? null : Math.max(0, allowance - net),
      overCap: allowance != null && net > allowance
    };
  }

  /**
   * What a period was actually worth to the owner.
   * credits: confirmed credits net of reversals.
   * savings: the owner's own estimate per use (realized_value_cents); for a
   * credit with no estimate the credit itself counts; for non-monetary
   * perks (lounge visits, bags) it defaults to zero. A reversal removes its
   * credit from both.
   */
  function realized(kind, usages) {
    var credits = 0, savings = 0;
    var byId = {};
    (usages || []).forEach(function (u) { byId[u.id] = u; });
    (usages || []).forEach(function (u) {
      if (u.status !== 'confirmed') return;
      if (u.entry === 'use') {
        credits += kind === 'credit' ? u.credited_cents : 0;
        savings += u.realized_value_cents != null ? u.realized_value_cents
                 : (kind === 'credit' ? u.credited_cents : 0);
      } else if (u.entry === 'reversal') {
        var orig = byId[u.reversal_of];
        credits -= kind === 'credit' ? u.credited_cents : 0;
        if (orig) {
          var origSaving = orig.realized_value_cents != null ? orig.realized_value_cents
                         : (kind === 'credit' ? orig.credited_cents : 0);
          // Remove the same share of the saving as of the credit.
          savings -= Math.round(origSaving * u.credited_cents / orig.credited_cents);
        }
      }
    });
    return { credits: Math.max(0, credits), savings: Math.max(0, savings) };
  }

  /**
   * Reporting window for value: the card-membership year (needs the renewal
   * date) or the calendar year. Never mixed.
   */
  function reportWindow(kind, on, renewalDate) {
    if (kind === 'card_year') {
      var p = periodFor('card_year', on, renewalDate);
      return p.setup ? null : { kind: 'card_year', start: p.start, end: p.end };
    }
    var c = periodFor('calendar_year', on);
    return { kind: 'calendar_year', start: c.start, end: c.end };
  }

  /** Net value = savings in the window minus the actual fee; incomplete if either is unknown. */
  function netValue(feeCents, window, savingsCents) {
    if (feeCents == null || !window) return { complete: false, net: null };
    return { complete: true, net: savingsCents - feeCents };
  }

  /**
   * In-module reminders (spec §9). items: one per benefit for the current period:
   *   {key, title, card, cadence, period, allowance, remaining, kind,
   *    enrollment ('unknown'|'enrolled'|'not_enrolled'|'not_required'),
   *    enrollmentRequired (true|false|null), remindersOff, archived, eligibility}
   * cards: [{nickname, renewal_date, archived}]
   * Returns [{type: 'expiring'|'setup'|'renewal', ...}] sorted by urgency.
   * Unknown terms or enrollment ask for setup; they never claim a credit expires.
   */
  function reminders(items, cards, on) {
    var out = [];
    (items || []).forEach(function (it) {
      if (it.archived || it.remindersOff || it.eligibility === 'not_eligible' || it.enrollment === 'not_enrolled') return;
      if (it.kind !== 'credit') return;
      if (!it.cadence || (it.period && it.period.setup) || it.allowance == null) {
        out.push({ type: 'setup', key: it.key, card: it.card, title: it.title,
                   text: 'Confirm the terms for ' + it.title + ' on ' + it.card + '.' });
        return;
      }
      if (it.enrollment === 'unknown' && it.enrollmentRequired !== false) {
        out.push({ type: 'setup', key: it.key, card: it.card, title: it.title,
                   text: 'Check whether ' + it.title + ' on ' + it.card + ' needs enrollment.' });
        return;
      }
      if (!it.period || it.period.open || it.remaining === 0) return;
      var lead = LEAD_DAYS[it.cadence];
      if (lead == null) return;
      var last = lastDay(it.period);
      var left = daysBetween(on, last);
      if (left < 0 || left > lead) return;
      out.push({ type: 'expiring', key: it.key, card: it.card, title: it.title, due: last, daysLeft: left,
                 remaining: it.remaining,
                 text: formatMoney(it.remaining) + ' of ' + it.title + ' on ' + it.card + ' ends ' + last + '.' });
    });
    (cards || []).forEach(function (c) {
      if (c.archived || !c.renewal_date || !isDate(c.renewal_date)) return;
      var left = daysBetween(on, c.renewal_date);
      if (left < 0 || left > RENEWAL_LEAD_DAYS) return;
      out.push({ type: 'renewal', card: c.nickname, due: c.renewal_date, daysLeft: left,
                 text: c.nickname + ' renews ' + c.renewal_date + '. Review whether it is worth keeping.' });
    });
    var rank = { expiring: 0, renewal: 1, setup: 2 };
    return out.sort(function (a, b) {
      if (rank[a.type] !== rank[b.type]) return rank[a.type] - rank[b.type];
      return (a.daysLeft == null ? 1e9 : a.daysLeft) - (b.daysLeft == null ? 1e9 : b.daysLeft);
    });
  }

  /**
   * The reminder input for reminders(): one item per visible benefit of each
   * given card, for its current period. data: {versions, rows, enrollments,
   * periods, usage} as loaded for one owner. Shared by the Benefits page and
   * the gs-notify server job so both remind about exactly the same things.
   */
  function reminderItems(data, cards, on) {
    var items = [];
    (cards || []).forEach(function (card) {
      var anchor = card.opened_on || card.renewal_date;
      effectiveBenefits(card, data.versions, data.rows, on).forEach(function (b) {
        if (b.hidden) return;
        var calc = b.cadence ? periodFor(b.cadence, on, anchor) : null;
        var row = null;
        if (calc && !calc.setup) {
          row = (data.periods || []).filter(function (x) {
            return x.card_id === card.id && x.benefit_key === b.key && x.period_start === calc.start;
          })[0] || null;
        }
        var e = (data.enrollments || []).filter(function (x) { return x.card_id === card.id && x.benefit_key === b.key; })[0] || null;
        var bal = row ? balance(row.allowance_cents, (data.usage || []).filter(function (u) { return u.period_id === row.id; })) : null;
        items.push({
          key: b.key, title: b.title, card: card.nickname, cardId: card.id, kind: b.kind, cadence: b.cadence,
          period: calc, allowance: row ? row.allowance_cents : b.cap,
          remaining: bal ? bal.remaining : b.cap,
          enrollment: e ? e.state : 'unknown', enrollmentRequired: b.enrollmentRequired,
          remindersOff: !!(e && e.reminders_off), archived: !!card.archived_at,
          eligibility: row ? row.eligibility : 'unknown'
        });
      });
    });
    return items;
  }

  /**
   * The catalog version of a benefit in effect on a date: effective_from on or
   * before it (or open), effective_to after it (exclusive, or open); the
   * highest version wins. Null if none applies.
   */
  function currentVersion(versions, benefitKey, on) {
    var best = null;
    (versions || []).forEach(function (v) {
      if (v.benefit_key !== benefitKey) return;
      if (v.effective_from && v.effective_from > on) return;
      if (v.effective_to && on >= v.effective_to) return;
      if (!best || v.version > best.version) best = v;
    });
    return best;
  }

  /**
   * The benefits of one card on a date: the catalog's current version of each
   * of its product's benefits, with the owner's override applied, plus the
   * owner's custom benefits. rows: benefits_card_benefits for any cards.
   * cap is the amount to track: the owner's own amount if set, else the
   * issuer's verified amount, else null (unknown, never counted).
   */
  function effectiveBenefits(card, versions, rows, on) {
    var mine = (rows || []).filter(function (r) { return r.card_id === card.id; });
    var out = [];
    var keys = [];
    (versions || []).forEach(function (v) {
      if (card.product_id && v.product_id === card.product_id && keys.indexOf(v.benefit_key) === -1) keys.push(v.benefit_key);
    });
    keys.forEach(function (key) {
      var v = currentVersion(versions.filter(function (x) { return x.product_id === card.product_id; }), key, on);
      if (!v) return;
      var o = mine.filter(function (r) { return r.benefit_key === key; })[0] || null;
      var verified = v.verification === 'verified';
      var issuerCap = verified ? v.cap_cents : null;
      var ownCap = o && o.cap_cents != null ? o.cap_cents : null;
      out.push({
        key: key, title: (o && o.title) || v.title, kind: (o && o.kind) || v.kind,
        cadence: (o && o.cadence) || (verified ? v.cadence : null),
        cap: ownCap != null ? ownCap : issuerCap,
        capSource: ownCap != null ? 'you' : (issuerCap != null ? 'issuer' : null),
        verified: verified, version: v.version, versionId: v.id, custom: false,
        hidden: !!(o && o.active === false), rowId: o ? o.id : null,
        periodSource: ownCap != null || (o && o.cadence) ? 'override' : 'catalog',
        enrollmentRequired: v.enrollment_required, eligibility: v.eligibility, terms: v.terms_summary,
        sourceUrl: v.source_url, verifiedOn: v.verified_on
      });
    });
    mine.forEach(function (r) {
      if (r.catalog_version_id || keys.indexOf(r.benefit_key) !== -1) return;
      out.push({
        key: r.benefit_key, title: r.title, kind: r.kind, cadence: r.cadence, cap: r.cap_cents,
        capSource: r.cap_cents != null ? 'you' : null, verified: false, version: null, versionId: null,
        custom: true, hidden: r.active === false, rowId: r.id, periodSource: 'custom',
        enrollmentRequired: null, eligibility: null, terms: null, sourceUrl: null, verifiedOn: null
      });
    });
    return out;
  }

  /** '$1,234.56' from integer cents (no floating-point money). */
  function formatMoney(cents) {
    if (cents == null) return '—';
    var neg = cents < 0, c = Math.abs(Math.round(cents));
    var dollars = String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '−$' : '$') + dollars + '.' + pad(c % 100, 2);
  }

  /** '12.50' or '$12.50' -> 1250; anything else -> null. */
  function parseMoney(text) {
    var m = /^\s*\$?\s*(\d{1,7})(?:\.(\d{1,2}))?\s*$/.exec(String(text == null ? '' : text));
    if (!m) return null;
    return parseInt(m[1], 10) * 100 + (m[2] ? parseInt((m[2] + '0').slice(0, 2), 10) : 0);
  }

  var api = {
    TZ: TZ, CADENCES: CADENCES, CADENCE_LABELS: CADENCE_LABELS, LEAD_DAYS: LEAD_DAYS,
    RENEWAL_LEAD_DAYS: RENEWAL_LEAD_DAYS, OPEN_START: OPEN_START, OPEN_END: OPEN_END,
    parse: parse, isDate: isDate, isLeap: isLeap, daysInMonth: daysInMonth, addDays: addDays,
    daysBetween: daysBetween, today: today, anniversaryIn: anniversaryIn, periodFor: periodFor,
    nextPeriod: nextPeriod, lastDay: lastDay, balance: balance, realized: realized,
    reportWindow: reportWindow, netValue: netValue, reminders: reminders, reminderItems: reminderItems, currentVersion: currentVersion, effectiveBenefits: effectiveBenefits,
    formatMoney: formatMoney, parseMoney: parseMoney
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.GenieSphere = root.GenieSphere || {};
    root.GenieSphere.benefitsRules = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null);
