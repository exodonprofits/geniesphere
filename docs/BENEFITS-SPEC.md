# GenieSphere — Benefits & Memberships

**Status:** Proposed feature specification for owner-approved development  
**Repository:** `exodonprofits/geniesphere`  
**Product area:** Personal Finance  
**Initial users:** Founder and household  
**Principle:** Build the Skeleton, Not the Empire.

## 1. Mission

Build a private-first module that helps users discover, track and use benefits they already pay for. Start with American Express Platinum (US personal, subject to owner confirmation) and Chase United Club Business. Do not build a separate app, authentication system, banking platform or chatbot.

The owner should be able to answer: What benefits remain? What expires soon? What have I actually saved? Is this card worth renewing? Which existing benefit could help with my next trip?

## 2. Instructions to Claude Code

Read `CLAUDE.md`, `README.md`, `docs/ARCHITECTURE.md`, `docs/ACTIVE-PAGES.md`, `docs/MIGRATION-PLAN.md`, and `docs/DECISIONS.md` before coding. Inspect the latest branch and working tree. Preserve unrelated changes. Existing instructions restrict active modules to Nutrition, Grocery and Home; this document proposes an exception only for Benefits. Confirm owner approval before activating it or changing the module roadmap. Do not treat this specification alone as permission to deploy.

### Step 0 — Read-only discovery and approval gate

- Search tracked files and archived paths for credit card, perks, rewards, membership, subscription, Amex, United, and related schema names. ADR-009 references legacy credit card pages; their actual implementation has not yet been located.
- Identify existing routes, tables, data ownership, dependencies, reusable rules and whether legacy files exist only on the server. Do not edit archives or copy live secrets. Do not assume legacy data is in the canonical database.
- Inspect the current shell, task/notification services, household permissions, AI gateway, deployment packaging, migration conventions and tests.
- Report exact files found, gaps, proposed minimal diff, privacy implications, migration and rollback plan, and acceptance tests. Stop for owner approval before implementation. If legacy code is unavailable, state that and propose a clean module rather than inventing its behavior.

## 3. Scope

### Phase 1 — MVP

- Private card inventory with nickname, issuer, product variant, personal/business label, optional business name, actual annual fee, optional renewal date and currency (USD initially).
- Versioned benefit catalog for the two initial products; manual custom benefit support.
- Enrollment status, eligibility notes, official source links, last verified date and applicable benefit periods.
- Manual redemption and reversal, remaining allowance, expiry and history.
- Annual fee versus realized value; upcoming expiration and renewal reminders.
- Responsive module page, linked from a Finance tile or dashboard entry without expanding the existing phone bottom navigation unnecessarily.
- Explicit household sharing, only if existing permission model can enforce it safely. Otherwise keep MVP owner-private.

### Phase 2 — After MVP validation

Airline/hotel loyalty and membership records, Global Entry/CLEAR renewal tracking, subscription renewal tracking, manually entered eligible spending and PQP milestones, and read-only Genie benefit recommendations. No credential collection.

### Phase 3 — Future approval

VoyageGenie adapter for trip-specific benefit recommendations, lounge and guest eligibility, hotel credit opportunities, baggage and travel protection guidance. Share only the minimum authorized data through explicit interfaces; no direct cross-app table access.

### Explicit exclusions

Bank/brokerage aggregation, account scraping, bill pay, investment/legal advice, automatic purchases or enrollment, full card numbers, CVVs, bank logins, statement uploads, public SaaS onboarding, and new standalone brands. No external account connections or automatic transaction import in this scope.

## 4. Architecture

Proposed paths (adapt to repository conventions after discovery):

```text
modules/benefits/
  index.html
  benefits-api.js
  benefits.js
  benefits-rules.js
supabase/migrations/<next>_benefits.sql
docs/BENEFITS-SPEC.md
tests/<existing convention>
```

Use `shared/js/app-config.js` → `shared/js/gs-client.js` → `shared/js/gs-auth.js`. Never instantiate a second client. Use `shared/components/gs-shell.js`, `shared/css/app.css`, existing auth guards and household context. Follow current premium navy/blue-violet design tokens and mobile-first patterns. Keep domain rules in the module, not Core. Any AI feature must use `core/ai/ai-gateway.js` and the existing server-side allowlist; no provider keys in the browser.

Reuse `core/tasks/tasks.js`, `core/notifications/notifications.js`, `gs-notify` and the existing scheduler where safe. Inspect their authorization and visibility before integration: existing household-wide tasks may expose private card information. Never put private details into household tasks, notifications, digests or Genie context. If private reminders cannot be supported safely, show in-module reminders first and propose a minimal shared-service extension separately.

## 5. Data model (logical proposal)

Use UUIDs, timestamps, foreign keys, constraints and indexes consistent with existing migrations. Inspect existing names before choosing final names. Store money in integer cents with currency; no floating-point monetary arithmetic.

| Entity | Key fields / purpose |
|---|---|
| `benefits_card_catalog` | issuer, product key, country, variant, display name, active status |
| `benefits_catalog_versions` | card product, stable benefit key, version, effective from/to, cap, currency, cadence, eligibility, enrollment requirement, source URL, verified date, terms summary |
| `benefits_user_cards` | owner user ID, optional household context, catalog product, nickname, personal/business, business label, annual fee, renewal date, opened date if known, archived status |
| `benefits_card_shares` | card ID, authorized member ID, permission (read/edit), granted by; optional if safe MVP sharing is approved |
| `benefits_enrollments` | user card, stable benefit key, enrollment state, enrollment date |
| `benefits_periods` | card, benefit version, period start/end exclusive, allowance snapshot, eligibility state; unique period identity |
| `benefits_usage` | period ID, date, credited amount, realized value, status, note, reversal reference, created by, idempotency key |
| `benefits_reminder_log` | period/card, recipient, reminder type, scheduled date, delivery state, unique deduplication key |

Catalog read access may be shared among authenticated users; writes must be privileged and server-controlled. User records must be owner-private by default. Household membership alone does not grant access. RLS must cover SELECT, INSERT, UPDATE and DELETE, including child records, RPCs and any server functions. Prevent changing ownership via updates. Revoke access immediately on sharing removal or household departure. Test with distinct users, households and roles. Do not expose private records through AI, logs, aggregate dashboards or service-role jobs. Keep secrets server-side. Do not modify production data during discovery.

## 6. Benefit catalog and verification

Initial products:

- American Express Platinum Card, US consumer version (confirm not Business Platinum).
- Chase United Club Business Card, US version (confirm exact product and account-specific terms).

Candidate benefits to verify, not authoritative seed values:

| Amex Platinum | United Club Business |
|---|---|
| Uber Cash / Uber One | United Club membership and guest rules |
| Digital entertainment | Rideshare credits |
| Hotel credits | Instacart benefits |
| Airline incidental credits | Hotel and rental car benefits |
| Resy / lululemon | FareLock and other eligible travel credits |
| Walmart+ / CLEAR+ | Checked bags and Premier Access |
| Lounge and hotel status | PQP and spending milestones |

Use official issuer product pages and detailed benefit terms. Starting references:
- https://www.americanexpress.com/us/credit-cards/card/platinum/
- https://creditcards.chase.com/business-credit-cards/united/united-club-business
- https://www.united.com/

Verify caps, cadence, activation, eligibility, qualifying payment method, merchant restrictions, guest limits, effective dates and expiration. Do not seed guessed dollar amounts or assume the advertised fee equals the user's fee. If a term cannot be verified, label it unverified and require manual confirmation; exclude it from actionable recommendations and guaranteed savings totals. Preserve historical versions and account-specific overrides. Never silently rewrite past allowances. Catalog changes require review, not automatic AI publication.

## 7. Deterministic benefit engine

Support calendar month, quarter, half-year, calendar year, card anniversary, one-time, per-trip and non-monetary membership benefits. Use explicit period start and exclusive end, issuer-defined timezone where known, and date-only arithmetic for calendar boundaries. Do not use 30-day approximations for months. Unknown anniversary dates must show setup required rather than guessing. Handle leap years and short months with an explicit documented anniversary rule consistent with issuer terms.

- Remaining allowance = max(0, allowance minus confirmed qualifying redemptions plus valid reversals). Pending credits are shown separately and do not count as confirmed savings.
- Support partial redemptions, refunds/reversals, late-posting credits and issuer-specific transaction-versus-posting-date rules. Flag ambiguous attribution for review.
- Expired unused credits do not roll over unless terms explicitly permit it. Create periods idempotently; retain all history. Never reset by deleting usage.
- Prevent duplicate redemption submissions; validate amount and period ownership server-side. Reject or flag over-cap entries; do not silently truncate.
- Track advertised value, confirmed credits and user-estimated actual savings separately. Lounge visits and free bags may have optional user-assigned realized value, default zero. Avoid double counting credits and underlying purchases or overlapping benefits.
- Net realized value = confirmed actual savings minus actual annual fees for a clearly labeled reporting window. Calendar-year and card-membership-year reports must not be mixed. If fee or period is unknown, mark net value incomplete.
- Spending milestones in Phase 2 use manually entered eligible net spending and issuer-specific qualification rules, caps and effective dates. Do not equate card spend with Premier status or guarantee eligibility.

## 8. UX and workflow

Dashboard: annual fees, confirmed savings, net value, remaining verified credits, expiring soon, upcoming renewals, and card tiles. Show incomplete/unverified states and avoid misleading totals across different periods. Provide filters by card, period, personal/business and status.

Card detail: benefit groups by cadence, enrollment status, cap/used/remaining, exact expiry, official terms, last verification, and Log usage action. Allow edit/reversal with history. Non-monetary perks display eligibility and usage, not fabricated dollar values.

Add card: select catalog product, confirm variant, enter actual fee and renewal date (optional), select personal/business, review benefits and enrollment. No sensitive card identifiers required. Custom cards and benefits may be entered manually.

Mobile: accessible labels, keyboard support, readable contrast, touch targets, loading/empty/error states, no horizontal overflow. Follow the existing shell; do not add a second navigation system.

## 9. Reminders and Genie integration

Default reminder proposals: monthly 5 days before expiry; quarterly 15 days; semiannual 15 days; annual 30 days; card renewal 30 days. Allow opt-out and configurable timing. Suppress fully used, ineligible, archived or disabled benefits. Unknown enrollment/expiry should prompt setup, not claim a credit will expire. Deduplicate by recipient, period and reminder type; retries must not duplicate notifications. Respect user timezone, preferences and privacy. Reuse existing scheduling only after checking its behavior.

Phase 2 Genie: read-only authorized summary of expiring benefits, renewal reviews and relevant card suggestions. Use deterministic calculations before AI narration. Return source links and caveats. No financial advice, guaranteed savings or automatic spending. Any future mutation requires explicit user approval using existing proposal patterns.

## 10. Acceptance tests

- Existing Nutrition, Grocery, Home, dashboard, tasks, notifications and login continue to work.
- Add both cards and a custom benefit; unknown fee/renewal remains visibly unknown.
- Monthly $15 test allowance with $5 confirmed usage leaves $10; pending $4 does not reduce confirmed balance; reversing $5 restores $15. These are synthetic fixtures, not issuer terms.
- December-to-January, quarter, half-year, anniversary, leap-year and short-month transitions retain history and create exactly one new period.
- Duplicate submission, scheduler retries, refunds and benefit version changes behave correctly.
- Expired benefits do not roll over by default; archived cards stop future reminders but retain history.
- Unknown terms cannot appear as guaranteed value; no double counting; net value uses the correct reporting period.
- Unauthorized user, different household, unshared spouse and assistant cannot read/write private card records or infer them from reminders/AI; approved sharing and revocation work if implemented.
- No secrets, full card numbers or bank credentials in schema, logs, fixtures or browser storage.
- Mobile and desktop smoke tests pass; no console errors; canonical shell and auth used.

## 11. Delivery sequence and definition of done

1. Discovery report and owner approval (no changes before approval).
2. Create a scoped feature branch, e.g. `feature/benefits-mvp`, following repository workflow.
3. Implement reviewed additive migration, RLS and deterministic rules with tests in a safe non-production environment.
4. Implement module UI and manual tracking, then private-safe reminders and dashboard entry.
5. Run regression and security tests; report exact commands and results, including anything not run.
6. Update `docs/ACTIVE-PAGES.md`, `docs/DECISIONS.md`, and approved module list/roadmap only as authorized. Follow cache-busting conventions and verify packaging.
7. Provide diff summary, screenshots if available, migration instructions, rollback/disable plan and remaining limitations. Do not merge, deploy, run production migrations or change live data without explicit approval.

Prefer additive rollback: disable module entry and reminder generation, preserve user data, and revert application changes. Do not drop tables containing user records without explicit approval and backup.

## 12. Owner validation

Use the MVP with the two actual cards for at least one monthly cycle. Evaluate setup time, accuracy of benefit periods, missed credits, reminder usefulness, manual tracking burden and actual savings. Expand only when the module proves useful and does not destabilize the household alpha.

## 13. First response expected from Claude Code

Return a read-only discovery report with existing legacy credit card files, current architecture fit, proposed MVP scope, exact files to change, schema/RLS plan, official benefit verification gaps, test plan, and open decisions. Ask for approval before writing code. Keep the implementation small and do not build Phase 2 or 3 prematurely.
