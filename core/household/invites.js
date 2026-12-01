/**
 * Household invitations (Core). Owners invite people by a one-time link that
 * the gs-household-invite Edge Function emails to them (from invites@); if
 * email is not available the owner sends the link themselves. All writes go
 * through the function, which holds the service key.
 *
 *   await GenieSphere.invites.create(householdId, { email, displayName, role,   // role 'adult' | 'assistant' | 'adviser'
 *                                     adviserLabel?, canViewHomes?, accessUntil? })   // adviser only (ADR-029)
 *     -> { link, expiresAt, emailed }   // link is shown once; only its hash is stored
 *   await GenieSphere.invites.revoke(inviteId)
 *   await GenieSphere.invites.preview(token)
 *     -> { householdName, inviterName, email, displayName, status, hasAccount }
 *   await GenieSphere.invites.accept(token, { password, displayName })
 *     -> { householdId }                 // creates the account if needed, adds membership
 *
 * Requires gs-client.js. Tables: household_invites, household_members (0008).
 */
(function () {
  window.GenieSphere = window.GenieSphere || {};
  var FN = 'gs-household-invite';

  async function call(body) {
    var result = await window.GenieSphere.getSupabase().functions.invoke(FN, { body: body });
    if (result.error) {
      var message = result.error.message;
      try {
        if (result.error.context && typeof result.error.context.json === 'function') {
          var payload = await result.error.context.json();
          if (payload && payload.error) message = payload.error;
        }
      } catch (ignored) { /* keep the generic message */ }
      if (result.error.name === 'FunctionsFetchError') message = 'Could not reach GenieSphere. Check your connection and try again.';
      throw new Error(message || 'Something went wrong. Try again.');
    }
    if (!result.data || !result.data.ok) throw new Error((result.data && result.data.error) || 'Something went wrong. Try again.');
    return result.data;
  }

  // The token travels in the URL fragment (#), so it is never sent to the web
  // server or leaked in a Referer header.
  function linkFor(token) {
    return window.location.origin + '/core/auth/invite.html#t=' + encodeURIComponent(token);
  }

  window.GenieSphere.invites = {
    async create(householdId, invitee) {
      var role = invitee.role === 'assistant' || invitee.role === 'adviser' ? invitee.role : 'adult';
      var body = { action: 'create', household_id: householdId, email: invitee.email, display_name: invitee.displayName, role: role };
      if (role === 'adviser') {
        body.adviser_label = invitee.adviserLabel || null;
        body.can_view_homes = !!invitee.canViewHomes;
        body.access_until = invitee.accessUntil || null;
      }
      var out = await call(body);
      return { link: linkFor(out.token), expiresAt: out.expires_at, inviteId: out.invite_id, emailed: !!out.emailed };
    },
    async revoke(inviteId) { await call({ action: 'revoke', invite_id: inviteId }); },
    async preview(token) {
      var out = await call({ action: 'preview', token: token });
      return { householdName: out.household_name, inviterName: out.inviter_name, email: out.email,
        displayName: out.display_name, status: out.status, hasAccount: out.has_account };
    },
    async accept(token, details) {
      var out = await call({ action: 'accept', token: token, password: details && details.password, display_name: details && details.displayName });
      return { householdId: out.household_id };
    },
    tokenFromLocation: function () {
      var m = /[#&]t=([^&]+)/.exec(window.location.hash || '');
      return m ? decodeURIComponent(m[1]) : '';
    }
  };
})();
