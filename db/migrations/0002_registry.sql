-- Slice 2: pages and actions join Search's single query.
-- Registry text (labels, aliases) is not PHI, so it is matched as plain trigrams. The
-- functions below mirror normalize() / trigrams() / tokens() in src/lib/blind-index.ts for
-- ASCII text (registry text is ASCII; a unit test enforces that), so query grams built in
-- TypeScript line up with term grams built here. registry_terms holds one row per label or
-- alias with its grams, kept in sync by a trigger: an alias edit (hand-written, or generated
-- by Slice 6) is searchable as soon as it's written, with nothing to rebuild by hand.
-- Idempotent (safe to re-run).

-- Lowercase, drop apostrophes, turn other punctuation into single spaces, trim.
create or replace function bar_normalize(t text) returns text
language sql immutable parallel safe as $$
  select btrim(regexp_replace(regexp_replace(lower(coalesce(t, '')), '[''’`]', '', 'g'), '[^a-z0-9]+', ' ', 'g'))
$$;

-- Distinct padded trigrams of each token ("  tok "), pg_trgm style.
create or replace function bar_trigrams(t text) returns text[]
language sql immutable parallel safe as $$
  select coalesce(array_agg(distinct substr('  ' || w || ' ', i, 3)), '{}')
  from unnest(string_to_array(nullif(bar_normalize(t), ''), ' ')) as w,
       generate_series(1, length(w) + 1) as i
$$;

-- Distinct whole tokens of normalized text.
create or replace function bar_tokens(t text) returns text[]
language sql immutable parallel safe as $$
  select coalesce(array_agg(distinct w), '{}')
  from unnest(string_to_array(nullif(bar_normalize(t), ''), ' ')) as w
$$;

create index if not exists registry_entries_kind_idx on registry_entries (kind);

create table if not exists registry_terms (
  entry_id  text not null references registry_entries(id) on delete cascade,
  field     text not null check (field in ('label', 'alias')),
  text      text not null,
  norm      text not null,
  tris      text[] not null,
  toks      text[] not null
);
create index if not exists registry_terms_entry_idx on registry_terms (entry_id);
create index if not exists registry_terms_tris_idx on registry_terms using gin (tris);
create index if not exists registry_terms_norm_idx on registry_terms (norm);

create or replace function registry_terms_sync() returns trigger
language plpgsql as $$
begin
  delete from registry_terms where entry_id = new.id;
  insert into registry_terms (entry_id, field, text, norm, tris, toks)
  select new.id, s.field, s.t, bar_normalize(s.t), bar_trigrams(s.t), bar_tokens(s.t)
  from (
    select 'label' as field, new.label as t
    union all
    select 'alias', a->>'text' from jsonb_array_elements(new.aliases) a
  ) s
  where bar_normalize(s.t) <> '';
  return new;
end $$;

drop trigger if exists registry_terms_sync on registry_entries;
create trigger registry_terms_sync after insert or update of label, aliases on registry_entries
  for each row execute function registry_terms_sync();

-- Backfill rows that existed before the trigger.
update registry_entries set label = label;
