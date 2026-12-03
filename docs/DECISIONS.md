# Architecture Decision Log

## ADR-001 — Private-first before SaaS

**Decision:** GenieSphere 0.1 is built for personal/household use first.

**Reason:** Prove real daily value before adding public onboarding, billing, tenant administration, or enterprise features.

## ADR-002 — Modular Genies

**Decision:** Genies are optional modules attached to a shared Core.

**Reason:** Future households can adopt different combinations without cloning the entire product.

## ADR-003 — Core stays small

**Decision:** A feature belongs in Core only when multiple modules require it.

## ADR-004 — One Supabase client

**Decision:** All browser pages must use the shared GenieSphere client initialization path.

## ADR-005 — AI providers are replaceable

**Decision:** All AI calls route through a GenieSphere gateway rather than embedding provider logic throughout modules.

## ADR-006 — Legacy code is archived, not deleted

**Decision:** Existing experiments remain recoverable while active code remains unambiguous.

## ADR-007 — Bluehost FTPS trust: pinned IP + fixed certificate name

**Decision:** The Bluehost FTPS workflow connects to the account's server IP (`BLUEHOST_EXPECTED_IP`) and verifies the certificate chain against the fixed name `bluehost.com` (`BLUEHOST_CERT_NAME`) instead of the connection hostname.

**Reason:** The server presents Bluehost's shared `*.bluehost.com` certificate, while its only hostnames (`qyg.lxt.mybluehost.me`, `50-6-156-176.unifiedlayer.com`) are not covered by it, so strict hostname verification cannot pass. Disabling verification was rejected. The trade-off is that the certificate proves "a Bluehost server", and the IP pin proves "this account's server". Revisit if Bluehost changes the certificate or moves the account, or when moving deploys to SFTP with a pinned host key.

## ADR-008 — Bluehost deploys are manual, additive, and backed up

**Decision:** `bluehost-deploy.yml` runs only on manual dispatch from main, defaults to a dry run, never deletes server files that are not being replaced, skips unchanged files via a remote sha256 manifest, and archives any pre-existing server file before replacing it. n8n workflow exports are excluded from the package.

**Reason:** The live web root already contains files not managed by this repo, and the 0.1 refactor is in progress, so publishing should be a deliberate act with a reviewable plan and an undo path. A deleting sync could wipe unmanaged content. n8n exports expose webhook URLs and are not used by any page.

## ADR-009 — app-config.js serves both legacy GSConfig and the canonical client

**Decision:** `shared/js/app-config.js` keeps the live `window.GSConfig` loader (fetches `/shared/config.json`) and also sets `window.GenieSphereConfig` synchronously with the public Supabase URL and anon key, which `shared/js/gs-client.js` reads. `scripts/package_site.py` refuses to package if those values differ from `shared/config.json`.

**Reason:** The live site's pages (signup, credit card, nutrition and others) call `GSConfig`; the repo's placeholder `app-config.js` defined only an empty `GenieSphereConfig`, so deploying it would have broken both the legacy pages and the canonical client. The anon key is public by design (RLS protects data). Remove the `GSConfig` loader once no active page uses it.

**Addendum:** `shared/js/gs-client.js` likewise keeps the live `window.GSClient.getAsync()/getSync()` API (about 40 legacy pages and `auth-header.js` / `hub-badges.js` use it) on top of `window.GenieSphere.getSupabase()`. Both return one client, created synchronously with the live auth options (persistSession, autoRefreshToken, detectSessionInUrl). `shared/js/sb-client.js` is still a second legacy initializer, unchanged from live. No page loads it together with `gs-client.js`, so no page runs two clients. It is used by the live login flow (`onboarding/login.html`, `auth/auth-callback.html`) and a few legacy pages; it is deliberately left in place and retired when the 0.1 login (`/core/auth/login.html`) replaces `onboarding/login.html`, rather than rewiring the live login now.

## ADR-010 — Slice 1 builds on the existing household tables

**Decision:** Core 0.1 uses production's `households`, `household_members`, `household_tasks` and `user_household_context` rather than the starter `0001` schema. The current household is the user's saved choice in `user_household_context`, else their first membership by name. Grocery data lives in new household-scoped `shopping_lists` / `shopping_items` (RLS via `is_household_member`); any household member may read and edit them. Legacy `grocery_items` (user-scoped, empty) is left alone.

**Reason:** The starter schema conflicted with live tables that already hold data and RLS. Building on them avoids a migration of real households and keeps legacy pages working.

## ADR-011 — The web root .htaccess is managed in git

**Decision:** The repo root `.htaccess` is the only server configuration file `scripts/package_site.py` ships. It sets `DirectoryIndex index.html index.php` and keeps cPanel's PHP handler block; it drops the WordPress rewrite rules. The deploy workflow's backup and fetch artifacts include hidden files, so the replaced server `.htaccess` is kept for 90 days.

**Reason:** On 2026-10-15 Bluehost installed WordPress into the web root (`index.php` plus a WordPress/Newfold `.htaccess`). Apache then served WordPress at `/` instead of our `index.html`, and the additive deploy cannot delete `index.php`. Owning `.htaccess` restores the homepage without deleting server files. If Bluehost's htaccess manager rewrites the file, remove the WordPress install from the site rather than fighting it.

## ADR-012 — One app shell for Core and the 0.1 modules

**Decision:** `shared/components/gs-shell.js` builds the top bar (brand, nav, account menu) and the phone bottom bar with `createElement`, and mounts on any page whose `<body>` has `data-gs-shell="<active key>"`. The nav list lives only in that file: Dashboard, Grocery, Nutrition, Home, Tasks; Notifications and Settings are in the account menu. It reads the session through `GenieSphere.auth` and signs out through it; it does not guard pages, which still call `requireSession()`. It is used on the 7 Core and module pages, not on the login page or legacy pages. The design follows the legacy `dashboard/overview.html` topbar + mobile-nav, with the homepage's brand colours.

**Reason:** No shared nav existed; legacy pages copy one of several nav markups into each file (138 pages use one, 44 another). A single injected component keeps the 0.1 pages consistent and makes adding a module a one-line change. A module registry (`module_installations`) can replace the static list once modules can be turned off per household.

**Addendum (2026-10-23):** `shared/css/app.css` now carries the legacy app design system instead of the starter's neutral styles: Inter, the household hub's teal accent (`#22D3EE` / `#0891B2`), 18–24px radii with layered shadows, pill buttons and ok/warn/urgent/empty status pills, uppercase eyebrows and 900-weight titles. Components: page header, panel (`gs-panel*`), icon-tile rows (`gs-item-row`), status chips, stat cards, module tiles. The dashboard follows `dashboard/household.html` ("Today at Home" plus quick status), with every number from live household data and "Not set up" for modules that don't exist yet. Only the 0.1 pages load `app.css`, so legacy pages are unaffected.

## ADR-013 — Target customer: affluent, complexity-qualified households

**Decision:** GenieSphere targets upper-middle-class and wealthy households, qualified by operational complexity (properties, businesses, vehicles, vendors/staff, advisers) rather than income. The strongest segment is busy multi-business / multi-property owners. Consequences for 0.1: premium quality bar; privacy and security treated as product features; data isolation from the other Genies before any household outside the founder's is onboarded; roles designed for delegation (owner, adult, assistant/house manager, adviser); the dashboard's primary job is the "what needs my attention today" briefing. The "GenieSphere Private" premium offer remains VALIDATE FIRST and is not built ahead of discovery.

**Reason:** Owner direction (2026-10-23), consistent with `docs/RESEARCH-VALIDATION-GENIESPHERE-PRIVATE-001-RESULT.md` (segment B scores highest; mass-affluent household apps are cheap and crowded; affluent buyers pay for trust, setup and cross-domain attention, and will run security diligence).

**Addendum (2026-10-23, later):** the 0.1 pages now use the homepage's brand look instead of the legacy cyan, to fit the affluent target (ADR-013): DM Sans + Playfair Display (serif page and module titles), navy ink `#0B1435` on `#F6F8FF`, accent `#315BFF`, blue-violet gradient buttons (`#1234C7`→`#4934F4`), the cyan→blue→violet spectrum for emphasis (greeting word, module top bars, panel icons), the hero's full-width cyan/violet glow, and soft blue-tinted shadows. Status colours (ok/warn/urgent) are unchanged. CSS tokens and classes named `teal` were renamed `accent`.

## ADR-014 — GenieSphere AI gateway and the Nutrition → Grocery interface

**Decision:** AI for 0.1 goes through one Edge Function, `gs-ai-gateway` (`supabase/functions/gs-ai-gateway`), called only via `core/ai/ai-gateway.js`. The function verifies the session and household membership, accepts allowlisted tasks only, builds prompts server-side from validated fields (the browser cannot send a prompt), reserves a call against a per-household daily limit before calling the model (`gs_ai_usage_reserve`, atomic), and checks and trims the model's output. It calls OpenAI (`gpt-4o-mini`, JSON mode) with the project's existing key; the meal-plan prompt is ported from the n8n "Meal Planner Fixed" workflow, which is no longer in the path. Meals and grocery items that may contain a selected allergen are flagged (`allergenWarning`), not dropped. Modules call other modules through small published interfaces: Nutrition adds groceries with `GenieSphere.grocery.addItems` (`modules/grocery/grocery-api.js`) and never writes shopping tables directly.

**Reason:** The legacy path posted from the browser to an unauthenticated public n8n webhook and kept plans in localStorage. The existing `ai-proxy` function is a good model but is scoped to salons (`business_id`, `salon.*` usage tables). A household-scoped gateway keeps keys and prompts server-side, caps cost per household, and makes adding AI tasks a server change. The salon-scoped design and n8n remain for Salon Genie and automations.

**Addendum (2026-11-08):** after the first live plan (Sunday; 1,200 kcal; 3 different dinners; ~80 s), the gateway prompt sets a calorie target per goal (balanced 2,000 kcal per adult per day, lighter 1,600, high-protein 2,200, etc., split across the chosen meals), requires 7 different dinners and lunches, and asks for shorter meals (≤8 ingredients, ≤4 steps). The gateway averages macros from the meals themselves, and gives a plan with repeated dinners/lunches or calories outside 75–130% of target one corrective attempt on the same usage reservation, only when the first call finished in under 60 s (Edge Function time limit). The page plans next week from Friday on, with a This week / Next week switch.

**Addendum (2026-11-08, second live plan):** the full-week retry never ran in practice (the first call takes ~80 s, the request limit is 150 s), and the model copied the per-meal calorie targets into every dish and used chicken at 6 of 7 dinners. The gateway now reviews each plan and makes at most one short repair call (≤4,000 tokens, ≤40 s, started only before 105 s) that replaces just the flagged meals and/or re-estimates the figures: meals that may contain a selected allergen, repeated lunches/dinners (or a breakfast/snack a third time), a fourth dinner on the same main protein, and meal types whose calories are all identical. The repaired plan is re-checked and kept only if it is no worse; a failed repair keeps the first plan. Each run logs its time, tokens and outcome. The prompt also asks for varied proteins and per-dish estimates.

**Addendum (2026-11-08, phone run):** a 109 s run (first call + repair) finished on the server, but the phone saw "Failed to send a request to the Edge Function": the proxy in front of Edge Functions drops a response that sends nothing for about 100 s, so the paid-for plan was lost. After the usage reservation the gateway now streams: status 200 at once, a space every 5 s, then the JSON (`{ ok: false, error }` for failures, which `ai-gateway.js` already shows). The same run's repair re-estimated the figures down to 971 kcal/day; a repair that pushes calories out of range is now rejected, and a re-estimate resizes portions (ingredient amounts) to the meal averages before estimating.

## ADR-015 — GenieSphere 0.1 runs on its own Supabase project

**Decision:** The canonical 0.1 pages (`core/`, `modules/`) use the dedicated **GenieSphere** Supabase project (`nxgtefbqizvihwikqnaw`), set in `window.GenieSphereConfig` in `shared/js/app-config.js`. Legacy pages keep reading `/shared/config.json`, which stays on the shared **Salon Genie** project (`pbojacnagutipfhcxltj`, formerly "Exodon Profits"), because their tables only exist there. `scripts/package_site.py` no longer requires the two to match; it refuses to ship if the canonical client is pointed anywhere but the GenieSphere project. The new project holds only the household core (households, members, context, tasks, notifications with the 0003/0005-style RLS), shopping lists (0004) and Nutrition (0007), plus the `gs-ai-gateway` function with its own `OPENAI_API_KEY`. Accounts are invitation-only: users are added in the project's Auth dashboard, public sign-up is off, and the homepage and login no longer link to the legacy sign-up page (which writes to the old project).

**Reason:** ADR-013 requires data isolation from the other Genies before onboarding households outside the founder's. The shared project held ~300 tables across Salon, Rental and Arowana, and the other products are moving to their own projects too. Users and households are not copied from the old project: 0.1 had only the founder's test household, and copying `auth.users` between projects is not worth the risk. Migrations 0005/0006 targeted the old project; 0006 (`gs_user_preferences`) does not apply to the new one.

## ADR-016 — Household invitations by one-time link

**Decision:** Owners add people from Settings. The `gs-household-invite` Edge Function creates a random 256-bit token, stores only its SHA-256 in `household_invites` (bound to one email, 7-day expiry, at most 10 open per household, a new link for the same email revokes the old one) and returns the token once; the owner sends the link (`/core/auth/invite.html#t=…`) by text or the phone's share sheet. The token travels in the URL fragment, so it never reaches the web server or a Referer header. Opening the link, the invitee sets a password (an account is created for the invited email, already confirmed) or, if that email already has an account, signs in; the function claims the invite atomically before creating anything, then adds a `member` membership. All writes go through the function; browsers can read invitations (owners only, without `token_hash`) and member names/emails (members only). Every member has the same access; the only owner-only actions are inviting and revoking.

**Reason:** Accounts are invitation-only (ADR-015) and the project's built-in email only delivers to the team's own addresses, so an emailed invite would not reach a spouse or house manager. A link the owner sends needs no email provider and keeps the owner in control. Roles beyond owner/member wait until a module actually restricts something (showing roles that change nothing would mislead).

## ADR-017 — Transactional email from invites@geniesphere.com

**Decision:** Invitations and password resets are emailed by the Edge Functions themselves, through SMTP on the Bluehost mailbox `invites@geniesphere.com` (port 465; Supabase blocks 25/587), with replies going to `info@geniesphere.com`. Templates and sending live in `supabase/functions/_shared/email.ts`; credentials are Edge Function secrets, never in the repo or browser. A dedicated send-only mailbox keeps `info@`'s password out of the server. If sending fails, invitations fall back to showing the link to the owner. Password reset uses Supabase's recovery link (`auth.admin.generateLink`) in our own email, answers the same whether or not an account exists, and sends at most one email per account per 5 minutes.

**Reason:** Supabase's built-in email only reaches the project team, so invites never reached the invitee and "Forgot password?" pointed at the old project. Using the domain's existing Bluehost mail needs no new vendor. If deliverability from shared hosting proves poor, the same module can switch to a provider (e.g. Resend) by changing the SMTP secrets.

**Addendum (2026-11-09):** the first live send through Bluehost SMTP was refused (`535 Incorrect authentication data`). `_shared/email.ts` now prefers the Resend API when `RESEND_API_KEY` and `FROM_EMAIL` are set, the provider Rental Genie already uses (better deliverability than shared-hosting mail, no mailbox password on the server); Bluehost SMTP stays as the fallback. Logs record which path sent (`via`).

## ADR-018 — Home Genie schedules maintenance through Core tasks

**Decision:** Home Genie 0.1 is a recurring maintenance schedule (`home_maintenance_items`: title, every N days, next due, last done; migration 0009), started from a checklist of 12 common jobs. It does not keep its own to-do list: the database function `home_sync_tasks` adds one Core `household_tasks` row (`source_module 'home'`, `source_ref 'home:<item id>'`, unique while open) for each item due within 7 days (Chicago date), closes it if the item is done early on the Home page, and deletes it if the item is removed. Triggers run it on every item change; a daily pg_cron job (11:05 UTC) catches items that come due as time passes. Completing a home task anywhere (Tasks page, later the dashboard) records the item done that day and schedules the next one; Undo puts the item back on the task's due date. The Tasks page becomes a real Core page (add, assign, complete/undo, groups by due date), used by every module through `core/tasks/tasks.js`.

**Reason:** CLAUDE.md puts tasks in Core and forbids duplicating task logic in modules; a household with a house manager needs one list of what's due, whoever or whatever created it. Doing the sync in the database keeps tasks right even when nobody opens the Home page and avoids two pages racing to create the same task. Home inventory, vendors, warranties and documents wait until the schedule is in use.

## ADR-019 — Notifications: database-created, emailed by gs-notify

**Decision:** Notifications are per person and created only on the server: a database trigger when a task is assigned to someone else (`notify_task_assigned`, one notification per task and assignee, re-raised on reassignment), and the `gs-notify` Edge Function for the weekly summary. Browsers can read their own notifications and set `read_at`, nothing else (migration 0010 removes the old member insert policy). `gs-notify` runs from pg_cron every 5 minutes, authenticated by a random secret generated into Vault by the migration (it never leaves the database or appears in the repo), and emails pending "assigned to you" notifications (only if the task is still open and still theirs) and, on Sunday from 5 PM Chicago time, each member's summary of tasks overdue or due in the next 7 days that are theirs or unassigned, once per week, nothing when there is nothing due. Each member chooses per household in `notification_prefs` (missing row = both on). A member can send themselves the summary now, at most every 10 minutes, which also checks email delivery.

**Reason:** Tasks only help if the right person hears about them without opening the app, and delegation (spouse, house manager) depends on "assigned to you" reaching the assignee. Creating notifications in the database means every page and module that assigns a task notifies the same way, and nobody can create or forge a notification from the browser. Email goes through the same `_shared/email.ts` and Resend setup as invitations. Push notifications, SMS and per-module alerts wait until email is proven.

## ADR-020 — Home Genie covers homes and vehicles

**Decision:** Vehicles join Home Genie instead of becoming a separate module. `household_assets` (migration 0011) lists the household's homes/properties and vehicles; vehicles are personal or business (homes and rentals: see ADR-021), with an optional "owned by" label (e.g. a business or LLC), and maintenance items belong to one. Each kind has its own checklist; vehicles add date-based renewals (registration, insurance, emissions), set up by expiry month, shown from 30–45 days ahead (`lead_days`) and moved on from the expiry date when renewed. Task titles name the asset ("Oil change · F-150"). Existing items moved to a "Main house". Time-based only: mileage intervals, VINs, keys and codes, and insurance or finance details are not stored.

**Reason:** The research's strongest segment owns several properties and vehicles, some through a business. Cars need the same thing homes do (recurring upkeep that turns into tasks and the weekly summary), so one scheduler serves both, and CLAUDE.md keeps a Vehicle module out of active development. Marking business assets lets an owner filter and hand them off without mixing them into personal upkeep; accounting and expense tracking stay out of scope.

## ADR-021 — Rental properties belong to Rental Genie

**Decision:** GenieSphere does not manage rental properties or business property. Home Genie's homes are the ones the family lives in (primary, vacation or second home) and are always personal; only vehicles can be marked business, because no other product tracks them and the family deals with them either way. Business premises (e.g. the salon) belong with that business. Everything about a rental (tenants, leases, rent, repair requests, vendors, expenses, insurance, property tax, and recurring upkeep of the building) lives in Rental Genie, its own repository (`exodonprofits/rentalgenie`) and its own Supabase project. The "rental" use and the rental checklist extras (walk-through, landlord insurance) were removed from 0011 before it was applied. GenieSphere never copies Rental Genie data. If a link is ever wanted, it is a one-way, read-only feed of deadline headlines (title, date, link back) that Rental Genie chooses to publish, with no tenant names or amounts, and needs an explicit request and its own ADR.

**Reason:** One owner per piece of data. Rental Genie already holds the rental's dates and runs its own reminders; tracking the same building in two apps means one goes stale. Every GenieSphere household member sees everything, so tenant and money data must not flow in. CLAUDE.md keeps Rental out of GenieSphere's active development.


## ADR-022 — Genie assistant, phase 1: brain, not hands

**Decision:** Genie (`/core/genie/index.html`, `core/genie/genie.js`) is a Core assistant that reads the household's data, answers, and proposes actions. It never acts on its own. The AI runs only in the `genie.chat` task of `gs-ai-gateway` (OpenAI `gpt-4o-mini`, the existing key, 30 questions per household per day). For each question the server checks membership, then builds the context itself with the service role, limited to that household: member first names; open tasks (title, due date, assignee) under short refs (T1, T2…); homes and vehicles (name, kind, business label); upkeep schedule; unchecked grocery items; this week's meal titles. It never sends emails, phone numbers, notes, descriptions, or anything financial. The model may return four proposal types: `task.add`, `task.assign` (by ref, mapped back to the id on the server), `grocery.add` and `draft`. The server rebuilds each proposal from validated fields. It drops unknown types, members not in the household, past dates, tasks that duplicate an open task's title, reassignments to the same person, and grocery items already on the list. The browser shows each proposal as a card. A change happens only when a person taps Approve, through `GS.tasks` and `GS.grocery` with that person's own RLS. Tasks can be undone. Drafts are copied or opened in Messages/Mail; GenieSphere sends nothing. The weekly briefing is computed in the browser without AI. The chat history lives only on the page (last 12 messages are sent) and is not stored.

**Reason:** The research segment wants delegation without losing control, and the "never store" list rules out anything that needs credentials or money. Proposals plus approval give useful help (planning, assigning, lists, drafting vendor messages) with no new write path: the AI cannot change data, and the existing services and RLS still decide what a person may do. Phase 2 ("hands": booking, sending, calling) needs its own ADR, per-action consent, and an audit trail.

## ADR-023 — Floating Genie on every page

**Decision:** Every app-shell page except the Genie page shows a floating Genie button (`gs-shell.js`). Tapping it loads Genie's scripts on demand (`ai-gateway`, `tasks`, `grocery-api`, `genie`, `genie-chat`; only the ones the page has not loaded) and opens the conversation in a sheet: almost full screen on phones, sized to the visible viewport so the input stays above the keyboard; a right-side panel on desktop. The conversation UI is one Core component, `core/genie/genie-chat.js`, used by both the sheet and the Genie page. The conversation follows the person between pages in `sessionStorage` (last 24 messages, text only, per household) and is gone when the browser tab closes; it is still never stored on the server. After an approved proposal or its undo, the component fires `gs:data-changed` (`tasks` or `grocery`), and the Dashboard, Tasks, Grocery and Genie pages reload their own lists. On phones the Genie tab leaves the bottom bar (5 tabs); the desktop top nav keeps it, and the sheet links to the full page.

**Reason:** Genie is most useful where the work is (add groceries from the list, assign from Tasks) without leaving the page. One component avoids two chat implementations drifting apart, and lazy loading keeps every other page as light as before. `sessionStorage` gives continuity across pages without adding stored personal data. ADR-022's rules (approve before any change, drafts never sent, the 30/day limit) are unchanged.


## ADR-024 — HTTPS only

**Decision:** The site is served only over HTTPS, at `https://geniesphere.com` (free Let's Encrypt certificate from cPanel AutoSSL; never buy Bluehost's paid SSL). `www.geniesphere.com` has no certificate and is redirected to the bare domain, by `.htaccess` and, as a backup, by `app-config.js` and the homepage. `.htaccess` sends every http request to the same https URL with a 301, except `/.well-known/`, which AutoSSL needs over http to issue and renew the certificate (ACME challenge and Sectigo DCV). It also sends `Strict-Transport-Security: max-age=86400` (1 day) to start; raise it to `31536000` once AutoSSL has renewed the certificate at least once. Do not add `preload`. Email links default to `https://geniesphere.com` (`_shared/email.ts`, `gs-notify`). The functions deployed before this change still default to http; the redirect covers those links until the next deploy of `gs-notify`, `gs-password-reset` and `gs-household-invite`. Supabase Auth's Site URL and Redirect URLs must list the https addresses, or password-reset links are refused.

**Reason:** Logins and household data must never travel in plain text, and the target households will use public Wi-Fi.

## ADR-025 — Meal photo calorie estimate (Nutrition)

**Decision:** The Nutrition page has a "Snap a meal" card (`modules/nutrition/meal-photo.js`). The browser shrinks the photo to a JPEG of at most 768 px (about 100–200 KB) and sends it once through the AI gateway as task `nutrition.photo_estimate` (gpt-4o-mini vision, `detail: low`, 20 per household per day). The photo is never stored or logged, in the browser or on the server; only token counts go to `gs_ai_usage`. The server rebuilds the answer: up to 12 items, each with a portion and a calorie range plus protein/carbs/fat; the totals are computed in the browser from the items. Allergens are flagged only if they are on the household's saved allergy list (`household_nutrition_prefs`), from the model's report plus the existing allergen word check on item names. The card shows "May contain …" and never says a dish is safe. People can scale each item (¼× to 3×) or remove it, and the totals follow. Estimate only: there is no meal log. "Scan a plate" opens a full-screen live camera (`getUserMedia`, https only) with a square guide frame. The shutter crops the frame to that square, stops the camera at once, and shows a scan animation over the frozen frame while the gateway answers. Without a live camera (http, permission refused, older browsers) it falls back to the phone's camera app or a library photo.

**Reason:** Useful for "roughly how much was that" without building a diet tracker, which would store health-adjacent data per person (including children's). Ranges and the 20–40% note keep expectations honest. Photos of plates show the inside of the home, so they are not kept. A private per-person log needs its own ADR.

## ADR-026 — Household roles: owner, adult, assistant

**Decision:** A household has one **owner**, any number of **adults** (spouse, partner) and **assistants** (house manager, staff). Migration 0012 enforces it in the database; the pages only hide controls.
- Everyone reads the household's tasks, grocery list, homes and vehicles, upkeep and meal plans. Notifications stay per person.
- Assistants can add, complete and assign tasks (delete only their own), use the grocery list, mark upkeep done, use Genie and meal photos (same daily limits), and approve Genie suggestions within those rights. A guard trigger lets a non-adult change only `last_done`/`next_due` on upkeep.
- Adults can also add, change and remove homes, vehicles and upkeep schedules, set nutrition preferences and plan meals (`meal_plan.generate` is refused for assistants in the gateway), and delete any task.
- Only the owner invites (as adult or assistant), changes roles between adult and assistant, and removes people. A guard trigger stops anyone from making or changing an owner from the browser.
- Removing a member ends access on their next request; there is nothing to log out.
- Existing `member` rows became `adult`. Invites carry the role (`adult` by default). A `child` role is not built.

**Reason:** The target households delegate to staff. A house manager needs to run the day (tasks, shopping, upkeep) without being able to remove a home, rewrite schedules or change who has access. Enforcing it in RLS means a page bug can't widen access. It is also the base for per-person access to connected businesses later.

## ADR-027 — Benefits & Memberships: owner-private module (Personal Finance)

**Decision:** Benefits & Memberships is approved as an active module, an exception to the Nutrition/Grocery/Home list, limited to Phase 1 of `docs/BENEFITS-SPEC.md` (owner approval 2026-11-30). It lives in `modules/benefits/` and stores its data in seven `benefits_*` tables (migration 0013, GenieSphere project).

- **Owner-private.** Every user table carries `owner_user_id`, and RLS allows only that person, for select, insert and update alike. Household membership grants nothing, so a spouse, an assistant or another household sees no rows and cannot infer them. `household_id` on a card is context only, and must be a household the owner belongs to. Sharing (`benefits_card_shares`) is deferred.
- **Never stored:** card numbers, last 4, CVV, logins, statements. Free text that looks like a card number (12+ digits) is rejected by a check constraint.
- **Catalog.** Two products (Amex Platinum US personal, United Club Business US) are readable by any signed-in person and writable only by migrations. Terms are versioned. 0013 seeds benefit names only, every term unverified with no amount or cadence. 0014 adds version 2 of each from the issuers' official product pages, read 2026-11-30 (Amex page "As of 08/2026"), and ends version 1 that day as history. A term is verified only with its source URL and date. Calendar quirks become a monthly credit plus a December-only extra (Uber Cash, United rideshare). United's annual credits end at the first statement after the anniversary; GenieSphere ends them on the anniversary and says so. Detailed benefit-terms pages and united.com were not read. Owners can confirm their own account's terms per card (`benefits_card_benefits` overrides) or add custom benefits.
- **History.** Periods store an allowance snapshot that cannot be rewritten (only eligibility changes), and are unique per card, benefit and start, so creating one twice is a no-op.
- **Usage rules.** Usage is never deleted or edited. A pending entry can only be confirmed or cancelled; corrections are reversals, bounded by the original. Confirmed totals above the allowance are rejected, not truncated, with the period row locked during the check. Each submission carries an idempotency key, so retries cannot double count. Cards are archived, not deleted.
- **Rules engine.** `modules/benefits/benefits-rules.js` is pure and deterministic: date-only periods, exclusive ends, real month lengths, and the household's local date (America/Chicago) until an issuer's time zone is verified. A card-year period with no renewal or opened date asks for setup instead of guessing. A Feb 29 anniversary becomes Feb 28 in other years. Pending is shown apart from confirmed. Credits count as savings unless the owner estimates less, and non-monetary perks count as 0 unless the owner gives a value. Net value is computed for one window, card year or calendar year, and is shown as incomplete when the fee or window is unknown.
- **Reminders stay inside the module for the MVP.** Nothing goes to household tasks, notifications, digests or Genie, because those are visible to the whole household or leave the module. A later, generic owner-only notification needs its own approval.
- **Tests.** `node tests/unit/benefits-rules.test.js` covers the engine. `tests/db/run.sh` applies 0013 to a throwaway local Postgres 16 with Supabase `auth` stubs and checks RLS and guards as four distinct users plus an anonymous visitor.

**UI (2026-11-30):** `modules/benefits/index.html` with `benefits.js` (UI), `benefits-api.js` (only data access), `benefits-rules.js` (all numbers). A desktop nav item and a dashboard tile ("N cards · private", from RLS, so each person sees only their own count); the phone bar keeps its 5 tabs. Current periods are created when the page loads, only for benefits with a known cadence (and, for credits, a known amount), with insert-or-ignore. A credit with no verified amount (e.g. Walmart+ "$12.95 plus taxes") waits for the owner's own amount. Non-monetary perks log one use per entry (`credited_cents` = 1) with an optional value to the owner. An owner amount or cadence applies from the next period; the current period keeps its snapshot. Unknown enrollment on a benefit that may need it asks for setup instead of showing an expiry reminder.

**Addendum (2026-11-30): reminders in your own notifications; catalog v3.** Owner-approved change to "reminders stay inside the module". `gs-notify` now runs the Benefits rules once a day (the 8 AM Chicago hour) for each card owner and adds that owner's "credit ending soon" and "renewal coming up" reminders to their own notifications (`kind 'benefit_reminder'`, `source_module 'benefits'`, link to the Benefits page). Every row carries the owner's `user_id`, and notification RLS shows a row only to its `user_id`, so a spouse or assistant never sees it. They are in-app only (`email_status 'skipped'`), never in the weekly email, never in Genie context. "Set up" prompts stay on the Benefits page. Each reminder has a fixed `ref` (card, benefit, last day), so it appears once. The page and the server build reminders from the same code: `benefitsRules.reminderItems` moved into `benefits-rules.js`, and `supabase/functions/_shared/benefits-rules.js` is an identical copy loaded by `gs-notify` (a unit test fails if they differ; after changing the rules, copy the file and redeploy `gs-notify`). Turning reminders off for a benefit on the Benefits page also stops these. Migration 0017 adds version 3 of five catalog terms (Amex Uber One, hotel, Walmart+ and CLEAR+ credits; United Club membership) with `enrollment_required = false`, read again from the same official pages; the Amex four rest on the product page marking every benefit that needs enrollment and none of these. Migration 0018 adds two United Club Business credits the catalog had only as memberships: Instacart credits ($20 a month while the complimentary Instacart+ membership is active, enrollment required, ending 12/31/2027) and the Avis or Budget travel credit ($50 TravelBank cash for each of the first two rentals, $100 per card year).

**Reason:** The owner wants to track and use benefits already paid for on two cards. The data is personal finance, so the household-wide model of ADR-026 is too open. A separate owner-only scope enforced in the database keeps card details away from staff and family by default. Deterministic rules and append-only history keep the totals auditable. Unverified terms are never counted as savings, so the module cannot overstate value.

## ADR-028 — GenieSphere features are for household members only (stopgap)

**Decision:** Migration 0016 adds `public.is_geniesphere_member()` (the signed-in person belongs to at least one household) and requires it to create a household (`households insert by member`, replacing `households insert own`) and to add a Benefits card (`benefits_user_cards owner insert`). The Benefits page shows "You are not part of a household yet" and no add-card form to anyone outside a household. New customer households are created by the founder with the service role, as before; the app has no "create household" screen. Invitations are unchanged.

**Reason:** ADR-015 gave GenieSphere its own Supabase project, but the project also hosts Voyage Genie (`vg_*`), the posting product (`pg` schema) and Mail Vault, so their accounts share `auth.users` with GenieSphere. Before 0016 any of those accounts could create a household through the API (the `households_add_owner_member` trigger then made them its owner) and so reach every module and the AI gateway, or add Benefits cards without a household. This closes that without touching the other products. It is a stopgap: the fix is moving each product to its own project (proposed order: Mail Vault, the posting product, Voyage Genie), which needs their repositories, a short outage each and password resets for their users. Rollback is in the migration header.

## ADR-029 — Advisers: outside professionals with narrow access

**Decision:** A fourth household role, **adviser**, for a CPA, wealth manager, attorney, insurance broker or property manager (owner decisions 2026-12-01). Only the owner invites, edits and removes advisers. An adviser:
- sees and completes only the tasks assigned to them (no adding, reassigning or deleting), sees the household's name, the owner and themselves, and their own notifications and email settings;
- sees homes, vehicles and upkeep read-only only if the owner turns on "Can view homes and vehicles" (off by default: on for a broker or property manager, off for a CPA);
- loses all access on an optional end date (America/Chicago), checked by the database on every request; after it, the app says access ended and nothing is notified or emailed;
- never sees the grocery list, meal plans, nutrition, Genie or AI usage, Benefits, other members, other people's tasks or notifications, invitations, and can't create a household or Benefits card.

Migration 0019 makes it deny-by-default: `is_household_member()` now means any role but adviser, so every existing "member" policy leaves advisers out, and only explicit adviser policies (`is_household_adviser()`, `adviser_can_view_homes()`) grant the above. Guards: an adviser can change only a task's completion; the browser can edit an adviser's label, homes toggle and end date (owner) but can't turn anyone into or out of an adviser (only an invitation adds one). `gs-household-invite` takes `adviser_label`, `can_view_homes` and `access_until`; `gs-ai-gateway` refuses advisers; `gs-notify` sends an adviser a weekly summary of only their own tasks and nothing after the end date. In the app the shell hides everything but Tasks, Notifications, Settings (and Home when allowed), sends the dashboard to Tasks, and shows "Not available to advisers" on other pages.

`tests/db` now runs on a copy of production's household core (`core_prod_tables.sql`, `core_prod_rules.sql`, read from the live catalog) instead of hand-written stand-ins, and `advisers_rls.sql` checks every role against every household table.

**Reason:** The target households delegate to outside professionals (CLAUDE.md: owner, spouse/adult, assistant/house manager, adviser). Giving one a normal membership would expose groceries, meal plans, every task and Genie. Narrow, time-boxed, owner-granted access lets the owner hand a CPA "send 1099s" without opening the household, and the end date fits engagements like tax season.


## ADR-030 — Vendors & staff in Home Genie

**Decision:** Migration 0020 adds `household_vendors`, the household's own contact list for the people who look after its homes and vehicles: `kind` vendor (plumber, HVAC, landscaper, pool service…) or staff (housekeeper, nanny, house manager), name, trade or role, company, phone, email and short notes. Owner decisions 2026-12-01:
- owners, adults and the assistant add and edit; only owners and adults remove (a guard trigger), and removing only sets `active = false`, so nothing is deleted from the browser;
- advisers read the list only with "Can view homes and vehicles" (ADR-029) while their access lasts, and never change it;
- an upkeep item can name who does it (`home_maintenance_items.vendor_id`, same household only by a composite foreign key); removing a vendor unlinks their upkeep;
- notes refuse anything that looks like an alarm, gate or door code, PIN or password followed by digits (CLAUDE.md never-store list), on the page and as a database check;
- Genie sees each vendor's name and trade, and who does each upkeep item, so its drafts can be addressed to "Joe's HVAC"; it never sees phone numbers, emails or notes, and never assigns tasks to vendors.

The Home page shows a "Vendors & staff" panel with Call, Text and Email buttons (tel:, sms:, mailto:; an extension is dropped from the dialled number) and a "Who does it?" picker on each upkeep row. No new page or nav item.

**Reason:** Segment B runs several properties through vendors and staff; every upkeep task ends with finding the number. Keeping the list in Home, enforced by RLS, serves the assistant who books the work and the property manager adviser, without becoming a CRM.

## ADR-031 — Household activity log

**Decision:** Migration 0021 adds `household_activity`, a log of who changed what: tasks (added, completed, reopened, assigned, edited, removed), people (joined, role or adviser access changed, removed, left), invitations (sent, resent, revoked), homes and vehicles, upkeep (added, marked done or renewed, who does it, schedule changed, stopped) and vendors (0020). Owner decisions 2026-12-01:
- **Readers:** the owner and adults (`is_household_adult`). Assistants and advisers see nothing.
- **Tamper-proof:** entries are written only by `security definer` triggers through `gs_log_activity`, which no browser role may call; there is no insert, update or delete grant, so no person, page, Genie proposal or owner can add, change or remove one.
- **Not logged:** grocery and meal plans (too frequent to be useful), Benefits (owner-private, ADR-027), notifications, and reads. Changes that follow automatically from a logged one (a task closed because upkeep was marked done, upkeep stopped with its home, a vendor's upkeep unlinked) are skipped (`pg_trigger_depth() > 1`); setting up a home with several upkeep items is one entry (statement-level trigger). A resend replaces its own "revoked" entry with "sent a new invitation".
- **Who:** the signed-in person; for an invitation accepted through the invite function, the person who joined; for scheduled jobs with no one signed in, "GenieSphere" (no actor). The name is a snapshot of the display name at the time.
- **Privacy:** summaries name people by display name (else email) and things by title; they never contain vendor phone numbers, emails or notes.
- **Retention:** one year; a daily pg_cron job (`gs-activity-retention`, 09:17 UTC) deletes older entries.

Settings shows an "Activity" panel (owner and adults) grouped by day, filterable by person or GenieSphere, 30 at a time. Service: `core/activity/activity.js` (Core: permissions and audit are shared by every module).

**Reason:** Advisers (ADR-029) and assistants (ADR-026) now act in the household. The research (`docs/RESEARCH-VALIDATION-GENIESPHERE-PRIVATE-001-RESULT.md`) lists an audit log as a Core capability premium households expect before handing out access; being able to answer "who changed this" makes delegation safe. Logging reads is out of scope at this tier.

## ADR-032 — Morning briefing email

**Decision:** Each member can switch on a short morning email per household (migration 0022, `gs-notify`). Owner decisions 2026-12-01:
- **Off by default.** Nobody gets a new daily email until they switch it on in Notifications; the weekly summary is unchanged.
- **Time:** each person picks around 6, 7, 8 or 9 AM Central (default 7). `gs-notify`, already run by pg_cron every 5 minutes, sends briefings due in the current Chicago hour; `gs_notify_claim_briefing` (service role only) claims one per member, household and day, so a missed run is caught within the hour and nobody gets two.
- **Quiet days are skipped:** no email when nothing is overdue, due today or ending soon. "Send today's briefing" on the Notifications page always sends, as a preview (same 10-minute limit as the summary test).
- **Contents** (`supabase/functions/_shared/briefing.js`, pure, unit-tested): tasks overdue or due today that are the member's own or unassigned (an adviser's own only, nothing after their access ends); tonight's dinner from this week's meal plan; the grocery count; and, in the card owner's own email only, their Benefits reminders (credits ending soon, renewals), by the same rules as the Benefits page. Advisers get no dinner, grocery or Benefits lines. No AI: the lines are rules, like the dashboard's briefing card, which stays as is.

**ADR-027 addendum (2026-12-01):** Benefits reminders may now be emailed, but only in the card owner's own morning briefing, under "Your benefits · only you see this", and only if they switched the briefing on. Nobody else's email ever includes them.

**Reason:** The research's core promise is an attention briefing: one short, trustworthy list of what needs the owner today. Email reaches the owner without opening the app; opt-in and skipping quiet days keep it from becoming noise.

## ADR-033 — Stores in Grocery

**Decision:** Migration 0023 adds `household_stores`, the household's own stores: a name, plus an optional short note such as "Randall Rd". There are no addresses, place IDs or map lookups, so where the family shops never leaves GenieSphere. Owner decisions 2026-12-01:
- **Who edits:** everyone in the household (owner, adults, assistant) adds, renames and removes stores. Advisers never see Grocery. Removing a store sets `active = false`, moves its items to "Any store" and forgets it.
- **List view:** items are grouped by store, with "Any store" last, and a chip per store filters the list to one trip. Each item has a store picker. New items go to the store being shown.
- **Remember:** `household_item_stores` keeps the last store per item name (case and spacing ignored). An item added again without a store, by a person, Genie or the meal planner, goes under that store. Choosing "Any store" forgets it. Only triggers read or write this table; the browser has no access.
- `shopping_items.store_id` must be a store of the same household (composite foreign key). This replaces the never-applied `store_preferences` draft in 0002.

**Reason:** Segment B households shop at several stores and often delegate the shopping. One list per trip is what the assistant actually needs, and remembering stores means sorting the list once rather than every week.

## ADR-034 — First-run setup checklist

**Decision:** The dashboard shows owners and adults a "Get your household set up" card with six steps, each done when the data exists:
1. a home or vehicle
2. its upkeep
3. vendors or staff
4. stores
5. a second member or an open invitation (owner only)
6. the person's own morning briefing

Each step links to the right page section (`GS.shell.revealHash`). The card shows progress, highlights the next step, and disappears once every step is done. "Hide for now" saves `household_member_prefs.setup_hidden_at` (0023) for that person and household, so it stays hidden on every device. Assistants and advisers never see the card.

**Reason:** GenieSphere is sold as a done-for-you setup. A new household should look set up within minutes, and the features of the last releases (vendors, stores, advisers, the briefing) need to be easy to discover.

## ADR-035 — Recurring household tasks (routines)

**Decision:** Migration 0024 adds `household_routines`, schedules that put one ordinary household task on the list on its due day. These are chores such as "Trash out every Tuesday" or "Pay the pool service on the 1st". The design reuses Home upkeep's pattern (ADR-018): tasks carry `source_module 'routine'` and `source_ref 'routine:<id>'`, so they appear in Tasks, the morning briefing and the activity log without special cases.

Owner decisions 2026-12-01:
- **Appears on the due day**, not ahead. `routine_sync()` runs on every routine change and daily by pg_cron at 10:01 UTC, before 6 AM Chicago, so the briefing includes the day's routines.
- **One open at a time.** An undone routine task stays overdue. Finishing it schedules the next occurrence after the later of the day it was done and its due day. Undo puts the routine back on that day. Nothing piles up.
- **Owners and adults** create, change and stop routines. Everyone in the household sees them and completes their tasks. Advisers can be assigned one but don't see routines.
- **Schedules:** every day; weekly on chosen weekdays; every 2 weeks on chosen weekdays (weeks counted from the Monday of the schedule's start); monthly on the 1st–28th or the last day. `gs_routine_next()` holds all date rules and is unit-tested on fixed dates.
- **Changes follow through.** Renaming or reassigning a routine updates its open task; a new schedule replaces it; stopping removes it.
- **Notifications:** a routine's task appearing notifies nobody, since the assignee expects it and the briefing shows it. Reassigning one notifies, as for any task. `notify_task_assigned` is redefined from 0019 with that one rule.

**Reason:** Delegating routine work to a house manager is the most common daily need of the target households, and until now only home upkeep could repeat.

## ADR-036 — Quality conventions: readable errors, failed loads, contrast

**Decision** (quality pass, 2026-12-01). An automated audit (axe-core, WCAG 2.1 AA plus best practices) ran over all 11 pages at 390 px and 1280 px as owner, assistant and adviser, with an empty household and with every request failing. It led to three conventions:
- **Errors in plain language.** `GenieSphere.friendlyError()` (`shared/js/gs-client.js`) turns network failures, expired sessions and permission refusals into a sentence a household member can act on. Every page's status line uses it, auth pages included.
- **A failed load never looks frozen.** Loading placeholders carry `data-gs-loading="<text if it fails>"`. A page whose first load fails calls `GS.shell.loadFailed()`, which swaps them and adds **Try again** to the status line.
- **Contrast.** `--gs-muted-2` is now `#646E8C`, which is 4.6:1 on `#F0F4FF` and 5.1:1 on white. It was `#8C96B3` (2.7:1) and used for phone tab labels, pills, group labels and done items.

Also from the pass: the dashboard's quick-status `<aside>` became a labelled group (it was a landmark nested inside `main`). The Home Genie tile no longer promises inventory and warranty dates, which don't exist. `docs/FIRST-WEEK-SCRIPT.md` gives a pilot household a 7-day script.

**Reason:** CLAUDE.md sets a premium quality bar: phone-first, polished, no console errors. A dropped connection or low-contrast text is the first thing a premium customer notices.

## ADR-037 — Bot check on signed-out forms (Cloudflare Turnstile); Genie proposes routines

**Decision (bot check):** GenieSphere's signed-out forms use Cloudflare Turnstile (free, no puzzles for most people, no ad tracking).

- `core/auth/captcha.js` renders the widget only when `GenieSphereConfig.turnstileSiteKey` is set. With no key, it does nothing.
- Forgot password sends the token as `captchaToken`. `gs-password-reset` checks it with Cloudflare's `siteverify` before any account lookup, but only when the Edge Function secret `TURNSTILE_SECRET_KEY` is set. When the secret is missing, it doesn't check.
- Order of enabling: put the site key in `app-config.js` and deploy the site first, then set the secret. If the secret is set first, every reset request is refused.
- Supabase Auth's own captcha switch (Authentication › Attack Protection) stays **off**. It is project-wide, and Voyage Genie, Mail Vault and the posting product share this project and send no token. Sign-in therefore shows no widget: Supabase ignores a token while the switch is off, so the widget would check nothing.
- The code is ready for the switch. Setting `captchaOnSignIn: true` in `app-config.js` makes sign-in render the widget and send `options.captchaToken`. Turn it on together with the switch, once the other apps have moved off this project or send tokens too.
- Until then, sign-in is protected by Supabase Auth's rate limits.

**Decision (Genie routines):** Genie sees the household's active routines in its context, as title, schedule, who and next due. It can propose `routine.add` (title, kind, weekdays, monthDay, assignee).

- The gateway rebuilds each proposal from validated fields:
  - Day names are normalised to 0–6.
  - Monthly days 29–31 become "last day".
  - A proposal whose title matches an existing routine is dropped.
- The browser saves the routine on Approve with `GS.tasks.saveRoutine`, under the person's own RLS. Only owners and adults can add routines; anyone else sees "Only an adult in the household can add routines."
- Undo stops the routine.
- Genie cannot change or stop routines. It points people to Tasks › Routines.

**Not done (HSTS, ADR-024):** `max-age` stays at 1 day. The certificate was issued on or about 2026-11-30. AutoSSL renews a 90-day Let's Encrypt certificate about 30 days before it expires, so the first renewal is due around late January 2027. Raise the value to `31536000` only after that renewal has happened.

**Reason:** Forgot password is the one public form that triggers email, so it is the abuse path that matters. The Supabase switch would break three other live apps.

## ADR-038 — Product definition: a private team of AI assistants (chief of staff, departments, missions)

**Decision:** GenieSphere is *a private team of AI assistants that keeps your homes, family and businesses running. It notices what's due, does the legwork, and only asks you to approve.* Every feature is checked against this sentence.

- **Genie is the chief of staff.** It is the one assistant the person talks to. It knows the household, its members and roles, and everything the departments know.
- **Departments, each with one agent and a narrow job.** An agent sees only its department's data and may propose only that department's actions.

  | Department | Job | Builds on | Status |
  |---|---|---|---|
  | Household | upkeep, routines, chores, groceries, meals | Home, Tasks, Routines, Grocery, Nutrition, Vendors | active |
  | Finance | card credits, renewals, annual fees, bills *due* (reminders only) | Benefits | active (Phase 1) |
  | Business | licenses, insurance, filings, vendor contracts per business | new module | needs owner approval |
  | Investment | dates and documents only (refi windows, policy renewals, adviser to-dos); never advice | folds into Finance/Business | not a department of its own |
  | Leisure | trips and family events | Voyage Genie (separate product) | parked |

  These are the five categories of the legacy GenieSphere (`dashboard/*.html`). Only the idea is kept. Legacy "agents" were a catalogue of single-purpose pages; those pages are reference, not scope. The legacy `medications` data and advice-style investment tools are not carried over.
- **Missions are multi-step errands an agent runs over days.** A mission notices, prepares, reaches out, tracks, compares and closes out. For example, car insurance renewal: a quote packet built from known vehicles and drivers, a request to two or three independent agents, follow-ups, a side-by-side comparison, and the new renewal date filed. Every step that touches the outside world waits for a person's Approve.
- **Approval first.** Agents propose; people approve. Agents never pay, buy, book, sign, give investment, legal, tax or medical advice, or contact anyone without an approved step. Any autonomy ("do small things on its own") is opt-in per agent, limited to reversible in-app actions, and logged in the activity log.
- **For individuals, families and owners alike.** A single person is a household of one. Delegation (adult, assistant/house manager, adviser) uses the existing roles.
- **Not "everything in life".** Breadth is general chatbots' game. GenieSphere wins on depth: it keeps structured household state, notices dates, and follows through. Do not rebuild the legacy catalogue of 730 single-purpose pages.

**Order:**
1. Phase 1: Approvals inbox, plus a morning run by the Household agents (upkeep and chores).
2. Phase 2: specialist agents behind Genie chat, with per-agent autonomy settings.
3. Phase 3: Finance agent, then Business (after approval as a module).
4. Missions start with car insurance renewal once outbound contact is approved.

**Reason:** The research (`docs/RESEARCH-VALIDATION-GENIESPHERE-PRIVATE-001-RESULT.md`) found that general AI assistants already answer questions well. They fail at persistent, structured household state and at follow-through. Segment B, busy owners of several businesses and properties, delegates rather than does. Approval-first keeps privacy and control, which are part of the product.

## ADR-039 — Agents, Phase 1: the Approvals inbox (Upkeep and Chores Genies)

**Decision:** Migration 0025 adds `household_suggestions` and two rule-based Household agents. Owner decisions 2026-12-01:

- **Rules find, AI writes.**
  - The checks are fixed SQL in `gs_agents_run`. They are free, predictable and tested (`tests/db/agents.sql`).
  - AI only words a vendor message, and only when someone taps "Write the message". That goes through gateway task `agent.draft`. The model gets names, the job and the date, never phone numbers, emails or notes. If AI is unavailable, the browser uses a plain template.
- **Owners and adults** see and decide suggestions (RLS read, plus `gs_suggestion_decide`). Assistants and advisers don't see the inbox; they get the tasks once approved.
- **Suggest only.** The agents never change anything. Approving runs the action in the browser with the person's own permissions (`GS.tasks.assign` / `saveRoutine`), then records the decision. The applied action logs itself in the activity log.
- **When they run:**
  - Daily at 10:40 UTC: after `routine-sync`, and before the first morning briefing.
  - Again whenever an owner or adult opens the dashboard.
  - The morning briefing says how many suggestions wait. New suggestions make a briefing worth sending; old ones alone don't.

**The checks:**

- **Upkeep:** an upkeep job (not a renewal) whose vendor has a phone or email is due within 14 days, or up to 30 days overdue. Suggests "Book <vendor>: <job>".
- **Chores:**
  - A task more than a day overdue that nobody has: give it to the person (not an adviser) with the fewest open tasks. At most 3 per run.
  - One person with 6+ tasks this week while another has at least 4 fewer: move the latest-due task, never a routine's or Home's. At most 1 per run.
  - The same manual task done 3+ times in 90 days at a steady rhythm (daily, weekly, every 2 weeks, monthly) with no routine of that name: make it a routine.
- **Limits and lifecycle:**
  - At most 8 pending suggestions per household.
  - Dedupe keys stop a dismissed suggestion from coming back.
  - A pending suggestion closes itself as `resolved` when someone handled it another way, or `expired` when it is out of date or 14 days old.

**Reason:** This is ADR-038's first step. It brings the "notices what's due, does the legwork, only asks you to approve" promise to data the household already keeps. It needs no new outbound contact, and the person still sends the vendor message from their own phone.

## ADR-040 — Edit homes and vehicles; no duplicate names

**Decision:**

- **Edit.** Each home and vehicle card has an Edit button. It opens the add form right under that card, filled in: name, details, and for vehicles personal or business use and who owns it.
  - Kind is fixed. A vehicle doesn't become a home, because its upkeep list depends on its kind.
  - Remove lives in that form. Its confirmation says how many upkeep items go with it.
  - The quiet Remove link in the card footer is gone, because people couldn't find it.
- **No duplicate names.** No two active homes, or two active vehicles, in a household may share a name. Names compare without case, spaces or punctuation (`gs_asset_key`), so "F-150", "f150" and "F 150" are the same.
  - The page warns while the name is typed.
  - The database refuses it (trigger `household_assets_unique_name`, SQLSTATE 23505) on add, rename, kind change or un-remove.
  - The message suggests a distinguishing word, e.g. "F-150 (Lan's)".
  - A home and a vehicle may share a name.
- **Renaming** a home or vehicle renames its open upkeep tasks ("Oil change · F-150").

**Why a trigger and not a unique index:** On 2026-12-02 production already held duplicates (two "Main house", two of one car, each with its own upkeep). A unique index would not build, and deleting either one would lose upkeep history. The trigger checks only new writes, so the old pairs stay editable. The Home page flags them ("You have two of …"), and the owner renames one or removes the extra.

## ADR-041 — Finance Genie: private card-credit suggestions

**Decision:** The third Genie works from Benefits (ADR-027). Because Benefits is owner-private, its suggestions are private too. Migration 0027:

- **`for_user_id`** on `household_suggestions`.
  - A suggestion with it set is visible to, and decided by, only that person, whatever their role. Function: `gs_suggestion_visible`.
  - Without it, a suggestion stays household-wide for owners and adults, as in 0025.
  - A check constraint keeps every finance suggestion private and every other suggestion household-wide.
- **What it finds:** only credits about to expire, using Benefits' own lead times: monthly 5 days, quarterly and half-yearly 15, yearly 30. Renewals stay private bell notifications. Owner decision, 2026-12-03.
- **Where it runs:** in `gs-notify`, from 8 AM Chicago, using the same rules file as the Benefits page (`_shared/benefits-rules.js`). No SQL duplicates the Benefits rules.
  - Each run upserts one suggestion per credit and period (dedupe `credit:<card>:<benefit>:<last day>`).
  - It closes the owner's open ones that are no longer due as `resolved`: used up, or reminders turned off.
  - `gs_agents_run` expires any whose last day has passed.
- **Replaces the bell notification:** the suggestion takes the place of the bell notification for that credit, so there is one place to act. The card owner's own morning briefing still lists it.
- **Buttons:**
  - **I used it:** marks it approved and opens the card in Benefits (`#card-<id>`) to log the amount, which keeps realized-value figures honest.
  - **Remind me in 2 days:** `snoozed_until`; the suggestion stays pending and is hidden until then.
  - **Dismiss:** not using it this time.
- **No household task is ever created,** because it would reveal the card.
- **Counting:**
  - The household Genies' cap of 8 counts only household-wide suggestions.
  - The morning briefing counts household-wide suggestions plus the person's own, and skips snoozed ones.

**Reason:** ADR-038 lists Finance as the next department. The owner-private rule of ADR-027 is part of the product promise ("only you see this"), so the inbox learned per-person visibility rather than bending the rule.

## ADR-042 — Family documents in Home (people as a third kind)

**Decision:** Home tracks the family's documents that expire: passport, driver's license, Global Entry, TSA PreCheck. Migration 0028.

- **A person is a third kind in `household_assets`** (`'person'`), beside homes and vehicles. A document is a renewal item on that person (`home_maintenance_items`), so everything Home already has applies unchanged:
  - a task "Passport · Lan" appears `lead_days` before expiry;
  - the Chores Genie can suggest who takes it, and the morning briefing and weekly summary list it;
  - names are unique per kind (0026), removing a person stops their documents, and the activity log says "person".
- **Only the expiry date is stored.** Never the document number (never-store list). The form asks for the exact date from the document; a document without a date is skipped, not guessed.
- **Lead times are long on purpose:** passport 270 days, because many countries require 6 months' validity and renewal takes weeks; Global Entry 240; TSA PreCheck 180; driver's license 90. `lead_days` now allows up to 300 and `every_days` up to 3650 (10-year passports; 5 for under-16s).
- **A document's term restarts when renewed** (`term_from_renewal`). "Renewed", or completing its task, sets the next expiry to today + term, unlike a plate sticker or policy, which moves on from its old expiry. The row has the date field to correct it from the new document.
- **Places gain "Home insurance renewal"** (yearly, 30 days ahead) in their checklist.
- **No new module and no new Genie.** Documents are household upkeep (ADR-038, Household department). Advisers with the homes toggle (ADR-029) see people and expiry dates, as they see homes and vehicles.

**Reason:** The owner asked for the next build; option 1 (renewals) turned out to be mostly built for vehicles already. What was missing is the people side: an expired passport or license is the classic missed trip in a busy family, and it needs months of notice rather than a week. Reusing the renewal machinery kept it to one small migration and no new service.

## ADR-043 — Insurance Genie: car insurance renewal mission

**Decision:** The first multi-step "mission": shop the car insurance before it renews. Migration 0029, page `/core/agents/mission.html`, helpers `core/agents/missions.js`.

- **Trigger:** daily (pg_cron `missions-run`, 10:42 UTC) and when the dashboard opens, `gs_missions_scan` looks for active vehicle insurance renewals due in 7–45 days. Cars renewing the same day are one policy and one mission. It leaves an Insurance Genie suggestion; nothing starts until an owner or adult taps **Start mission**.
- **Four steps, one record** (`household_missions`, owners and adults only; `data` is the only column the browser may change, and only while active):
  1. **Quote packet:** vehicles, drivers (adults ticked), current insurer, premium and term, coverage, notes.
  2. **Agents:** up to 3 vendors with an email. Genie writes each request through the AI gateway (`agent.draft` with `missionId`), with a plain template if AI isn't available. The user edits it and it opens in **their own Mail** (`mailto:`); GenieSphere never emails a third party. Sent with no quote after 3 days → follow-up draft.
  3. **Compare:** quotes per year, so 6- and 12-month terms line up; lowest marked, saving against the current premium.
  4. **Decide:** switch or keep. `gs_mission_close` moves the renewal items on by the chosen term, so next year's mission starts by itself.
- **Never-store:** license, VIN and policy numbers stay out. The page refuses them, the table refuses any 9+ digit run, and the gateway strips long numbers before the prompt. The request says the agent gets those on a call.
- **Not built:** sending email, reading the inbox for replies, binding or cancelling a policy, any advice on which policy to choose (CLAUDE.md: no concierge, no advice).

**Reason:** The owner picked option 1 and approved drafts sent from their own Mail. A mission is the step from "remind me" to "do the legwork with me" while every outbound message and the final choice stay with the person.

## ADR-044 — Chat-first, step 1: Genie gets Home actions

**Decision:** Genie can now act on Home from chat, not only tasks, routines and groceries. It is step 1 of making chat the main way in, with the pages kept as the record. Owner direction: "can user just chat and geniesphere will help them do or plan?"

- **New proposal types**, all on the existing propose → Approve → Undo cards:
  - `home.asset.add`: a home, vehicle (with year/make/model and business use) or person.
  - `home.item.add`: upkeep from the Home catalog by key, or custom upkeep. Renewals take an expiry date. Documents (passport, license, Global Entry, PreCheck) require the exact expiry date.
  - `home.item.done`: marks upkeep or a renewal done; the next one is scheduled.
  - `vendor.add`: name, trade, company, and phone or email only if the person typed them.
- **Validated on the server** (`cleanGenieAnswer`):
  - known refs only, no duplicate names or upkeep;
  - catalog keys mirror `home-api.js`, and the browser takes titles, terms and lead times from its own catalog;
  - a phone or email the model invented is dropped;
  - anything that looks like a document, VIN or account number is refused (never-store).
- **Approved in the browser** with the person's own permissions: adding to Home is for owners and adults (RLS 0012); assistants can mark upkeep done and add vendors. A renewal for a vehicle proposed in the same reply waits until the vehicle is approved.
- **Genie reads more:** homes, vehicles and people with refs, renewal and document expiry dates, and missions in progress. It still never sees vendor phones, emails or notes from the database.
- **Not in this step:** starting missions from chat (they start from the dashboard), editing or removing Home items, outside channels (SMS/email). Step 2 is a chat box on the dashboard; step 3 (texting Genie) stays VALIDATE FIRST.

**Reason:** Typing "Lan's passport expires April 2, 2031" is faster than three form screens on a phone, and the approve card keeps the person in control. Reusing the existing actions and permissions meant no migration and no new service.

## ADR-045 — Chat or browse: each person picks how GenieSphere opens

**Decision:** Each person chooses whether GenieSphere opens in Genie chat or on the dashboard. Owner direction: "give user option: chat option or traditional way browse the site".

- **Stored per person, per household:** `household_member_prefs.start_view` (0030), `'chat'` or `'browse'`; null means not chosen yet. Same own-row RLS as the setup checklist (0023): nobody sets it for someone else. Read and written only through `GS.household.startView` / `setStartView`.
- **Asked once:** the dashboard shows "How do you want to use GenieSphere?" until the person picks. Picking Chat opens Genie right away.
- **Where it applies:** only the way in. Login (no `?next=`) and the logo go to `/core/dashboard/index.html?start=1`; with `chat` the dashboard replaces itself with `/core/genie/index.html`. The Dashboard nav item and Genie's "Browse the pages" button always open the dashboard, so nobody is locked into chat.
- **Changeable** in Settings → "How GenieSphere opens" (Chat / Browse).
- **Genie page puts the chat first**, above "This week", so chat people land on the conversation, not a task list.
- **Advisers** never see it: they have no Genie and the shell sends them to Tasks.

**Reason:** Some people want to just type; others want to see the lists. One small column and a redirect give both without a second app shell. Kept in the database rather than the browser so the choice follows the person across phone and laptop. The step 2 "Ask Genie" bar on the dashboard was dropped: the floating Genie button already does that job.
