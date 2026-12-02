/**
 * Morning briefing (ADR-032): what one member's email says today. Pure and
 * deterministic: no database, no AI. Used by gs-notify; unit-tested in
 * tests/unit/briefing.test.js.
 *
 *   GenieSphere.briefing.build({
 *     member:  { user_id, role },                 role 'adviser' sees only their own tasks
 *     members: [{ user_id, display_name, email }], names for "who"
 *     tasks:   [{ title, due_at, assigned_to, completed_at, source_module }],
 *     today:   'YYYY-MM-DD' (Chicago),
 *     dinner:  'Pho ga' | null,                   not shown to advisers
 *     grocery: 5,                                 unchecked items; not shown to advisers
 *     benefits:[{ type: 'expiring'|'renewal', title, card, due, daysLeft, remaining }],
 *     money:   function (cents) -> '$12.00'
 *     suggestions: { total, fresh }               Approvals inbox (ADR-039), owners and adults only:
 *                                                 pending, and how many are new since yesterday
 *   }) -> { overdue: [row], today: [row], benefits: [text], dinner, grocery, suggestions, quiet, subject, more }
 *
 * row: { title, due, who, source }. quiet = nothing overdue, due today or
 * ending soon, and no new suggestion: no email (owner decision 2026-12-01). Tasks are the member's
 * own or unassigned; an adviser's only their own (ADR-029). Due days are the
 * date part of due_at, as in the weekly summary.
 *
 * Deno: globalThis.GenieSphere.briefing. Node: module.exports.
 */
(function (root) {
  'use strict';

  var SOURCES = { home: 'Home Genie', nutrition: 'Nutrition', grocery: 'Grocery' };
  var MAX_ROWS = 8;

  function dayDiff(a, b) {
    return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
  }
  function overdueLabel(dueDay, today) {
    var late = dayDiff(dueDay, today);
    return late === 1 ? 'Due yesterday' : late + ' days overdue';
  }
  function nameOf(members, userId) {
    var m = (members || []).filter(function (x) { return x.user_id === userId; })[0];
    if (!m) return null;
    return m.display_name || String(m.email || '').split('@')[0] || null;
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  function build(input) {
    var o = input || {};
    var member = o.member || {};
    var adviser = member.role === 'adviser';
    var today = o.today;
    var money = o.money || function (c) { return '$' + (c / 100).toFixed(2); };

    var overdue = [], dueToday = [];
    (o.tasks || []).forEach(function (t) {
      if (t.completed_at || !t.due_at) return;
      var mine = t.assigned_to === member.user_id;
      if (adviser ? !mine : !(mine || !t.assigned_to)) return;
      var dueDay = String(t.due_at).slice(0, 10);
      if (dueDay > today) return;
      var row = { title: t.title, due: dueDay === today ? 'Due today' : overdueLabel(dueDay, today),
                  who: mine ? 'You' : 'Anyone', source: SOURCES[t.source_module] || null, day: dueDay };
      (dueDay === today ? dueToday : overdue).push(row);
    });
    overdue.sort(function (a, b) { return a.day < b.day ? -1 : a.day > b.day ? 1 : 0; });

    var benefits = adviser ? [] : (o.benefits || []).map(function (r) {
      if (r.type === 'renewal') {
        return r.card + ' renews ' + (r.daysLeft === 0 ? 'today' : r.daysLeft === 1 ? 'tomorrow' : 'in ' + r.daysLeft + ' days') +
          '. Worth keeping? Compare what you saved with the fee.';
      }
      return money(r.remaining) + ' of ' + r.title + ' on ' + r.card + ' ends ' +
        (r.daysLeft === 0 ? 'today' : r.daysLeft === 1 ? 'tomorrow' : 'in ' + r.daysLeft + ' days') + '.';
    });

    var adult = member.role === 'owner' || member.role === 'adult';
    var sg = adult && o.suggestions ? o.suggestions : { total: 0, fresh: 0 };
    var waiting = Math.max(0, Number(sg.total) || 0);
    var fresh = Math.min(waiting, Math.max(0, Number(sg.fresh) || 0));

    var quiet = !overdue.length && !dueToday.length && !benefits.length && !fresh;
    var bits = [];
    if (overdue.length) bits.push(overdue.length + ' overdue');
    if (dueToday.length) bits.push(dueToday.length + ' due today');
    if (benefits.length) bits.push(plural(benefits.length, 'benefit reminder', 'benefit reminders'));
    if (waiting) bits.push(plural(waiting, 'suggestion', 'suggestions') + ' to approve');
    var subject = quiet ? 'You’re all caught up today' : 'Today: ' + bits.join(', ');
    var more = Math.max(0, overdue.length - MAX_ROWS) + Math.max(0, dueToday.length - MAX_ROWS);

    return {
      overdue: overdue.slice(0, MAX_ROWS).map(strip), today: dueToday.slice(0, MAX_ROWS).map(strip),
      benefits: benefits.slice(0, 5), dinner: adviser ? null : (o.dinner || null),
      grocery: adviser ? 0 : Math.max(0, Number(o.grocery) || 0), suggestions: waiting, quiet: quiet, subject: subject, more: more,
      total: overdue.length + dueToday.length
    };
  }
  function strip(r) { return { title: r.title, due: r.due, who: r.who, source: r.source }; }

  // Monday (YYYY-MM-DD) of the week containing `day`, and tonight's dinner from
  // a saved plan (household_meal_plans.plan, days Monday..Sunday).
  function mondayOf(day) {
    var d = new Date(day + 'T00:00:00Z');
    var back = (d.getUTCDay() + 6) % 7;
    return new Date(d.getTime() - back * 864e5).toISOString().slice(0, 10);
  }
  function dinnerFrom(plan, day) {
    var days = plan && Array.isArray(plan.days) ? plan.days : [];
    var d = days[(new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7];
    var meals = d && Array.isArray(d.meals) ? d.meals : [];
    var m = meals.filter(function (x) { return x && x.mealType === 'dinner'; })[0];
    return m && m.title ? String(m.title).slice(0, 120) : null;
  }

  var api = { build: build, mondayOf: mondayOf, dinnerFrom: dinnerFrom, nameOf: nameOf, MAX_ROWS: MAX_ROWS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.GenieSphere = root.GenieSphere || {};
    root.GenieSphere.briefing = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : null);
