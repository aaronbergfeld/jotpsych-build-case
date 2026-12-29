-- Slice 2: pages and actions join Search's single query.
-- Registry text (labels, aliases) is not PHI, so it is matched as plain trigrams computed in
-- SQL at query time. These two functions mirror normalize() and trigrams() in
-- src/lib/blind-index.ts for ASCII text (registry text is ASCII; a unit test enforces that),
-- so query grams built in TypeScript line up with term grams built here. Computing them at
-- query time means an alias edit (hand-written or generated, Slice 6) is searchable at once,
-- with no derived table to rebuild.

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
