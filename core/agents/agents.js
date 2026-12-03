/**
 * Agents (Core), Phase 1: the Approvals inbox (ADR-038, ADR-039).
 *
 * The Upkeep and Chores agents run in the database (migration 0025: daily
 * at 10:40 UTC, and on demand from the dashboard) and leave suggestions.
 * Owners and adults approve or dismiss them; nothing changes until then.
 *
 *   await GenieSphere.agents.run(householdId)        // checks again now; owners and adults
 *   await GenieSphere.agents.pending(householdId)    -> [suggestion]
 *   await GenieSphere.agents.approve(householdId, s) -> { text }   assign / rebalance / routine
 *   await GenieSphere.agents.dismiss(s)
 *   await GenieSphere.agents.draft(householdId, s)   -> { channel, subject, body, vendor, hrefFor(text) }  upkeep.book_vendor
 *   await GenieSphere.agents.sent(s)                 // the vendor message was copied or opened
 *   await GenieSphere.agents.snooze(s)               // back in 2 days (0027)
 *   GenieSphere.agents.benefitsLink(s)               finance.credit_expiring: the card in Benefits
 *
 * Insurance Genie (0029, ADR-043) suggests a car insurance renewal mission;
 * approving insurance.start_mission returns { text, href } to the mission page.
 *
 * Finance Genie suggestions (0027, ADR-041) are private: only their person
 * (for_user_id) sees them, whatever their role. The others are for owners and
 * adults. RLS decides; this file only asks for what is visible and not snoozed.
 *   GenieSphere.agents.AGENTS                        { upkeep: { name, icon }, chores: { … } }
 *
 * suggestion: { id, agent, kind, title, detail, payload, created_at }
 * Approving runs the action with the signed-in person's own permissions
 * (GS.tasks), then records the decision (gs_suggestion_decide).
 * Requires gs-client.js, core/tasks/tasks.js and core/ai/ai-gateway.js.
 */
(function () {
  window.GenieSphere = window.GenieSphere || {};
  function GS() { return window.GenieSphere; }
  function db() { return GS().getSupabase(); }
  function check(res) { if (res.error) throw res.error; return res.data; }

  var AGENTS = {
    upkeep: { name: 'Upkeep Genie', icon: 'wrench' },
    chores: { name: 'Chores Genie', icon: 'list' },
    finance: { name: 'Finance Genie', icon: 'card' },
    insurance: { name: 'Insurance Genie', icon: 'shield' }
  };

  async function decide(s, decision) {
    var ok = check(await db().rpc('gs_suggestion_decide', { p_id: s.id, p_decision: decision }));
    if (!ok) throw new Error('Someone else already took care of this one.');
  }

  function lowerFirst(t) { return t ? t.charAt(0).toLowerCase() + t.slice(1) : t; }
  function dayLabel(iso) {
    var p = String(iso || '').split('-');
    if (p.length !== 3) return '';
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  }
  // Same rules as the vendor buttons on Home: the digits for tel:/sms:, no extension.
  function smsHref(phone, body) {
    var digits = String(phone || '').split(/x/i)[0].replace(/[^0-9+]/g, '');
    return 'sms:' + digits + '?&body=' + encodeURIComponent(body);
  }

  window.GenieSphere.agents = {
    AGENTS: AGENTS,

    async run(householdId) {
      return check(await db().rpc('gs_agents_run_mine', { p_household: householdId }));
    },

    async pending(householdId) {
      return check(await db().from('household_suggestions').select('id, agent, kind, title, detail, payload, created_at, for_user_id')
        .eq('household_id', householdId).eq('status', 'pending')
        .or('snoozed_until.is.null,snoozed_until.lte.' + new Date().toISOString())
        .order('created_at', { ascending: true }).limit(12)) || [];
    },

    async approve(householdId, s) {
      var p = s.payload || {};
      var text;
      if (s.kind === 'chores.assign' || s.kind === 'chores.rebalance') {
        await GS().tasks.assign(p.taskId, p.userId);
        text = 'Done. It’s on their list now.';
      } else if (s.kind === 'chores.routine') {
        await GS().tasks.saveRoutine(householdId, { title: p.title, kind: p.kind, weekdays: p.weekdays || [], monthDay: p.monthDay, assignedTo: p.userId || null });
        text = 'Routine added: ' + lowerFirst(p.label || 'on a schedule') + '.';
      } else if (s.kind === 'insurance.start_mission') {
        // gs_mission_start approves the suggestion itself (0029).
        var id = check(await db().rpc('gs_mission_start', { p_suggestion: s.id }));
        if (!id) throw new Error('Couldn’t start the mission. Try again.');
        return { text: 'Mission started.', href: '/core/agents/mission.html?id=' + id };
      } else {
        throw new Error('Open the message for this one instead.');
      }
      await decide(s, 'approved');
      return { text: text };
    },

    async dismiss(s) { await decide(s, 'dismissed'); },

    // The message to book a vendor: written by AI on request (gateway task
    // 'agent.draft'), or from a plain template if that isn't available.
    async draft(householdId, s) {
      var p = s.payload || {};
      var got = await Promise.all([
        db().from('household_vendors').select('name, phone, email').eq('id', p.vendorId).maybeSingle(),
        db().from('home_maintenance_items').select('title, asset_id').eq('id', p.itemId).maybeSingle()
      ]);
      var vendor = check(got[0]);
      var item = check(got[1]);
      if (!vendor || !item) throw new Error('That vendor or upkeep item is no longer there.');
      var channel = vendor.phone ? 'text' : 'email';
      var out = null;
      try {
        var res = await GS().ai.request({ task: 'agent.draft', householdId: householdId, input: { suggestionId: s.id } });
        if (res && res.result && res.result.body) out = res.result;
      } catch (e) { out = null; }
      if (!out) {
        var first = String(vendor.name || '').split(' ')[0];
        out = {
          subject: item.title + ' — scheduling',
          body: 'Hi ' + first + ', our ' + lowerFirst(item.title) + ' is due around ' + dayLabel(p.due) +
            '. Could you come by that week? Let me know what day works. Thank you!'
        };
      }
      var body = String(out.body);
      var subject = String(out.subject || item.title);
      return {
        channel: channel, subject: subject, body: body, vendor: vendor.name,
        // The link for the (possibly edited) message text.
        hrefFor: function (text) {
          return channel === 'text' ? smsHref(vendor.phone, text)
            : 'mailto:' + encodeURIComponent(vendor.email) + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(text);
        }
      };
    },

    async sent(s) { await decide(s, 'approved'); },

    async snooze(s) { await decide(s, 'snoozed'); },

    benefitsLink: function (s) {
      var id = s.payload && s.payload.cardId;
      return '/modules/benefits/index.html' + (id ? '#card-' + id : '');
    }
  };
})();
