/**
 * Benefits & Memberships: data access (module service). ADR-027.
 *
 *   await GenieSphere.benefits.load()                     -> { products, versions, cards, rows, enrollments, periods, usage }
 *   await GenieSphere.benefits.addCard({ productId?, nickname, variant?, usage, businessLabel?,
 *                                        annualFeeCents?, renewalDate?, openedOn?, householdId? })
 *   await GenieSphere.benefits.updateCard(id, { nickname?, annualFeeCents?, renewalDate?, openedOn?,
 *                                               usage?, businessLabel?, variant? })
 *   await GenieSphere.benefits.archiveCard(id) / restoreCard(id)
 *   await GenieSphere.benefits.saveBenefit(cardId, key, { title?, kind?, capCents?, cadence?, active?, catalogVersionId? })
 *   await GenieSphere.benefits.setBenefitActive(rowId, active)   hide/show (custom: remove/restore)
 *   await GenieSphere.benefits.setEligibility(periodId, 'eligible'|'not_eligible'|'unknown')
 *   await GenieSphere.benefits.setEnrollment(cardId, key, { state?, remindersOff? })
 *   await GenieSphere.benefits.ensurePeriods(data, today)   creates missing current periods (idempotent)
 *   await GenieSphere.benefits.logUse({ period, usedOn, cents, realizedCents?, pending?, note?, key })
 *   await GenieSphere.benefits.reverse(use, { cents, usedOn, key })
 *   await GenieSphere.benefits.confirm(useId) / cancel(useId)
 *   GenieSphere.benefits.newKey()                         idempotency key for one submission
 *
 * Every user table is owner-private (RLS: owner_user_id = auth.uid()); the
 * catalog is read-only. Nothing here writes household tasks, notifications
 * or Genie context. No card numbers are ever collected.
 * Requires gs-client.js and benefits-rules.js.
 */
(function () {
  window.GenieSphere = window.GenieSphere || {};
  var R = window.GenieSphere.benefitsRules;
  function db() { return window.GenieSphere.getSupabase(); }
  function check(res) { if (res.error) throw friendly(res.error); return res.data; }

  // Database guards answer in plain sentences; keep those, soften the rest.
  function friendly(err) {
    var msg = (err && err.message) || 'Something went wrong.';
    if (/no_card_number/i.test(msg)) msg = 'That looks like a card or account number. GenieSphere never stores those.';
    else if (/duplicate key.*idempotency/i.test(msg)) msg = 'Already saved.';
    else if (/row-level security|permission denied/i.test(msg)) msg = 'You can only change your own cards.';
    var e = new Error(msg);
    e.code = err && err.code;
    e.duplicate = /duplicate key.*idempotency/i.test((err && err.message) || '') || (err && err.code === '23505' && /idempotency/.test((err && err.details) || ''));
    return e;
  }

  var CARD_COLS = 'id, product_id, household_id, nickname, variant, usage, business_label, annual_fee_cents, currency, renewal_date, opened_on, archived_at, created_at';
  var VERSION_COLS = 'id, product_id, benefit_key, version, effective_from, effective_to, title, kind, cap_cents, currency, cadence, enrollment_required, eligibility, terms_summary, source_url, verified_on, verification';
  var ROW_COLS = 'id, card_id, benefit_key, catalog_version_id, title, kind, cap_cents, cadence, active';
  var ENROLL_COLS = 'id, card_id, benefit_key, state, enrolled_on, reminders_off';
  var PERIOD_COLS = 'id, card_id, benefit_key, period_start, period_end, allowance_cents, source, catalog_version_id, eligibility';
  var USAGE_COLS = 'id, period_id, card_id, entry, reversal_of, used_on, credited_cents, realized_value_cents, status, note, created_at';

  function clean(text, max) {
    var t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    return t ? t.slice(0, max) : null;
  }

  async function load() {
    var r = await Promise.all([
      db().from('benefits_card_catalog').select('id, product_key, issuer, country, variant, display_name, active').eq('active', true).order('display_name'),
      db().from('benefits_catalog_versions').select(VERSION_COLS).order('benefit_key'),
      db().from('benefits_user_cards').select(CARD_COLS).order('created_at'),
      db().from('benefits_card_benefits').select(ROW_COLS),
      db().from('benefits_enrollments').select(ENROLL_COLS),
      db().from('benefits_periods').select(PERIOD_COLS).order('period_start'),
      db().from('benefits_usage').select(USAGE_COLS).order('used_on')
    ]);
    return { products: check(r[0]) || [], versions: check(r[1]) || [], cards: check(r[2]) || [], rows: check(r[3]) || [],
             enrollments: check(r[4]) || [], periods: check(r[5]) || [], usage: check(r[6]) || [] };
  }

  async function addCard(c) {
    var nickname = clean(c.nickname, 60);
    if (!nickname) throw new Error('Give the card a nickname.');
    var row = {
      product_id: c.productId || null, nickname: nickname, variant: clean(c.variant, 60),
      usage: c.usage === 'business' ? 'business' : 'personal',
      business_label: c.usage === 'business' ? clean(c.businessLabel, 80) : null,
      annual_fee_cents: c.annualFeeCents == null ? null : c.annualFeeCents,
      renewal_date: c.renewalDate || null, opened_on: c.openedOn || null,
      household_id: c.householdId || null
    };
    return check(await db().from('benefits_user_cards').insert(row).select(CARD_COLS).single());
  }

  async function updateCard(id, p) {
    var patch = {};
    if ('nickname' in p) { patch.nickname = clean(p.nickname, 60); if (!patch.nickname) throw new Error('Give the card a nickname.'); }
    if ('variant' in p) patch.variant = clean(p.variant, 60);
    if ('usage' in p) patch.usage = p.usage === 'business' ? 'business' : 'personal';
    if ('businessLabel' in p) patch.business_label = patch.usage === 'personal' ? null : clean(p.businessLabel, 80);
    if ('annualFeeCents' in p) patch.annual_fee_cents = p.annualFeeCents == null ? null : p.annualFeeCents;
    if ('renewalDate' in p) patch.renewal_date = p.renewalDate || null;
    if ('openedOn' in p) patch.opened_on = p.openedOn || null;
    check(await db().from('benefits_user_cards').update(patch).eq('id', id));
  }
  async function archiveCard(id) { check(await db().from('benefits_user_cards').update({ archived_at: new Date().toISOString() }).eq('id', id)); }
  async function restoreCard(id) { check(await db().from('benefits_user_cards').update({ archived_at: null }).eq('id', id)); }

  /** Custom benefit or owner override of a catalog benefit (one row per card + key). */
  async function saveBenefit(cardId, key, p) {
    var row = { card_id: cardId, benefit_key: key };
    if ('title' in p) row.title = clean(p.title, 80);
    if ('kind' in p) row.kind = p.kind || null;
    if ('capCents' in p) row.cap_cents = p.capCents == null ? null : p.capCents;
    if ('cadence' in p) row.cadence = p.cadence || null;
    if ('active' in p) row.active = !!p.active;
    if ('catalogVersionId' in p) row.catalog_version_id = p.catalogVersionId || null;
    check(await db().from('benefits_card_benefits').upsert(row, { onConflict: 'card_id,benefit_key' }));
  }
  async function setBenefitActive(rowId, active) {
    check(await db().from('benefits_card_benefits').update({ active: !!active }).eq('id', rowId));
  }
  async function setEligibility(periodId, value) {
    check(await db().from('benefits_periods').update({ eligibility: value }).eq('id', periodId));
  }

  async function setEnrollment(cardId, key, p) {
    var row = { card_id: cardId, benefit_key: key };
    if ('state' in p) { row.state = p.state; row.enrolled_on = p.state === 'enrolled' ? R.today() : null; }
    if ('remindersOff' in p) row.reminders_off = !!p.remindersOff;
    check(await db().from('benefits_enrollments').upsert(row, { onConflict: 'card_id,benefit_key' }));
  }

  /**
   * Creates the current period of every active benefit that has a known
   * cadence (and, for credits, a known amount). Existing periods are left as
   * they are (insert ... on conflict do nothing), so this is safe to repeat.
   */
  async function ensurePeriods(data, today) {
    var want = [];
    data.cards.forEach(function (card) {
      if (card.archived_at) return;
      var anchor = card.opened_on || card.renewal_date;   // same anchor as the page's card year
      R.effectiveBenefits(card, data.versions, data.rows, today).forEach(function (b) {
        if (!b.cadence) return;
        if (b.kind === 'credit' && b.cap == null) return;
        var p = R.periodFor(b.cadence, today, anchor);
        if (!p || p.setup) return;
        var exists = data.periods.some(function (x) { return x.card_id === card.id && x.benefit_key === b.key && x.period_start === p.start; });
        if (exists) return;
        want.push({ card_id: card.id, benefit_key: b.key, period_start: p.start, period_end: p.end,
                    allowance_cents: b.kind === 'credit' ? b.cap : null, source: b.periodSource,
                    catalog_version_id: b.versionId || null });
      });
    });
    if (!want.length) return 0;
    check(await db().from('benefits_periods').upsert(want, { onConflict: 'card_id,benefit_key,period_start', ignoreDuplicates: true }));
    return want.length;
  }

  function newKey() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }

  async function insertUsage(row) {
    var res = await db().from('benefits_usage').insert(row);
    if (res.error) {
      var e = friendly(res.error);
      if (e.duplicate) return 'duplicate';   // a retry of a submission that already landed
      throw e;
    }
    return 'saved';
  }

  async function logUse(u) {
    if (!(u.cents > 0)) throw new Error('Enter an amount.');
    return insertUsage({ period_id: u.period.id, card_id: u.period.card_id, entry: 'use', used_on: u.usedOn,
                         credited_cents: u.cents, realized_value_cents: u.realizedCents == null ? null : u.realizedCents,
                         status: u.pending ? 'pending' : 'confirmed', note: clean(u.note, 140), idempotency_key: u.key });
  }
  async function reverse(use, r) {
    if (!(r.cents > 0)) throw new Error('Enter the amount to reverse.');
    return insertUsage({ period_id: use.period_id, card_id: use.card_id, entry: 'reversal', reversal_of: use.id,
                         used_on: r.usedOn, credited_cents: r.cents, status: 'confirmed', idempotency_key: r.key });
  }
  async function confirm(id) { check(await db().from('benefits_usage').update({ status: 'confirmed' }).eq('id', id)); }
  async function cancel(id) { check(await db().from('benefits_usage').update({ status: 'cancelled' }).eq('id', id)); }

  window.GenieSphere.benefits = {
    load: load, addCard: addCard, updateCard: updateCard, archiveCard: archiveCard, restoreCard: restoreCard,
    saveBenefit: saveBenefit, setBenefitActive: setBenefitActive, setEligibility: setEligibility, setEnrollment: setEnrollment, ensurePeriods: ensurePeriods,
    logUse: logUse, reverse: reverse, confirm: confirm, cancel: cancel, newKey: newKey
  };
})();
