-- Index freshness on writes and zero-downtime key rotation (#12).
-- 1. Every blind-index row carries the key version it was hashed with. Version 1 is the key the
--    index has always used (HMAC(master, "practice:<id>")), so existing rows stay valid as-is.
-- 2. Each practice has a current index-key version (search reads only it) and, while a rotation
--    runs, the next version (writes go to both). State lives here, so `pnpm rotate-key` can be
--    re-run after a crash at any step.
-- 3. gram_df is keyed by version too, so the df-driven probe in search only sees the current
--    version's posting lists.
-- 4. lock_index_versions(): the first statement of every patient write. It holds the practice
--    row FOR SHARE for the write's transaction, so a rotation start or flip (an UPDATE of that
--    row) can't slip between reading the versions and writing the rows.
-- 5. patient_mrn_seq: MRNs for patients created in the app (MRNs are encrypted; no max() in SQL).
--
-- Compatible with the code deployed before #12 (checked before applying to the shared DB):
--  - Additive columns with defaults: old inserts into patient_grams get key_version 1, the
--    version its hashes are made with. Old search never filters on the version and, until a
--    rotation runs, every row is version 1.
--  - patient_grams PK keeps (practice_id, gram, ...) as its prefix: old lookups use it unchanged.
--  - gram_df PK keeps (practice_id, gram) as its prefix: old search's join still finds one row
--    per gram (hashes of different versions don't collide at 96 bits).
--  - Trigger functions keep the same names and semantics; they now group by key_version too.
-- Idempotent (safe to re-run).

alter table patient_grams add column if not exists key_version int not null default 1;
alter table patient_grams drop constraint if exists patient_grams_pkey;
alter table patient_grams add constraint patient_grams_pkey
  primary key (practice_id, gram, patient_id, field, key_version) include (kind);

alter table practices add column if not exists index_key_version int not null default 1;
alter table practices add column if not exists index_key_next int;
alter table practices drop constraint if exists practices_index_key_next_check;
alter table practices add constraint practices_index_key_next_check
  check (index_key_next is null or index_key_next = index_key_version + 1);

alter table gram_df add column if not exists key_version int not null default 1;
alter table gram_df drop constraint if exists gram_df_pkey;
alter table gram_df add constraint gram_df_pkey primary key (practice_id, gram, key_version);

-- Ordered by key so concurrent writers take gram_df row locks in the same order (no deadlocks).
create or replace function gram_df_ins() returns trigger
language plpgsql as $$
begin
  insert into gram_df (practice_id, gram, key_version, df)
  select practice_id, gram, key_version, count(*) from new_rows
  group by practice_id, gram, key_version
  order by practice_id, gram, key_version
  on conflict (practice_id, gram, key_version) do update set df = gram_df.df + excluded.df;
  return null;
end $$;

create or replace function gram_df_del() returns trigger
language plpgsql as $$
begin
  update gram_df d set df = d.df - o.n
  from (select practice_id, gram, key_version, count(*)::int as n from old_rows
        group by practice_id, gram, key_version) o
  where d.practice_id = o.practice_id and d.gram = o.gram and d.key_version = o.key_version;
  delete from gram_df d
  using (select distinct practice_id, gram, key_version from old_rows) o
  where d.practice_id = o.practice_id and d.gram = o.gram and d.key_version = o.key_version and d.df <= 0;
  return null;
end $$;

-- Locks the practice row for the calling transaction and checks the caller hashed rows for
-- every version that must be written now (current, plus next during a rotation). Raises
-- 'index_key_version_changed' if not: the app re-reads the versions and retries.
create or replace function lock_index_versions(p_practice text, p_have int[])
returns table (cur int, nxt int)
language plpgsql as $$
declare
  c int;
  n int;
begin
  select index_key_version, index_key_next into c, n from practices where id = p_practice for share;
  if not found then
    raise exception 'unknown practice %', p_practice;
  end if;
  if not (c = any(p_have)) or (n is not null and not (n = any(p_have))) then
    raise exception 'index_key_version_changed' using errcode = 'P0001';
  end if;
  return query select c, n;
end $$;

create sequence if not exists patient_mrn_seq start with 7300001;

-- Rebuild gram_df by version (it was exact before; this keeps it exact under the new key).
delete from gram_df;
insert into gram_df (practice_id, gram, key_version, df)
select practice_id, gram, key_version, count(*) from patient_grams group by practice_id, gram, key_version;
