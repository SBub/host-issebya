-- M1.1 host edits property, units and knowledge base (issue #26; docs/design/multi-tenant.md
-- section 9, D1, D2).
--
-- 1. property.updated_at plus the same moddatetime trigger property_unit and kb_document use, so
--    the dashboard can save with optimistic locking on all three tables:
--    `update ... where id = $id and updated_at = $loaded returning ...`; zero rows is a conflict.
-- 2. UNIQUE property_unit (property_id, name). The agent asks a guest "which unit?" by name, and a
--    double click must not create two identical units. Names compare exactly as stored (case and
--    inner spaces); the web action trims the name before saving.
--
-- Existing duplicates: this migration FAILS CLEARLY (errcode 23505, listing every duplicate pair)
-- instead of renaming units. Local data is rebuilt by `supabase db reset` (migrations run before
-- the seed), there is no hosted project, and a silent rename would change names guests see.

-- 1. property.updated_at ------------------------------------------------------------------------

alter table public.property
  add column updated_at timestamptz not null default now();

create trigger property_set_updated_at
  before update on public.property
  for each row execute procedure extensions.moddatetime (updated_at);

comment on column public.property.updated_at is 'Last change, set by the property_set_updated_at trigger. The optimistic locking version: an edit saves only while it still equals the value the form loaded.';

-- 2. UNIQUE property_unit (property_id, name) ---------------------------------------------------

do $$
declare
  v_pairs text;
begin
  select string_agg(format('(property_id %s, name %L, %s units)', d.property_id, d.name, d.n), ', ')
  into v_pairs
  from (
    select property_id, name, count(*) as n
    from public.property_unit
    group by property_id, name
    having count(*) > 1
  ) as d;

  if v_pairs is not null then
    raise exception 'duplicate unit names in the same property: %', v_pairs
      using errcode = '23505',
        hint = 'rename the duplicate units, then rerun the migration';
  end if;
end;
$$;

alter table public.property_unit
  add constraint property_unit_property_id_name_key unique (property_id, name);

comment on constraint property_unit_property_id_name_key on public.property_unit is 'One unit name per property: the agent asks guests which unit by name, and a double click must not create two units. The web matches this identifier on 23505.';
