-- 0030_start_view.sql — Each person chooses how GenieSphere opens (ADR-045):
-- 'chat' (Genie) or 'browse' (the dashboard). Null means they haven't chosen
-- yet, so the dashboard asks once. Same per-person, per-household row as the
-- setup checklist (0023): own row only, nobody sets it for someone else.
--
-- Rollback:
--   alter table public.household_member_prefs drop column start_view;

begin;

alter table public.household_member_prefs
  add column if not exists start_view text;
alter table public.household_member_prefs
  drop constraint if exists household_member_prefs_start_view_check;
alter table public.household_member_prefs
  add constraint household_member_prefs_start_view_check check (start_view is null or start_view in ('browse', 'chat'));

commit;
