-- 0022_daily_briefing.sql — Morning briefing email (ADR-032).
--
-- Each member can switch on a short morning email for a household: what's
-- overdue or due today (theirs or unassigned; an adviser's own only), tonight's
-- dinner, the grocery count and, in the card owner's own email, their Benefits
-- reminders. Sent by gs-notify (pg_cron every 5 minutes) in the chosen hour,
-- Chicago time, once a day; nothing when nothing is overdue or due.
--
-- notification_prefs gains:
--   daily_briefing  off by default (opt in; owner decision 2026-12-01)
--   briefing_hour   6, 7, 8 or 9 (Chicago), default 7
--   last_briefing_on  the day it was last claimed (server only)
-- gs_notify_claim_briefing() claims one member's briefing for a day, once,
-- like gs_notify_claim_digest (0010). Service role only.
--
-- Rollback:
--   drop function public.gs_notify_claim_briefing(uuid, uuid, date);
--   alter table public.notification_prefs drop column daily_briefing,
--     drop column briefing_hour, drop column last_briefing_on;

begin;

alter table public.notification_prefs
  add column if not exists daily_briefing boolean not null default false,
  add column if not exists briefing_hour smallint not null default 7,
  add column if not exists last_briefing_on date;
alter table public.notification_prefs drop constraint if exists notification_prefs_briefing_hour_check;
alter table public.notification_prefs add constraint notification_prefs_briefing_hour_check
  check (briefing_hour between 6 and 9);

-- The browser may set its own choice; last_briefing_on stays server-only.
grant insert (daily_briefing, briefing_hour), update (daily_briefing, briefing_hour)
  on public.notification_prefs to authenticated;

create or replace function public.gs_notify_claim_briefing(p_household uuid, p_user uuid, p_day date)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  claimed int;
begin
  update public.notification_prefs
     set last_briefing_on = p_day
   where household_id = p_household and user_id = p_user and daily_briefing
     and last_briefing_on is distinct from p_day;
  get diagnostics claimed = row_count;
  return claimed > 0;
end $$;

revoke all on function public.gs_notify_claim_briefing(uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.gs_notify_claim_briefing(uuid, uuid, date) to service_role;

commit;
