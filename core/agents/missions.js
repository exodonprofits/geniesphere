/**
 * Missions (Core): errands a Genie runs over days (ADR-038, ADR-043).
 * The first one is the car insurance renewal (migration 0029): the Insurance
 * Genie notices a policy renewing in 7-45 days and suggests it in the inbox;
 * an owner or adult starts it, and this file runs the mission page:
 *
 *   1. quote packet   vehicles (from Home), drivers, current insurer and
 *                     premium, coverage wishes. Never license numbers, VINs
 *                     or policy numbers (checkText; the database refuses 9+
 *                     digits too).
 *   2. requests       up to 3 agents from Vendors & staff with an email. Each
 *                     request is drafted (AI, else a template), edited, and
 *                     sent by the person from their own Mail. After 3 days
 *                     without a quote, a follow-up is offered once.
 *   3. quotes         entered by the person; compared by yearly cost.
 *   4. decide         gs_mission_close renews the vehicles' insurance items.
 *
 *   await GenieSphere.missions.active(householdId)     -> [mission]
 *   await GenieSphere.missions.get(id)                 -> mission | null
 *   await GenieSphere.missions.start(suggestion)       -> mission id
 *   await GenieSphere.missions.save(mission, data)     -> mission (data replaced)
 *   await GenieSphere.missions.close(mission, choice)  choice { insurer, termDays, premiumCents?, kept? }
 *   await GenieSphere.missions.cancel(mission)
 *   await GenieSphere.missions.vehicles(mission)       -> [{ name, description, usage }]
 *   await GenieSphere.missions.drivers(householdId)    -> ['Jimmy', 'Lan', …] members and people
 *   await GenieSphere.missions.agents(householdId)     -> [vendor with email] insurance trades first
 *   await GenieSphere.missions.draft(mission, vendor, ctx) -> { subject, body, ai }
 *
 * Pure helpers (also in Node for tests/unit/missions.test.js): checkText,
 * annualCents, compare, needsFollowUp, progress, requestTemplate,
 * followUpTemplate, mailtoHref, formatMoney, parseMoney.
 *
 * mission: { id, household_id, kind, due_date, item_ids, status, data, created_at }
 * data:    { vehicles: [name], packet: { insurer, premiumCents, termDays, coverage, notes, drivers: [name] },
 *            requests: [{ vendorId, name, sentAt, followedUpAt, quote: { insurer, premiumCents, termDays, notes, at } }],
 *            decision: { insurer, termDays, premiumCents, kept, nextRenewal } }
 */
(function (root) {
  'use strict';

  var MAX_AGENTS = 3;
  var FOLLOW_UP_DAYS = 3;
  var TERMS = [[182, '6 months'], [365, '12 months']];
  var INSURANCE_TRADE = /insur|agent|broker/i;

  // Never-store list: license, VIN, policy or card numbers. Refused: 7+ digits
  // in a row, 9+ digits split by spaces or dashes (A123-4567-8901), or one
  // 11-17 character word mixing letters and digits (a VIN).
  var NUMBER_MSG = 'Leave out license, policy and VIN numbers. The agent asks for those on a call.';
  function checkText(text) {
    var t = String(text || '');
    if (/[0-9]{7,}/.test(t)) return NUMBER_MSG;
    var runs = t.match(/[0-9][0-9 -]*[0-9]/g) || [];
    if (runs.some(function (r) { return r.replace(/[^0-9]/g, '').length >= 9; })) return NUMBER_MSG;
    var words = t.split(/[^A-Za-z0-9]+/);
    if (words.some(function (w) { return w.length >= 11 && w.length <= 17 && /[0-9]/.test(w) && /[A-Za-z]/.test(w); })) return NUMBER_MSG;
    return null;
  }

  function annualCents(premiumCents, termDays) {
    if (premiumCents == null || !termDays) return null;
    return termDays === 182 ? premiumCents * 2 : Math.round(premiumCents * 365 / termDays);
  }

  /** Quotes in, cheapest first per year, with the saving against the current policy. */
  function compare(packet, requests) {
    var p = packet || {};
    var current = annualCents(p.premiumCents, p.termDays);
    var rows = (requests || []).filter(function (r) { return r.quote && r.quote.premiumCents != null; }).map(function (r) {
      var a = annualCents(r.quote.premiumCents, r.quote.termDays);
      return { vendorId: r.vendorId, agent: r.name, insurer: r.quote.insurer, premiumCents: r.quote.premiumCents, termDays: r.quote.termDays,
               notes: r.quote.notes || '', annual: a, saving: current != null ? current - a : null };
    }).sort(function (x, y) { return x.annual - y.annual; });
    if (rows.length) rows[0].lowest = true;
    return { current: current, rows: rows };
  }

  function daysSince(iso, now) {
    return Math.floor(((now || new Date()).getTime() - new Date(iso).getTime()) / 864e5);
  }
  /** Sent 3+ days ago, no quote, not followed up yet. */
  function needsFollowUp(r, now) {
    return !!(r && r.sentAt && !r.quote && !r.followedUpAt && daysSince(r.sentAt, now) >= FOLLOW_UP_DAYS);
  }

  /** Where the mission is: { step: 1-4, text } for the page and the dashboard. */
  function progress(mission, now) {
    var d = (mission && mission.data) || {};
    var reqs = d.requests || [];
    var sent = reqs.filter(function (r) { return r.sentAt; }).length;
    var quotes = reqs.filter(function (r) { return r.quote; }).length;
    var follow = reqs.filter(function (r) { return needsFollowUp(r, now); });
    if (mission && mission.status === 'done') return { step: 4, text: 'Done' };
    if (!d.packet || !d.packet.savedAt) return { step: 1, text: 'Next: check the quote packet' };
    if (!sent) return { step: 2, text: reqs.length ? 'Next: send the requests' : 'Next: pick up to 3 agents' };
    var bits = [sent + ' of ' + reqs.length + ' sent', quotes + (quotes === 1 ? ' quote' : ' quotes') + ' in'];
    if (follow.length) bits.push('follow up with ' + follow.map(function (r) { return r.name; }).join(', '));
    return { step: quotes ? 3 : 2, text: bits.join(' · ') };
  }

  function longDate(iso) {
    var p = String(iso || '').split('-');
    if (p.length !== 3) return 'soon';
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  }
  function firstWord(name) { return String(name || '').trim().split(/\s+/)[0] || 'there'; }
  function listText(xs) {
    xs = (xs || []).filter(Boolean);
    if (xs.length <= 1) return xs.join('');
    return xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
  }

  /** The plain request, when AI isn't available. */
  function requestTemplate(o) {
    var p = o.packet || {};
    var term = p.termDays === 365 ? '12-month' : '6-month';
    var lines = [
      'Hi ' + firstWord(o.vendorName) + ',',
      '',
      'Our auto insurance renews on ' + longDate(o.due) + (p.insurer ? ' (currently with ' + p.insurer + ')' : '') +
        ', and I’d like a quote for a ' + term + ' policy before then.',
      '',
      'Vehicles: ' + (listText(o.vehicles) || 'our cars') + '.',
      'Drivers: ' + (listText(p.drivers) || 'to confirm on a call') + '.',
      'Coverage: ' + (p.coverage || 'the same coverage as now') + '.'
    ];
    if (p.notes) lines.push(p.notes);
    lines.push('', 'Happy to share license numbers and VINs on a call. Thank you!', '', firstWord(o.sender));
    return { subject: 'Auto insurance quote before ' + longDate(o.due).replace(/, \d{4}$/, ''), body: lines.join('\n') };
  }
  function followUpTemplate(o) {
    return {
      subject: 'Following up: auto insurance quote',
      body: 'Hi ' + firstWord(o.vendorName) + ',\n\nJust following up on my note about an auto insurance quote. Our policy renews on ' +
        longDate(o.due) + '. Is there anything else you need from me?\n\nThanks,\n' + firstWord(o.sender)
    };
  }
  function mailtoHref(email, subject, body) {
    return 'mailto:' + encodeURIComponent(email || '') + '?subject=' + encodeURIComponent(subject || '') + '&body=' + encodeURIComponent(body || '');
  }
  function formatMoney(cents) {
    if (cents == null) return '—';
    var c = Math.abs(Math.round(cents));
    return (cents < 0 ? '−$' : '$') + String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (c % 100 ? '.' + String(c % 100).padStart(2, '0') : '');
  }
  /** '1,840' or '$1,840.50' -> 184000 / 184050; else null. */
  function parseMoney(text) {
    var m = /^\s*\$?\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,6})(?:\.([0-9]{1,2}))?\s*$/.exec(String(text == null ? '' : text));
    if (!m) return null;
    return parseInt(m[1].replace(/,/g, ''), 10) * 100 + (m[2] ? parseInt((m[2] + '0').slice(0, 2), 10) : 0);
  }

  var api = {
    MAX_AGENTS: MAX_AGENTS, FOLLOW_UP_DAYS: FOLLOW_UP_DAYS, TERMS: TERMS,
    checkText: checkText, annualCents: annualCents, compare: compare, needsFollowUp: needsFollowUp, progress: progress,
    requestTemplate: requestTemplate, followUpTemplate: followUpTemplate, mailtoHref: mailtoHref,
    formatMoney: formatMoney, parseMoney: parseMoney, longDate: longDate
  };

  // ── Browser: database and AI ──
  if (root && root.document) {
    var GS = function () { return root.GenieSphere; };
    var db = function () { return GS().getSupabase(); };
    var check = function (res) { if (res.error) throw res.error; return res.data; };
    var COLS = 'id, household_id, kind, due_date, item_ids, status, data, created_at, updated_at';

    api.active = async function (householdId) {
      return check(await db().from('household_missions').select(COLS).eq('household_id', householdId).eq('status', 'active')
        .order('due_date', { ascending: true })) || [];
    };
    api.get = async function (id) {
      return check(await db().from('household_missions').select(COLS).eq('id', id).maybeSingle());
    };
    api.start = async function (s) {
      var id = check(await db().rpc('gs_mission_start', { p_suggestion: s.id }));
      if (!id) throw new Error('Couldn’t start the mission. Try again.');
      return id;
    };
    api.save = async function (mission, data) {
      var out = check(await db().from('household_missions').update({ data: data, updated_at: new Date().toISOString() })
        .eq('id', mission.id).select(COLS));
      if (!out || !out.length) throw new Error('This mission is closed, or only an adult can change it.');
      return out[0];
    };
    api.close = async function (mission, choice) {
      var ok = check(await db().rpc('gs_mission_close', { p_id: mission.id, p_choice: choice }));
      if (!ok) throw new Error('Someone already finished this mission.');
    };
    api.cancel = async function (mission) {
      check(await db().rpc('gs_mission_cancel', { p_id: mission.id }));
    };
    api.vehicles = async function (mission) {
      var ids = mission.item_ids || [];
      if (!ids.length) return [];
      var items = check(await db().from('home_maintenance_items').select('asset_id').in('id', ids)) || [];
      var assetIds = items.map(function (i) { return i.asset_id; }).filter(Boolean);
      if (!assetIds.length) return [];
      return check(await db().from('household_assets').select('id, name, description, usage').in('id', assetIds)) || [];
    };
    api.drivers = async function (householdId) {
      var got = await Promise.all([
        db().from('household_members').select('display_name, email, role').eq('household_id', householdId),
        db().from('household_assets').select('name').eq('household_id', householdId).eq('kind', 'person').eq('active', true)
      ]);
      var names = [];
      (check(got[0]) || []).forEach(function (m) {
        if (m.role === 'adviser') return;
        var n = String(m.display_name || '').trim() || String(m.email || '').split('@')[0];
        if (n) names.push(n);
      });
      (check(got[1]) || []).forEach(function (p) { names.push(String(p.name).trim()); });
      var seen = {};
      return names.filter(function (n) { var k = n.toLowerCase(); if (seen[k]) return false; seen[k] = true; return true; });
    };
    api.agents = async function (householdId) {
      var rows = check(await db().from('household_vendors').select('id, name, trade, company, email, kind')
        .eq('household_id', householdId).eq('active', true).order('name', { ascending: true })) || [];
      return rows.filter(function (v) { return v.email && v.kind !== 'staff'; }).sort(function (a, b) {
        return (INSURANCE_TRADE.test(b.trade || '') ? 1 : 0) - (INSURANCE_TRADE.test(a.trade || '') ? 1 : 0);
      });
    };
    // AI writes it through the gateway (task agent.draft); the template if not.
    api.draft = async function (mission, vendor, ctx) {
      try {
        var res = await GS().ai.request({ task: 'agent.draft', householdId: mission.household_id, input: { missionId: mission.id, vendorId: vendor.id } });
        if (res && res.result && res.result.body) return { subject: String(res.result.subject || ''), body: String(res.result.body), ai: true };
      } catch (e) { /* the template below */ }
      var t = requestTemplate({ vendorName: vendor.name, due: mission.due_date, packet: (mission.data || {}).packet,
        vehicles: (ctx && ctx.vehicles) || [], sender: ctx && ctx.sender });
      t.ai = false;
      return t;
    };
  }

  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.GenieSphere = root.GenieSphere || {};
    root.GenieSphere.missions = api;
  }
})(typeof window !== 'undefined' ? window : null);
