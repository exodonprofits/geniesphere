-- 0026_home_assets_edit.sql — Edit homes and vehicles; no duplicates (ADR-040).
--
-- 1. No two active homes (or two active vehicles) in a household may share a
--    name. Names compare without case, spaces or punctuation, so "F-150",
--    "f150" and "F 150" are the same. Checked on add, rename, kind change and
--    un-remove only, so duplicates made before this migration stay editable
--    (production had two "Main house" and two of one car on 2026-12-02); the
--    Home page flags those for the owner to rename or remove.
-- 2. Renaming one renames its open upkeep tasks ("Oil change · F-150").
--
-- Rollback:
--   drop trigger household_assets_unique_name on public.household_assets;
--   drop trigger household_assets_renamed on public.household_assets;
--   drop function public.household_assets_unique_name(), public.household_assets_renamed(), public.gs_asset_key(text);

begin;

create or replace function public.gs_asset_key(p_name text)
returns text language sql immutable set search_path = pg_catalog
as $$ select regexp_replace(lower(coalesce(p_name, '')), '[[:space:]._,''"/()-]+', '', 'g') $$;

create or replace function public.household_assets_unique_name()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not new.active then return new; end if;
  if tg_op = 'UPDATE' and (new.name, new.kind, new.active) is not distinct from (old.name, old.kind, old.active) then
    return new;
  end if;
  if exists (select 1 from public.household_assets a
              where a.household_id = new.household_id and a.kind = new.kind and a.active and a.id <> new.id
                and public.gs_asset_key(a.name) = public.gs_asset_key(new.name)) then
    raise exception 'You already have “%” in this household. If it’s a second one, add something to tell them apart, e.g. “% (Lan’s)”.',
      btrim(new.name), btrim(new.name) using errcode = '23505';
  end if;
  return new;
end $$;
drop trigger if exists household_assets_unique_name on public.household_assets;
create trigger household_assets_unique_name before insert or update on public.household_assets
  for each row execute function public.household_assets_unique_name();

create or replace function public.household_assets_renamed()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.household_tasks t
     set title = left(i.title || ' · ' || new.name, 200), updated_at = now()
    from public.home_maintenance_items i
   where i.asset_id = new.id and i.household_id = new.household_id
     and t.household_id = new.household_id and t.source_ref = 'home:' || i.id and t.completed_at is null;
  return null;
end $$;
drop trigger if exists household_assets_renamed on public.household_assets;
create trigger household_assets_renamed after update of name on public.household_assets
  for each row when (old.name is distinct from new.name and new.active)
  execute function public.household_assets_renamed();

revoke all on function public.household_assets_unique_name(), public.household_assets_renamed() from public, anon, authenticated;

commit;
