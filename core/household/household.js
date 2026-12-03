/**
 * Core household context: which household the signed-in user is working in.
 * Depends on gs-client.js (GenieSphere.getSupabase) and gs-auth.js.
 *
 * GenieSphere.household.current() resolves to
 *   { householdId, name, role, households: [{ id, name, role }] }
 * or null when the user belongs to no household.
 * The choice is stored per user in public.user_household_context.
 *
 * Roles (ADR-026; the database enforces them, these only shape the UI):
 *   owner      everything, and the only one who manages people
 *   adult      everything except people, roles and invites
 *   assistant  tasks, groceries, mark upkeep done; reads homes and meal plans
 *   adviser    (ADR-029) only the tasks assigned to them; homes and vehicles
 *              read-only if the owner allowed it; access may end on a date
 *   GenieSphere.household.canEdit(ctx)   owner or adult
 *   GenieSphere.household.isAdviser(ctx)
 *   GenieSphere.household.allows(ctx, pageKey)   pages an adviser may open
 *   GenieSphere.household.ended   {until} when the user's only access was as
 *                                 an adviser and it has ended, else null
 *   GenieSphere.household.ROLE_LABELS
 *   GenieSphere.household.startView(householdId)   'chat' | 'browse' | null (ADR-045)
 *   GenieSphere.household.setStartView(householdId, view)
 */
(function () {
  window.GenieSphere = window.GenieSphere || {};

  let cached = null;
  let ended = null;
  // Pages an adviser may open (ADR-029); Home only with the owner's say-so.
  const ADVISER_PAGES = ['tasks', 'notifications', 'settings'];

  async function listMemberships(supabase, userId) {
    const { data, error } = await supabase
      .from('household_members')
      .select('household_id, role, adviser_label, can_view_homes, access_until, households ( id, name )')
      .eq('user_id', userId);
    if (error) throw error;
    // An adviser whose access has ended still sees their own row, but not the
    // household (RLS), so it drops out here; remember why for the pages.
    ended = null;
    (data || []).forEach(function (row) {
      if (!row.households && row.role === 'adviser' && row.access_until) ended = { until: row.access_until };
    });
    return (data || [])
      .filter(function (row) { return row.households; })
      .map(function (row) {
        return { id: row.household_id, name: row.households.name, role: row.role,
                 adviserLabel: row.adviser_label || null, canViewHomes: !!row.can_view_homes, accessUntil: row.access_until || null };
      })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
  }

  async function savedHouseholdId(supabase, userId) {
    const { data, error } = await supabase
      .from('user_household_context')
      .select('household_id')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    return data ? data.household_id : null;
  }

  window.GenieSphere.household = {
    ROLE_LABELS: { owner: 'Owner', adult: 'Adult', member: 'Adult', assistant: 'Assistant', adviser: 'Adviser' },
    canEdit: function (ctx) { return !!ctx && (ctx.role === 'owner' || ctx.role === 'adult' || ctx.role === 'member'); },
    isOwner: function (ctx) { return !!ctx && ctx.role === 'owner'; },
    isAdviser: function (ctx) { return !!ctx && ctx.role === 'adviser'; },
    allows: function (ctx, page) {
      if (!ctx || ctx.role !== 'adviser') return true;
      return ADVISER_PAGES.indexOf(page) !== -1 || (page === 'home' && ctx.canViewHomes);
    },
    get ended() { return ended; },

    async current() {
      if (cached) return cached;
      const session = await window.GenieSphere.auth.requireSession();
      if (!session) return null;
      const supabase = window.GenieSphere.getSupabase();
      const userId = session.user.id;

      const households = await listMemberships(supabase, userId);
      if (!households.length) return null;

      const saved = await savedHouseholdId(supabase, userId);
      const chosen = households.find(function (h) { return h.id === saved; }) || households[0];
      cached = { householdId: chosen.id, name: chosen.name, role: chosen.role, households: households,
                 adviserLabel: chosen.adviserLabel, canViewHomes: chosen.canViewHomes, accessUntil: chosen.accessUntil };
      return cached;
    },

    async setCurrent(householdId) {
      const session = await window.GenieSphere.auth.requireSession();
      if (!session) return;
      const supabase = window.GenieSphere.getSupabase();
      const { error } = await supabase
        .from('user_household_context')
        .upsert({ user_id: session.user.id, household_id: householdId, updated_at: new Date().toISOString() },
                { onConflict: 'user_id' });
      if (error) throw error;
      cached = null;
    },

    // How this person likes GenieSphere to open (0030, ADR-045): 'chat' opens
    // Genie, 'browse' the dashboard, null = not chosen yet. Own row only (RLS).
    async startView(householdId) {
      const session = await window.GenieSphere.auth.session();
      if (!session) return null;
      const { data, error } = await window.GenieSphere.getSupabase()
        .from('household_member_prefs').select('start_view')
        .eq('household_id', householdId).eq('user_id', session.user.id).maybeSingle();
      if (error) throw error;
      return (data && data.start_view) || null;
    },
    async setStartView(householdId, view) {
      if (view !== 'chat' && view !== 'browse') throw new Error('Choose chat or browse.');
      const session = await window.GenieSphere.auth.session();
      if (!session) throw new Error('Please sign in again.');
      const { error } = await window.GenieSphere.getSupabase().from('household_member_prefs')
        .upsert({ household_id: householdId, user_id: session.user.id, start_view: view, updated_at: new Date().toISOString() },
                { onConflict: 'household_id,user_id' });
      if (error) throw error;
    },

    // People in a household, for member lists and "assign to" pickers.
    // -> [{ userId, name, email, role, adviserLabel, accessUntil, assignable }]; name falls back to the email.
    async members(householdId) {
      const { data, error } = await window.GenieSphere.getSupabase()
        .from('household_members')
        .select('user_id, role, display_name, email, created_at, adviser_label, access_until')
        .eq('household_id', householdId)
        .order('created_at', { ascending: true });
      if (error) throw error;
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
      return (data || []).map(function (m) {
        return { userId: m.user_id, name: m.display_name || m.email || 'Member', email: m.email, role: m.role, createdAt: m.created_at,
                 adviserLabel: m.adviser_label || null, accessUntil: m.access_until || null,
                 // An adviser whose access has ended can't be given new work.
                 assignable: !(m.role === 'adviser' && m.access_until && m.access_until < today) };
      });
    }
  };
})();
