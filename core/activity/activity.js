/**
 * Core activity log (ADR-031, migration 0021): who changed what in the
 * household. Read-only: the database writes every entry from triggers, and
 * nobody can edit or delete one. Owners and adults can read it (RLS);
 * assistants and advisers get nothing back.
 *
 *   await GenieSphere.activity.list(householdId, { before?, actor?, limit? })
 *       -> [{ id, actor_id, actor_name, area, action, summary, ref, created_at }]
 *       newest first; `before` = an id for the next page; `actor` = a user id,
 *       or 'system' for scheduled jobs (actor_id null)
 *   GenieSphere.activity.AREAS[area] -> { label, icon }
 *   GenieSphere.activity.who(row)    -> 'Maria' | 'GenieSphere'
 *   GenieSphere.activity.dayLabel(iso) / timeLabel(iso)
 *
 * Requires gs-client.js.
 */
(function () {
  window.GenieSphere = window.GenieSphere || {};
  function db() { return window.GenieSphere.getSupabase(); }
  var COLS = 'id, actor_id, actor_name, area, action, summary, ref, created_at';
  var AREAS = {
    tasks: { label: 'Tasks', icon: 'list' },
    people: { label: 'People', icon: 'users' },
    invites: { label: 'Invitations', icon: 'mail' },
    home: { label: 'Homes & upkeep', icon: 'house' },
    vendors: { label: 'Vendors & staff', icon: 'wrench' }
  };
  function localDay(d) { return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); }

  window.GenieSphere.activity = {
    AREAS: AREAS,
    async list(householdId, opts) {
      var o = opts || {};
      var q = db().from('household_activity').select(COLS).eq('household_id', householdId);
      if (o.before) q = q.lt('id', o.before);
      if (o.actor === 'system') q = q.is('actor_id', null);
      else if (o.actor) q = q.eq('actor_id', o.actor);
      var res = await q.order('id', { ascending: false }).limit(o.limit || 40);
      if (res.error) throw res.error;
      return res.data || [];
    },
    who: function (row) { return row.actor_id ? (row.actor_name || 'Someone') : 'GenieSphere'; },
    dayLabel: function (iso, now) {
      var d = new Date(iso), today = now || new Date();
      var y = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
      if (localDay(d) === localDay(today)) return 'Today';
      if (localDay(d) === localDay(y)) return 'Yesterday';
      return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric',
        year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
    },
    timeLabel: function (iso) {
      return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    }
  };
})();
