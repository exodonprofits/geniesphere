-- 0015_benefits_guard_search_path.sql — fixes the Supabase security advisor's
-- "function_search_path_mutable" warning on the 0013 card-number guard.
-- Applied to nxgtefbqizvihwikqnaw on 2026-11-30 together with 0013 and 0014.
alter function public.benefits_guard_card_number(text) set search_path = pg_catalog, pg_temp;
