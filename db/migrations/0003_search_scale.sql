-- Search at scale (#10). Measured on a local 100k-patient practice (bench/, README "Search at scale").
-- 1. The primary key carries `kind`, so the gram lookup is an index-only scan (no heap fetch
--    per posting). This alone halved p50 at 100k.
-- 2. gram_df: document frequency per (practice, gram), kept exact by statement-level triggers.
--    Search probes the index with a query's rare grams only (df under a cap, plus the rarest
--    few) and rescores those candidates exactly over every query gram, so a common gram like
--    "  m" (every M name) no longer drags tens of thousands of postings into each keystroke.
--    df reveals nothing new: it equals count(*) over patient_grams, which the DB already holds.
-- Idempotent (safe to re-run).

alter table patient_grams drop constraint if exists patient_grams_pkey;
alter table patient_grams add constraint patient_grams_pkey primary key (practice_id, gram, patient_id, field) include (kind);

create table if not exists gram_df (
  practice_id  text not null references practices(id) on delete cascade,
  gram         text not null,
  df           int  not null,
  primary key (practice_id, gram)
);

-- df counts postings (one per patient, field and gram), the cost a probe actually pays.
create or replace function gram_df_ins() returns trigger
language plpgsql as $$
begin
  insert into gram_df (practice_id, gram, df)
  select practice_id, gram, count(*) from new_rows group by practice_id, gram
  on conflict (practice_id, gram) do update set df = gram_df.df + excluded.df;
  return null;
end $$;

create or replace function gram_df_del() returns trigger
language plpgsql as $$
begin
  update gram_df d set df = d.df - o.n
  from (select practice_id, gram, count(*)::int as n from old_rows group by practice_id, gram) o
  where d.practice_id = o.practice_id and d.gram = o.gram;
  delete from gram_df d
  using (select distinct practice_id, gram from old_rows) o
  where d.practice_id = o.practice_id and d.gram = o.gram and d.df <= 0;
  return null;
end $$;

drop trigger if exists gram_df_ins on patient_grams;
create trigger gram_df_ins after insert on patient_grams
  referencing new table as new_rows for each statement execute function gram_df_ins();
drop trigger if exists gram_df_del on patient_grams;
create trigger gram_df_del after delete on patient_grams
  referencing old table as old_rows for each statement execute function gram_df_del();

-- Backfill from what's already indexed.
delete from gram_df;
insert into gram_df (practice_id, gram, df)
select practice_id, gram, count(*) from patient_grams group by practice_id, gram;
