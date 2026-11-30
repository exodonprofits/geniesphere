-- 0016_geniesphere_members_only.sql — stopgap until the other products move
-- to their own Supabase projects (ADR-028).
--
-- The GenieSphere project (nxgtefbqizvihwikqnaw) still hosts Voyage Genie
-- (vg_*), the posting product (pg) and Mail Vault, so auth.users holds
-- accounts that are not GenieSphere people. Before this migration any of
-- them could create a household through the API (the households_add_owner_member
-- trigger then makes them its owner) and add Benefits cards without a household.
--
-- After it: only someone who already belongs to a GenieSphere household can
-- create another household or add a Benefits card. New households for new
-- customers are created by the founder (service role / dashboard), as today;
-- the app has no "create household" screen. Invitations are unchanged
-- (gs-household-invite adds members with the service role).
--
-- Rollback:
--   drop policy "households insert by member" on public.households;
--   create policy "households insert own" on public.households
--     for insert to authenticated with check (owner_id = auth.uid());
--   drop policy "benefits_user_cards owner insert" on public.benefits_user_cards;
--   create policy "benefits_user_cards owner insert" on public.benefits_user_cards
--     for insert to authenticated with check (owner_user_id = auth.uid());
--   drop function public.is_geniesphere_member();

begin;

-- True when the signed-in person belongs to at least one household.
create or replace function public.is_geniesphere_member()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$ select exists (select 1 from public.household_members where user_id = auth.uid()) $$;
revoke all on function public.is_geniesphere_member() from public, anon;
grant execute on function public.is_geniesphere_member() to authenticated, service_role;

drop policy if exists "households insert own" on public.households;
drop policy if exists "households insert by member" on public.households;
create policy "households insert by member" on public.households
  for insert to authenticated
  with check (owner_id = auth.uid() and public.is_geniesphere_member());

drop policy if exists "benefits_user_cards owner insert" on public.benefits_user_cards;
create policy "benefits_user_cards owner insert" on public.benefits_user_cards
  for insert to authenticated
  with check (owner_user_id = auth.uid() and public.is_geniesphere_member());

commit;
