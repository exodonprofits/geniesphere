-- Minimal stand-in for the parts of Supabase the tests need, so the
-- migrations and their RLS run on a plain local Postgres (tests/db/run.sh):
-- roles anon/authenticated/service_role, auth.users and auth.uid() from
-- request.jwt.claims. The household core itself comes from production:
-- core_prod_tables.sql and core_prod_rules.sql.

create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid
language sql stable
as $$ select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
