// supabase/functions/gs-notify/index.ts
//
// GenieSphere notification emails (ADR-019, migration 0010).
//
// Two callers:
//   * pg_cron every 5 minutes: POST { mode: "cron" } with header x-cron-secret
//     (a random secret kept in Vault, checked by gs_notify_cron_ok). Emails
//     pending "assigned to you" notifications, and on Sunday from 5 PM
//     Chicago time sends each member's weekly summary (once per week).
//   * A signed-in member, from the Notifications page:
//     POST { action: "test_digest", householdId } emails them this week's
//     summary now (at most every 10 minutes). Doubles as an email check.
//
// Once a day from 8 AM Chicago time it also adds each Benefits card owner's
// own in-app reminders (credits ending soon, renewals) as notifications for
// that owner only (ADR-027 addendum). Never emailed; nobody else sees them.
//
// From 6 to 9 AM Chicago time it sends each member who switched it on their
// morning briefing (ADR-032, migration 0022) in the hour they chose, once a
// day: overdue and due today, tonight's dinner, the grocery count and, in the
// card owner's own email only, their Benefits reminders. Nothing due, no email.
// A member can also POST { action: "test_briefing", householdId } to get
// today's briefing now (same 10-minute limit as the summary test).
//
// Emails respect notification_prefs (missing row = on; the briefing is off
// unless switched on). The weekly summary
// covers tasks overdue or due in the next 7 days that are assigned to the
// member or to nobody; with nothing to report, Sunday sends nothing.
//
// Project: GenieSphere (nxgtefbqizvihwikqnaw). Secrets: SUPABASE_URL,
// SUPABASE_SERVICE_ROLE_KEY (auto-provided); RESEND_API_KEY, FROM_EMAIL (see
// _shared/email.ts); SITE_URL optional (default https://geniesphere.com).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { assignedEmail, briefingEmail, digestEmail, sendEmail, siteUrlFrom, type DigestTask } from "../_shared/email.ts";
// Same rules file as the Benefits page (identical copy, checked by a unit test).
import "../_shared/benefits-rules.js";
// Morning briefing rules (ADR-032), unit-tested in tests/unit/briefing.test.js.
import "../_shared/briefing.js";
// deno-lint-ignore no-explicit-any
const BR: any = (globalThis as any).GenieSphere.benefitsRules;
// deno-lint-ignore no-explicit-any
const BF: any = (globalThis as any).GenieSphere.briefing;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const SOURCES: Record<string, string> = { home: "Home Genie", nutrition: "Nutrition", grocery: "Grocery" };
const DAY = 864e5;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS } });
}

// Today's date, weekday and hour in Chicago.
function chicagoNow(at = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", hour12: false,
  }).formatToParts(at).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday as string, hour: Number(parts.hour) % 24 };
}
function addDays(day: string, n: number): string {
  return new Date(Date.parse(day + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
}
function dueLabel(dueDay: string, today: string): string {
  const diff = Math.round((Date.parse(dueDay) - Date.parse(today)) / DAY);
  if (diff < -1) return `${-diff} days overdue`;
  if (diff === -1) return "Due yesterday";
  if (diff === 0) return "Due today";
  if (diff === 1) return "Due tomorrow";
  return "Due " + new Date(dueDay + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

type Admin = ReturnType<typeof createClient>;
interface Member { household_id: string; user_id: string; email: string | null; display_name: string | null; role?: string; access_until?: string | null }

async function memberEmail(admin: Admin, m: Member): Promise<string | null> {
  if (m.email) return m.email;
  const { data } = await admin.auth.admin.getUserById(m.user_id);
  return data?.user?.email || null;
}

async function prefs(admin: Admin, householdId: string, userId: string) {
  const { data } = await admin.from("notification_prefs").select("weekly_digest, assigned_email")
    .eq("household_id", householdId).eq("user_id", userId).maybeSingle();
  return { weekly: data ? data.weekly_digest !== false : true, assigned: data ? data.assigned_email !== false : true };
}

// An adviser whose end date has passed (ADR-029) gets nothing.
function accessEnded(m: Member, today: string): boolean {
  return m.role === "adviser" && !!m.access_until && m.access_until < today;
}

// One member's summary: overdue and due within 7 days, theirs or nobody's.
// Advisers (ADR-029) only ever see tasks assigned to them.
async function digestFor(admin: Admin, m: Member, members: Member[], today: string) {
  let q = admin.from("household_tasks")
    .select("title, due_at, assigned_to, source_module")
    .eq("household_id", m.household_id).is("completed_at", null).not("due_at", "is", null);
  q = m.role === "adviser" ? q.eq("assigned_to", m.user_id) : q.or(`assigned_to.is.null,assigned_to.eq.${m.user_id}`);
  const { data, error } = await q.order("due_at", { ascending: true }).limit(200);
  if (error) throw new Error(error.message);
  const horizon = addDays(today, 7);
  const overdue: DigestTask[] = [], week: DigestTask[] = [];
  for (const t of data || []) {
    const dueDay = String(t.due_at).slice(0, 10);
    if (dueDay > horizon) continue;
    const who = t.assigned_to === m.user_id ? "You" : t.assigned_to ? (() => { const x = members.find((y) => y.user_id === t.assigned_to); return x ? (x.display_name || (x.email || "").split("@")[0] || null) : null; })() : "Anyone";
    const row = { title: t.title as string, due: dueLabel(dueDay, today), who, source: SOURCES[t.source_module as string] || null };
    (dueDay < today ? overdue : week).push(row);
  }
  return { overdue, week };
}

async function householdName(admin: Admin, id: string): Promise<string> {
  const { data } = await admin.from("households").select("name").eq("id", id).maybeSingle();
  return (data?.name as string) || "Your household";
}

function links(siteUrl: string) {
  return { tasks: `${siteUrl}/core/tasks/index.html`, prefs: `${siteUrl}/core/notifications/index.html#email` };
}

async function sendPending(admin: Admin, siteUrl: string) {
  const counts = { sent: 0, skipped: 0, failed: 0 };
  const dayAgo = new Date(Date.now() - DAY).toISOString();
  // Anything left pending for a day is stale: don't email it any more.
  await admin.from("household_notifications").update({ email_status: "skipped" }).eq("email_status", "pending").lt("created_at", dayAgo);
  const { data: pending } = await admin.from("household_notifications").select("id")
    .eq("email_status", "pending").order("created_at", { ascending: true }).limit(50);
  for (const p of pending || []) {
    const { data: n } = await admin.from("household_notifications").update({ email_status: "sending" })
      .eq("id", p.id).eq("email_status", "pending").select("id, household_id, user_id, kind, title, body, ref").maybeSingle();
    if (!n) continue;
    let status = "skipped";
    try {
      const taskId = String(n.ref || "").startsWith("assign:") ? String(n.ref).slice(7) : null;
      const { data: task } = taskId
        ? await admin.from("household_tasks").select("assigned_to, completed_at").eq("id", taskId).maybeSingle()
        : { data: null };
      const stillTheirs = n.kind === "task_assigned" && task && !task.completed_at && task.assigned_to === n.user_id;
      if (stillTheirs && (await prefs(admin, n.household_id, n.user_id)).assigned) {
        const { data: m } = await admin.from("household_members").select("household_id, user_id, email, display_name, role, access_until")
          .eq("household_id", n.household_id).eq("user_id", n.user_id).maybeSingle();
        const to = m ? await memberEmail(admin, m as Member) : null;
        if (to) {
          const l = links(siteUrl);
          const sent = await sendEmail(to, assignedEmail({
            title: n.title, due: n.body, householdName: await householdName(admin, n.household_id),
            link: l.tasks, prefsLink: l.prefs, email: to, siteUrl,
          }));
          status = sent.sent ? "sent" : "failed";
        }
      }
    } catch (e) {
      console.error("[gs-notify] pending:", String(e).slice(0, 300));
      status = "failed";
    }
    await admin.from("household_notifications").update({ email_status: status }).eq("id", n.id);
    counts[status as keyof typeof counts]++;
  }
  return counts;
}

async function sendDigests(admin: Admin, siteUrl: string, today: string) {
  const counts = { members: 0, emailed: 0, empty: 0, failed: 0 };
  const { data: all } = await admin.from("household_members").select("household_id, user_id, email, display_name, role, access_until").limit(1000);
  const members = (all || []) as Member[];
  for (const m of members) {
    const { data: claimed } = await admin.rpc("gs_notify_claim_digest", { p_household: m.household_id, p_user: m.user_id, p_day: today });
    if (!claimed) continue;
    if (accessEnded(m, today)) continue;
    counts.members++;
    try {
      const housemates = members.filter((x) => x.household_id === m.household_id);
      const d = await digestFor(admin, m, housemates, today);
      if (!d.overdue.length && !d.week.length) { counts.empty++; continue; }
      const want = (await prefs(admin, m.household_id, m.user_id)).weekly;
      const title = `This week: ${d.overdue.length ? d.overdue.length + " overdue, " : ""}${d.week.length} due`;
      const { data: note } = await admin.from("household_notifications").insert({
        household_id: m.household_id, user_id: m.user_id, source_module: "tasks", kind: "digest",
        title, body: [...d.overdue, ...d.week].slice(0, 3).map((t) => t.title).join(" · ").slice(0, 400),
        link: "/core/tasks/index.html", ref: `digest:${today}`, email_status: want ? "sending" : "skipped",
      }).select("id").maybeSingle();
      if (!want) continue;
      const to = await memberEmail(admin, m);
      if (!to) continue;
      const l = links(siteUrl);
      const sent = await sendEmail(to, digestEmail({
        name: m.display_name, householdName: await householdName(admin, m.household_id), overdue: d.overdue, week: d.week, onlyYours: m.role === "adviser",
        link: l.tasks, prefsLink: l.prefs, email: to, siteUrl,
      }));
      if (note) await admin.from("household_notifications").update({ email_status: sent.sent ? "sent" : "failed" }).eq("id", note.id);
      if (sent.sent) counts.emailed++; else counts.failed++;
    } catch (e) {
      console.error("[gs-notify] digest:", String(e).slice(0, 300));
      counts.failed++;
    }
  }
  return counts;
}

const CARD_COLS = "id, owner_user_id, household_id, product_id, nickname, renewal_date, opened_on, archived_at";
const VERSION_COLS = "id, product_id, benefit_key, version, effective_from, effective_to, title, kind, cap_cents, cadence, enrollment_required, eligibility, verification";

// One owner's "expiring" and "renewal" reminders for today, by the same rules
// as the Benefits page. `mine` are that owner's active cards.
// deno-lint-ignore no-explicit-any
async function benefitsDue(admin: Admin, mine: any[], versions: any[], today: string) {
  if (!mine.length) return [];
  const ids = mine.map((c) => c.id);
  const [rows, enrollments, periods] = await Promise.all([
    admin.from("benefits_card_benefits").select("id, card_id, benefit_key, catalog_version_id, title, kind, cap_cents, cadence, active").in("card_id", ids),
    admin.from("benefits_enrollments").select("card_id, benefit_key, state, reminders_off").in("card_id", ids),
    admin.from("benefits_periods").select("id, card_id, benefit_key, period_start, period_end, allowance_cents, eligibility").in("card_id", ids),
  ]);
  const periodIds = (periods.data || []).map((p) => p.id);
  const usage = periodIds.length
    ? await admin.from("benefits_usage").select("id, period_id, entry, reversal_of, credited_cents, status").in("period_id", periodIds)
    : { data: [] };
  const data = { versions, rows: rows.data || [], enrollments: enrollments.data || [], periods: periods.data || [], usage: usage.data || [] };
  return BR.reminders(BR.reminderItems(data, mine, today), mine, today)
    .filter((r: { type: string }) => r.type === "expiring" || r.type === "renewal");
}

// Benefits reminders (ADR-027 addendum, ADR-041). Each owner's cards are read
// with the service role, but every row written carries that owner's user_id,
// and RLS shows it only to them.
//   * a credit about to expire becomes a private Finance Genie suggestion in
//     the owner's Approvals inbox (household_suggestions.for_user_id): "I used
//     it", "Remind me in 2 days" or "Dismiss". Once it's no longer due (used up,
//     or the reminder turned off), its pending suggestion closes as resolved;
//   * a renewal stays a private bell notification.
// "Set up" prompts stay on the Benefits page. Dedupe keys and refs make each
// reminder one row forever, so repeated runs add nothing.
async function benefitReminders(admin: Admin, today: string) {
  const counts = { owners: 0, added: 0, suggested: 0, resolved: 0, failed: 0 };
  const { data: cards, error } = await admin.from("benefits_user_cards")
    .select(CARD_COLS).is("archived_at", null).limit(2000);
  if (error) throw new Error(error.message);
  if (!cards || !cards.length) return counts;
  const owners = [...new Set(cards.map((c) => c.owner_user_id as string))];
  const { data: versions } = await admin.from("benefits_catalog_versions").select(VERSION_COLS);
  for (const owner of owners) {
    try {
      const mine = cards.filter((c) => c.owner_user_id === owner);
      const due = await benefitsDue(admin, mine, versions || [], today);
      const creditKey = (r: { card: string; key: string; due: string }) => {
        const card = mine.find((c) => c.nickname === r.card);
        return `credit:${card ? card.id : r.card}:${r.key}:${r.due}`;
      };
      // Close this owner's open credit suggestions that are no longer due.
      const stillDue = new Set(due.filter((r: { type: string }) => r.type === "expiring").map(creditKey));
      const { data: open } = await admin.from("household_suggestions").select("id, dedupe_key")
        .eq("for_user_id", owner).eq("kind", "finance.credit_expiring").eq("status", "pending");
      const gone = (open || []).filter((x) => !stillDue.has(x.dedupe_key)).map((x) => x.id);
      if (gone.length) {
        await admin.from("household_suggestions").update({ status: "resolved", decided_at: new Date().toISOString() }).in("id", gone);
        counts.resolved += gone.length;
      }
      if (!due.length) continue;
      counts.owners++;
      // A household is required on a notification; the owner's own membership.
      const { data: m } = await admin.from("household_members").select("household_id").eq("user_id", owner).limit(1).maybeSingle();
      for (const r of due) {
        const card = mine.find((c) => c.nickname === r.card);
        const household = (card && card.household_id) || (m && m.household_id);
        if (!household) continue;
        const when = new Date(r.due + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
        if (r.type === "expiring") {
          // Finance Genie (ADR-041): a private suggestion instead of a bell notification.
          const { error: se } = await admin.from("household_suggestions").upsert({
            household_id: household, for_user_id: owner, agent: "finance", kind: "finance.credit_expiring",
            dedupe_key: creditKey(r),
            title: `Use ${BR.formatMoney(r.remaining)} of ${r.title} on ${r.card}`.slice(0, 200),
            detail: `${r.daysLeft === 0 ? "Ends today" : r.daysLeft === 1 ? "Ends tomorrow" : "Ends in " + r.daysLeft + " days"} (last day ${when}).`,
            payload: { cardId: card ? card.id : null, benefitKey: r.key, lastDay: r.due, remainingCents: r.remaining },
          }, { onConflict: "household_id,dedupe_key", ignoreDuplicates: true });
          if (se) { counts.failed++; console.error("[gs-notify] finance suggestion:", se.message.slice(0, 200)); }
          else counts.suggested++;
          continue;
        }
        const note = r.type === "expiring"
          ? { title: `${r.title} ends ${r.daysLeft === 0 ? "today" : r.daysLeft === 1 ? "tomorrow" : "in " + r.daysLeft + " days"}`,
              body: `${BR.formatMoney(r.remaining)} left on ${r.card}. Last day ${when}.`,
              ref: `benefits:${card ? card.id : r.card}:${r.key}:${r.due}` }
          : { title: `${r.card} renews ${when}`, body: "Worth keeping? Compare what you saved with the annual fee.",
              ref: `benefits:renewal:${card ? card.id : r.card}:${r.due}` };
        const { error: e } = await admin.from("household_notifications").insert({
          household_id: household, user_id: owner, source_module: "benefits", kind: "benefit_reminder",
          title: note.title.slice(0, 120), body: note.body.slice(0, 400), link: "/modules/benefits/index.html",
          ref: note.ref, email_status: "skipped",
        });
        if (!e) counts.added++;
        else if (e.code !== "23505") { counts.failed++; console.error("[gs-notify] benefits:", e.message.slice(0, 200)); }
      }
    } catch (e) {
      counts.failed++;
      console.error("[gs-notify] benefits:", String(e).slice(0, 300));
    }
  }
  return counts;
}

// ── Morning briefing (ADR-032) ─────────────────────────────────────
// One member's briefing for today, from the shared rules in _shared/briefing.js.
async function briefingFor(admin: Admin, m: Member, members: Member[], today: string) {
  const adviser = m.role === "adviser";
  let q = admin.from("household_tasks").select("title, due_at, assigned_to, completed_at, source_module")
    .eq("household_id", m.household_id).is("completed_at", null).not("due_at", "is", null).lte("due_at", today + "T23:59:59Z");
  q = adviser ? q.eq("assigned_to", m.user_id) : q.or(`assigned_to.is.null,assigned_to.eq.${m.user_id}`);
  const tasks = await q.order("due_at", { ascending: true }).limit(200);
  if (tasks.error) throw new Error(tasks.error.message);
  let dinner: string | null = null, grocery = 0;
  // deno-lint-ignore no-explicit-any
  let benefits: any[] = [];
  if (!adviser) {
    const [plan, lists] = await Promise.all([
      admin.from("household_meal_plans").select("plan").eq("household_id", m.household_id).eq("week_start", BF.mondayOf(today)).maybeSingle(),
      admin.from("shopping_lists").select("id").eq("household_id", m.household_id).is("archived_at", null),
    ]);
    dinner = BF.dinnerFrom(plan.data?.plan, today);
    const listIds = (lists.data || []).map((l) => l.id);
    if (listIds.length) {
      const { count } = await admin.from("shopping_items").select("id", { count: "exact", head: true })
        .in("shopping_list_id", listIds).eq("checked", false);
      grocery = count || 0;
    }
    // The owner's own Benefits reminders, for cards of this household (or none).
    const { data: cards } = await admin.from("benefits_user_cards").select(CARD_COLS)
      .eq("owner_user_id", m.user_id).is("archived_at", null).limit(50);
    const mine = (cards || []).filter((c) => !c.household_id || c.household_id === m.household_id);
    if (mine.length) {
      const { data: versions } = await admin.from("benefits_catalog_versions").select(VERSION_COLS);
      benefits = await benefitsDue(admin, mine, versions || [], today);
    }
  }
  // Approvals inbox (ADR-039): owners and adults. "New" = left by a run since
  // yesterday's briefing (the morning run is at 10:40 UTC).
  const suggestions = { total: 0, fresh: 0 };
  if (m.role === "owner" || m.role === "adult") {
    const since = new Date(Date.now() - 20 * 3600e3).toISOString();
    const nowIso = new Date().toISOString();
    // Household-wide ones and this person's own private ones (0027), not snoozed.
    const mine = () => admin.from("household_suggestions").select("id", { count: "exact", head: true })
      .eq("household_id", m.household_id).eq("status", "pending")
      .or(`for_user_id.is.null,for_user_id.eq.${m.user_id}`).or(`snoozed_until.is.null,snoozed_until.lt.${nowIso}`);
    const [all, fresh] = await Promise.all([mine(), mine().gte("created_at", since)]);
    suggestions.total = all.count || 0;
    suggestions.fresh = fresh.count || 0;
  }
  return BF.build({ member: m, members, tasks: tasks.data || [], today, dinner, grocery, benefits, suggestions, money: BR.formatMoney });
}

function dayLabel(day: string): string {
  return new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
}

async function sendBriefing(admin: Admin, siteUrl: string, m: Member, to: string, today: string, force: boolean) {
  const { data: housemates } = await admin.from("household_members").select("household_id, user_id, email, display_name, role, access_until").eq("household_id", m.household_id);
  const b = await briefingFor(admin, m, (housemates || []) as Member[], today);
  if (b.quiet && !force) return { sent: false, quiet: true, b };
  const sent = await sendEmail(to, briefingEmail({
    name: m.display_name, householdName: await householdName(admin, m.household_id), dateLabel: dayLabel(today), b,
    link: `${siteUrl}/core/dashboard/index.html`, prefsLink: `${siteUrl}/core/notifications/index.html#email`, email: to, siteUrl,
  }));
  return { sent: sent.sent, quiet: b.quiet, b, via: sent.via, reason: sent.reason };
}

// Everyone who asked for this hour (Chicago), once a day.
async function sendBriefings(admin: Admin, siteUrl: string, today: string, hour: number) {
  const counts = { members: 0, emailed: 0, quiet: 0, failed: 0 };
  const { data: wanted } = await admin.from("notification_prefs").select("household_id, user_id")
    .eq("daily_briefing", true).eq("briefing_hour", hour).or(`last_briefing_on.is.null,last_briefing_on.neq.${today}`).limit(1000);
  for (const p of wanted || []) {
    const { data: claimed } = await admin.rpc("gs_notify_claim_briefing", { p_household: p.household_id, p_user: p.user_id, p_day: today });
    if (!claimed) continue;
    try {
      const { data: m } = await admin.from("household_members").select("household_id, user_id, email, display_name, role, access_until")
        .eq("household_id", p.household_id).eq("user_id", p.user_id).maybeSingle();
      if (!m || accessEnded(m as Member, today)) continue;
      counts.members++;
      const to = await memberEmail(admin, m as Member);
      if (!to) continue;
      const r = await sendBriefing(admin, siteUrl, m as Member, to, today, false);
      if (r.quiet) counts.quiet++; else if (r.sent) counts.emailed++; else counts.failed++;
    } catch (e) {
      console.error("[gs-notify] briefing:", String(e).slice(0, 300));
      counts.failed++;
    }
  }
  return counts;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  let body: { mode?: unknown; action?: unknown; householdId?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, error: "Invalid request." }, 400); }

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const now = chicagoNow();

  // Scheduled run.
  const cronSecret = req.headers.get("x-cron-secret");
  if (cronSecret) {
    const { data: ok } = await admin.rpc("gs_notify_cron_ok", { p_secret: cronSecret });
    if (!ok) return json({ ok: false, error: "Forbidden" }, 403);
    const siteUrl = Deno.env.get("SITE_URL") || "https://geniesphere.com";
    const pending = await sendPending(admin, siteUrl);
    const digests = now.weekday === "Sun" && now.hour >= 17 ? await sendDigests(admin, siteUrl, now.day) : null;
    let briefings = null;
    if (now.hour >= 6 && now.hour <= 9) {
      try { briefings = await sendBriefings(admin, siteUrl, now.day, now.hour); }
      catch (e) { console.error("[gs-notify] briefings:", String(e).slice(0, 300)); }
    }
    // 8 AM hour, Chicago: the refs make repeats within the hour no-ops.
    let benefits = null;
    if (now.hour === 8) {
      try { benefits = await benefitReminders(admin, now.day); }
      catch (e) { console.error("[gs-notify] benefits:", String(e).slice(0, 300)); }
    }
    if (pending.sent || pending.failed || pending.skipped || digests || (benefits && (benefits.added || benefits.suggested || benefits.resolved || benefits.failed)) ||
        (briefings && (briefings.members || briefings.failed))) {
      console.log("[gs-notify] cron", JSON.stringify({ pending, digests, benefits, briefings }));
    }
    return json({ ok: true, pending, digests, benefits, briefings });
  }

  // A member asks for this week's summary, or today's briefing, now.
  if ((body.action !== "test_digest" && body.action !== "test_briefing") || typeof body.householdId !== "string") return json({ ok: false, error: "Unknown request." }, 400);
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: auth } = await admin.auth.getUser(token);
  const user = auth?.user;
  if (!user) return json({ ok: false, error: "Sign in again." }, 401);
  const { data: me } = await admin.from("household_members").select("household_id, user_id, email, display_name, role, access_until")
    .eq("household_id", body.householdId).eq("user_id", user.id).maybeSingle();
  if (!me || accessEnded(me as Member, now.day)) return json({ ok: false, error: "You are not a member of this household." }, 403);
  const { data: claimed } = await admin.rpc("gs_notify_claim_test", { p_household: me.household_id, p_user: user.id });
  if (!claimed) return json({ ok: false, error: "Summary already sent. You can send another in 10 minutes." }, 429);

  const siteUrl = Deno.env.get("SITE_URL") || siteUrlFrom(req);
  if (body.action === "test_briefing") {
    const to = user.email || (await memberEmail(admin, me as Member));
    if (!to) return json({ ok: false, error: "Your account has no email address." }, 400);
    const r = await sendBriefing(admin, siteUrl, me as Member, to, now.day, true);
    console.log("[gs-notify] test_briefing", JSON.stringify({ emailed: r.sent, via: r.via || null, reason: r.reason || null, tasks: r.b.total, quiet: r.quiet }));
    if (!r.sent) return json({ ok: false, error: "The email could not be sent. Try again later." }, 502);
    return json({ ok: true, email: to, tasks: r.b.total, benefits: r.b.benefits.length });
  }
  const { data: housemates } = await admin.from("household_members").select("household_id, user_id, email, display_name, role, access_until").eq("household_id", me.household_id);
  const d = await digestFor(admin, me as Member, (housemates || []) as Member[], now.day);
  const to = user.email || (await memberEmail(admin, me as Member));
  if (!to) return json({ ok: false, error: "Your account has no email address." }, 400);
  const l = links(siteUrl);
  const sent = await sendEmail(to, digestEmail({
    name: me.display_name, householdName: await householdName(admin, me.household_id), overdue: d.overdue, week: d.week, onlyYours: me.role === "adviser",
    link: l.tasks, prefsLink: l.prefs, email: to, siteUrl,
  }));
  console.log("[gs-notify] test_digest", JSON.stringify({ emailed: sent.sent, via: sent.via || null, reason: sent.reason || null, tasks: d.overdue.length + d.week.length }));
  if (!sent.sent) return json({ ok: false, error: "The email could not be sent. Try again later." }, 502);
  return json({ ok: true, email: to, tasks: d.overdue.length + d.week.length });
});
