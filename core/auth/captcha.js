/**
 * Bot check (Core): Cloudflare Turnstile on the signed-out forms (ADR-037).
 *
 *   var check = GenieSphere.captcha.mount(holderEl, 'reset')
 *   check.enabled      // false until GenieSphereConfig.turnstileSiteKey is set: then a no-op
 *   check.token()      // the current one-time token, or null (not solved yet / expired)
 *   check.problem()    // a message to show when token() is null, or ''
 *   check.reset()      // after each request: a token works once
 *
 * The site key is public. The secret key lives only in Supabase (Edge Function
 * secret TURNSTILE_SECRET_KEY), where gs-password-reset verifies the token.
 * Requires app-config.js.
 */
(function () {
  window.GenieSphere = window.GenieSphere || {};
  var SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__gsTurnstileReady';
  var loading = null;

  function load() {
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      if (window.turnstile) { resolve(window.turnstile); return; }
      window.__gsTurnstileReady = function () { resolve(window.turnstile); };
      var s = document.createElement('script');
      s.src = SRC;
      s.async = true;
      s.onerror = function () { reject(new Error('blocked')); };
      document.head.appendChild(s);
    });
    return loading;
  }

  function siteKey() {
    var cfg = window.GenieSphereConfig || {};
    return String(cfg.turnstileSiteKey || '').trim();
  }

  window.GenieSphere.captcha = {
    mount: function (holder, action) {
      var key = siteKey();
      var token = null, widget = null, state = 'loading';
      var api = {
        enabled: !!key,
        token: function () { return token; },
        problem: function () {
          if (!key || token) return '';
          if (state === 'failed') return 'The security check couldn’t load. Check your connection or turn off content blockers, then reload the page.';
          if (state === 'expired') return 'The security check expired. Complete it again.';
          return 'Complete the security check first.';
        },
        reset: function () {
          token = null;
          if (widget !== null && window.turnstile) window.turnstile.reset(widget);
        }
      };
      if (!key || !holder) return api;
      holder.hidden = false;
      load().then(function (ts) {
        widget = ts.render(holder, {
          sitekey: key,
          action: action || 'form',
          theme: 'auto',
          size: 'flexible',
          callback: function (t) { token = t; state = 'ready'; },
          'expired-callback': function () { token = null; state = 'expired'; },
          'error-callback': function () { token = null; state = 'failed'; }
        });
        state = 'ready';
      }).catch(function () { state = 'failed'; });
      return api;
    }
  };
})();
