-- Minimal stand-in for the parts of Supabase the benefits migration uses,
-- so 0013 and its RLS run on a plain local Postgres (tests/db/run.sh).
-- Mirrors: roles anon/authenticated/service_role, auth.users, auth.uid()
-- from request.jwt.claims, households, household_members and
-- is_household_member (production definition, 0003/0005).

create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid
language sql stable
as $$ select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

-- owner_id is NOT NULL in production; nullable here so the fixtures can be
-- inserted as the superuser. The insert policy is production's pre-0016 one.
create table public.households (id uuid primary key default gen_random_uuid(), name text not null,
                                owner_id uuid default auth.uid());
alter table public.households enable row level security;
create policy "households insert own" on public.households
  for insert to authenticated with check (owner_id = auth.uid());
grant insert on public.households to authenticated;
create table public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'adult',
  primary key (household_id, user_id)
);

create function public.is_household_member(h uuid) returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$ select exists (select 1 from public.household_members where household_id = h and user_id = auth.uid()) $$;
revoke all on function public.is_household_member(uuid) from public, anon;
grant execute on function public.is_household_member(uuid) to authenticated, service_role;
