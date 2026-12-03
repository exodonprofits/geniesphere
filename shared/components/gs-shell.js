/**
 * GenieSphere app shell: top bar, account menu and phone bottom bar.
 *
 * Use on Core and module pages, after the canonical scripts:
 *   supabase.min.js -> app-config.js -> gs-client.js -> gs-auth.js -> gs-shell.js
 * and mark the page:
 *   <body data-gs-shell="grocery">   (the key of the active nav item)
 *
 * The shell only displays navigation, who is signed in and how many unread
 * notifications they have. Pages still guard themselves with
 * GenieSphere.auth.requireSession(). Styles: /shared/css/app.css.
 *
 * Every page except Genie's own also gets the floating Genie button
 * (ADR-023). Genie's scripts load only on the first tap.
 */
(function () {
  window.GenieSphere = window.GenieSphere || {};

  // Same cache tag as this file, so lazy-loaded scripts stay in step with it.
  var SELF = document.currentScript;
  var VERSION = SELF && SELF.src.indexOf('?v=') > -1 ? SELF.src.split('?v=')[1] : '';
  // What the Genie sheet needs, in load order: [global it defines, file].
  var GENIE_SCRIPTS = [
    ['ai', '/core/ai/ai-gateway.js'],
    ['tasks', '/core/tasks/tasks.js'],
    ['grocery', '/modules/grocery/grocery-api.js'],
    ['home', '/modules/home/home-api.js'],
    ['genie', '/core/genie/genie.js'],
    ['genieChat', '/core/genie/genie-chat.js']
  ];

  var NAV = [
    { key: 'dashboard', label: 'Dashboard', href: '/core/dashboard/index.html', icon: 'grid' },
    { key: 'genie', label: 'Genie', href: '/core/genie/index.html', icon: 'sparkle' },
    { key: 'grocery', label: 'Grocery', href: '/modules/grocery/index.html', icon: 'cart' },
    { key: 'nutrition', label: 'Nutrition', href: '/modules/nutrition/index.html', icon: 'leaf' },
    { key: 'home', label: 'Home', href: '/modules/home/index.html', icon: 'house' },
    // Desktop only: the phone bar keeps 5 tabs; on phones Benefits opens from the dashboard tile.
    { key: 'benefits', label: 'Benefits', href: '/modules/benefits/index.html', icon: 'card', phone: false },
    { key: 'tasks', label: 'Tasks', href: '/core/tasks/index.html', icon: 'list' }
  ];

  var ACCOUNT_LINKS = [
    { key: 'notifications', label: 'Notifications', href: '/core/notifications/index.html' },
    { key: 'settings', label: 'Settings', href: '/core/settings/index.html' }
  ];

  var ICONS = {
    grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
    cart: 'M3 4h2l2.4 10.2a1 1 0 0 0 1 .8h8.9a1 1 0 0 0 1-.8L20 8H6.2M9.5 20h.01M16.5 20h.01',
    leaf: 'M5 19C5 11 11 5 20 5c0 9-6 15-14 15M5 19l7-7',
    house: 'M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6',
    list: 'M10 6h10M10 12h10M10 18h10M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2',
    wrench: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-.5-.5-2.5z',
    calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
    sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
    check: 'M4 12l5 5L20 6',
    bell: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
    car: 'M5 17h14M5 17v-4l2-5h10l2 5v4M5 17v2h2.5v-2M19 17v2h-2.5v-2M5 13h14M8 15h.01M16 15h.01',
    shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zM9 12l2 2 4-4',
    mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
    camera: 'M4 8h3.5l2-3h5l2 3H20v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
    card: 'M3 6h18v12H3zM3 10h18M7 15h4',
    phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2',
    chat: 'M4 5h16v11H9l-5 4z',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
    users: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5.5M21 20a6 6 0 0 0-4-5.6',
    clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2'
  };

  var SVG_NS = 'http://www.w3.org/2000/svg';

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (name) {
      if (name === 'text') node.textContent = attrs[name];
      else node.setAttribute(name, attrs[name]);
    });
    (children || []).forEach(function (child) { node.appendChild(child); });
    return node;
  }

  function icon(name) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'gs-icon');
    var path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', ICONS[name]);
    svg.appendChild(path);
    return svg;
  }

  function navLink(item, active) {
    var link = el('a', { href: item.href, class: 'gs-nav-link', 'data-key': item.key });
    if (item.key === active) {
      link.classList.add('is-active');
      link.setAttribute('aria-current', 'page');
    }
    link.appendChild(icon(item.icon));
    link.appendChild(el('span', { text: item.label }));
    return link;
  }

  function accountMenu(active) {
    var wrap = el('div', { class: 'gs-account' });
    var button = el('button', {
      type: 'button', class: 'gs-account-btn',
      'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'gs-account-menu',
      'aria-label': 'Account menu'
    });
    var initial = el('span', { class: 'gs-avatar', 'aria-hidden': 'true', text: '·' });
    var label = el('span', { class: 'gs-account-label', text: 'Account' });
    var badge = el('span', { class: 'gs-badge', hidden: '' });
    button.appendChild(initial);
    button.appendChild(badge);
    button.appendChild(label);

    var menu = el('div', { id: 'gs-account-menu', class: 'gs-account-menu', hidden: '' });
    var who = el('p', { class: 'gs-account-who', text: 'Checking your session…' });
    menu.appendChild(who);
    var menuCount = el('span', { class: 'gs-menu-count', hidden: '' });
    ACCOUNT_LINKS.forEach(function (item) {
      var link = el('a', { href: item.href, class: 'gs-menu-item', text: item.label });
      if (item.key === active) link.setAttribute('aria-current', 'page');
      if (item.key === 'notifications') link.appendChild(menuCount);
      menu.appendChild(link);
    });

    // Unread notifications: a count on the avatar and in the menu. Optional;
    // any failure just leaves them hidden.
    function refreshBadge(userId) {
      var client = window.GenieSphere.getSupabase && window.GenieSphere.getSupabase();
      if (!client || !userId) return Promise.resolve();
      return client.from('household_notifications').select('id', { count: 'exact', head: true })
        .eq('user_id', userId).is('read_at', null)
        .then(function (res) {
          var n = res && !res.error ? res.count || 0 : 0;
          badge.hidden = !n; menuCount.hidden = !n;
          badge.textContent = n > 9 ? '9+' : String(n);
          menuCount.textContent = String(n);
          button.setAttribute('aria-label', button.getAttribute('aria-label').replace(/ \(\d+ unread\)$/, '') + (n ? ' (' + n + ' unread)' : ''));
        })
        .catch(function () { /* badge stays hidden */ });
    }
    var signOut = el('button', { type: 'button', class: 'gs-menu-item', text: 'Sign out', hidden: '' });
    menu.appendChild(signOut);

    function setOpen(open) {
      menu.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    }
    button.addEventListener('click', function (event) {
      event.stopPropagation();
      setOpen(menu.hidden);
    });
    document.addEventListener('click', function (event) {
      if (!wrap.contains(event.target)) setOpen(false);
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !menu.hidden) { setOpen(false); button.focus(); }
    });
    signOut.addEventListener('click', function () {
      signOut.disabled = true;
      window.GenieSphere.auth.signOut().catch(function (err) {
        signOut.disabled = false;
        who.textContent = err.message || 'Could not sign out. Try again.';
      });
    });

    // Fill in who is signed in. A failure here must not break the page.
    Promise.resolve()
      .then(function () { return window.GenieSphere.auth.session(); })
      .then(function (session) {
        var email = session && session.user && session.user.email;
        if (!email) {
          who.textContent = 'You are not signed in.';
          var next = window.location.pathname + window.location.search;
          var login = el('a', {
            href: '/core/auth/login.html?next=' + encodeURIComponent(next),
            class: 'gs-menu-item', text: 'Log in'
          });
          menu.insertBefore(login, who.nextSibling);
          label.textContent = 'Log in';
          return;
        }
        who.textContent = email;
        initial.textContent = email.charAt(0).toUpperCase();
        label.textContent = email.split('@')[0];
        button.setAttribute('aria-label', 'Account menu for ' + email);
        signOut.hidden = false;
        window.GenieSphere.shell.refreshBadge = function () { return refreshBadge(session.user.id); };
        return refreshBadge(session.user.id);
      })
      .catch(function () {
        who.textContent = 'Could not check your session.';
      });

    wrap.appendChild(button);
    wrap.appendChild(menu);
    return wrap;
  }

  function mount(active) {
    if (document.querySelector('.gs-topbar')) return;

    var brand = el('a', { href: '/core/dashboard/index.html?start=1', class: 'gs-topbar-brand', 'aria-label': 'GenieSphere home' }, [
      el('img', { src: '/shared/assets/logo/geniesphere_logo_name.png', alt: 'GenieSphere', width: '146', height: '36' })
    ]);
    var topNav = el('nav', { class: 'gs-topnav', 'aria-label': 'Main' });
    NAV.forEach(function (item) { topNav.appendChild(navLink(item, active)); });

    var header = el('header', { class: 'gs-topbar' }, [
      el('div', { class: 'gs-topbar-inner' }, [brand, topNav, accountMenu(active)])
    ]);

    // On phones the floating Genie button replaces the Genie tab.
    var bottomNav = el('nav', { class: 'gs-bottomnav', 'aria-label': 'Main' });
    NAV.forEach(function (item) { if (item.key !== 'genie' && item.phone !== false) bottomNav.appendChild(navLink(item, active)); });

    document.body.insertBefore(header, document.body.firstChild);
    document.body.appendChild(bottomNav);
    document.body.classList.add('gs-has-shell');
    if (active !== 'genie') genieButton();
    applyRole(active, [topNav, bottomNav], brand);
  }

  // Advisers (ADR-029) see only Tasks, Notifications, Settings, and Home if
  // the owner allowed it. The database enforces this; the shell only keeps
  // the app from offering pages that would be empty or refuse them.
  function blockPage(title, text) {
    var main = document.querySelector('main') || document.body;
    Array.prototype.forEach.call(main.children, function (child) { child.hidden = true; });
    var panel = el('section', { class: 'gs-panel gs-blocked', role: 'status' }, [
      el('div', { class: 'gs-panel-body' }, [
        el('h1', { class: 'gs-title', text: title }),
        el('p', { class: 'gs-subtitle', text: text }),
        el('a', { href: '/core/tasks/index.html', class: 'gs-btn gs-btn-primary', text: 'Go to your tasks' })
      ])
    ]);
    main.appendChild(panel);
  }

  function applyRole(active, navs, brand) {
    var GS = window.GenieSphere;
    Promise.resolve()
      .then(function () { return GS.household && GS.auth.session(); })
      .then(function (session) { return session ? GS.household.current() : undefined; })
      .then(function (ctx) {
        var H = GS.household;
        if (ctx === undefined) return;
        if (!ctx) {
          if (H.ended) {
            var until = new Date(H.ended.until + 'T12:00:00').toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
            navs.forEach(function (nav) { nav.querySelectorAll('a[data-key]').forEach(function (a) { if (a.dataset.key !== 'settings') a.remove(); }); });
            var fab0 = document.querySelector('.gs-genie-fab');
            if (fab0) { fab0.remove(); document.body.classList.remove('gs-has-genie-fab'); }
            blockPage('Your access has ended', 'Your access as an adviser ended on ' + until + '. Ask the household owner if you need it again.');
            var link = document.querySelector('.gs-blocked .gs-btn');
            if (link) link.remove();
          }
          return;
        }
        if (!H.isAdviser(ctx)) return;
        document.body.classList.add('gs-adviser');
        navs.forEach(function (nav) {
          nav.querySelectorAll('a[data-key]').forEach(function (a) { if (!H.allows(ctx, a.dataset.key)) a.remove(); });
        });
        brand.setAttribute('href', '/core/tasks/index.html');
        var fab = document.querySelector('.gs-genie-fab');
        if (fab) { fab.remove(); document.body.classList.remove('gs-has-genie-fab'); }
        if (!H.allows(ctx, active)) {
          if (active === 'dashboard') { window.location.replace('/core/tasks/index.html'); return; }
          blockPage('Not available to advisers', ctx.name + ' shares only the tasks assigned to you' +
            (ctx.canViewHomes ? ', and its homes and vehicles.' : '.'));
        }
      })
      .catch(function () { /* the page shows its own errors */ });
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src + (VERSION ? '?v=' + VERSION : '');
      s.onload = resolve;
      s.onerror = function () { reject(new Error('Genie could not load. Check your connection and try again.')); };
      document.head.appendChild(s);
    });
  }

  var genieLoading = null;
  function loadGenie() {
    if (!genieLoading) {
      genieLoading = GENIE_SCRIPTS.reduce(function (chain, dep) {
        return chain.then(function () { return window.GenieSphere[dep[0]] ? null : loadScript(dep[1]); });
      }, Promise.resolve());
      genieLoading.catch(function () { genieLoading = null; });
    }
    return genieLoading;
  }

  function genieButton() {
    var button = el('button', { type: 'button', class: 'gs-genie-fab', 'aria-label': 'Ask Genie', 'aria-haspopup': 'dialog' }, [icon('sparkle')]);
    button.addEventListener('click', function () {
      button.setAttribute('aria-busy', 'true');
      loadGenie()
        .then(function () { window.GenieSphere.genieChat.openSheet(); })
        .catch(function (err) { window.alert(err.message); })
        .then(function () { button.removeAttribute('aria-busy'); });
    });
    document.body.appendChild(button);
    document.body.classList.add('gs-has-genie-fab');
  }

  // Pages that show sections only after loading call this so links such as
  // /modules/home/index.html#vendor-panel land on the right section.
  function revealHash() {
    var id = (location.hash || '').slice(1);
    if (!/^[A-Za-z][\w-]{0,40}$/.test(id)) return;
    var target = document.getElementById(id);
    if (target && !target.hidden) target.scrollIntoView({ block: 'start' });
  }

  // A page that couldn't load replaces its "Loading…" placeholders (marked
  // data-gs-loading="text to show instead") and offers a retry next to the
  // status message, so a dropped connection never looks like a frozen page.
  function loadFailed() {
    document.querySelectorAll('[data-gs-loading]').forEach(function (node) {
      node.textContent = node.getAttribute('data-gs-loading') || 'Couldn’t load';
    });
    var status = document.getElementById('status');
    if (status && !status.querySelector('.gs-retry')) {
      var retry = el('button', { type: 'button', class: 'gs-link-btn gs-retry', text: 'Try again' });
      retry.addEventListener('click', function () { location.reload(); });
      status.appendChild(document.createTextNode(' '));
      status.appendChild(retry);
    }
  }

  window.GenieSphere.shell = { mount: mount, nav: NAV, icon: icon, fillIcons: fillIcons, revealHash: revealHash, loadFailed: loadFailed };

  // Fill <span data-gs-icon="cart"></span> placeholders with the shared icons.
  function fillIcons(root) {
    (root || document).querySelectorAll('[data-gs-icon]').forEach(function (node) {
      var name = node.getAttribute('data-gs-icon');
      if (ICONS[name] && !node.firstChild) node.appendChild(icon(name));
    });
  }

  function autoMount() {
    var active = document.body.getAttribute('data-gs-shell');
    if (active !== null) mount(active);
    fillIcons();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoMount);
  else autoMount();
})();
