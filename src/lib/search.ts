import { sql } from "@/lib/db";
import { queryGrams } from "@/lib/blind-index";
import { decryptPatient, displayName } from "@/lib/patients";
import { rank, type Candidate, type FieldMatch, type ResultGroup, type ResultKind, type Strength } from "@/lib/ranker";

/**
 * Search service: the only entry point for Search. Deterministic, no model (ADR 0002).
 * practice + clinician + query -> grouped results, top-match strength, timings.
 * One round trip to Postgres: blind-index lookup, per-field overlap, today's appointment,
 * and recents come back in a single query; decryption and ranking happen in process.
 */

export interface SearchParams {
  practiceId: string;
  clinicianId: string;
  query: string;
  caps?: Partial<Record<ResultKind, number>>;
}

/** Extra fields on patient results. Display values are decrypted server-side only. */
export interface PatientResultData {
  mrn: string;
  dob: string;
  preferredName: string | null;
}

export interface SearchResult {
  kind: ResultKind;
  id: string;
  label: string;
  detail?: string;
  score: number;
  coverage: number;
  exact: boolean;
  matchedField: string | null;
  todayAt: string | null;
  reasons: string[];
  data?: unknown;
}

export interface SearchResponse {
  query: string;
  groups: { kind: ResultKind; results: SearchResult[] }[];
  top: SearchResult | null;
  strength: Strength;
  /** Total server time inside the search service (DB + decrypt + rank). */
  serverMs: number;
  /** Time spent in the single database round trip. */
  dbMs: number;
}

/** Most candidates pulled from the index before decrypting and ranking. */
const CANDIDATE_LIMIT = 50;

interface PatientRow {
  id: string;
  enc: string;
  gram_counts: Record<string, number>;
  matches: { field: string; shared: number; words: number; full: boolean }[];
  today_at: string | null;
  last_opened_at: string | null;
}

export async function search(params: SearchParams): Promise<SearchResponse> {
  const started = performance.now();
  const q = queryGrams(params.practiceId, params.query);
  if (!q.grams.length) {
    return { query: params.query, groups: [], top: null, strength: "weak", serverMs: 0, dbMs: 0 };
  }

  const dbStart = performance.now();
  const rows = (await sql`
    with q(gram) as (select unnest(${q.grams}::text[])),
    hits as (
      select g.patient_id, g.field,
             (count(*) filter (where g.kind = 'tri'))::int  as shared,
             (count(*) filter (where g.kind = 'word'))::int as words,
             bool_or(g.kind = 'full')                     as is_full
      from patient_grams g join q on q.gram = g.gram
      where g.practice_id = ${params.practiceId}
        and exists (select 1 from clinicians c where c.id = ${params.clinicianId} and c.practice_id = ${params.practiceId})
      group by g.patient_id, g.field
    ),
    cand as (
      select patient_id from hits group by patient_id
      order by bool_or(is_full) desc, max(shared) desc limit ${CANDIDATE_LIMIT}
    )
    select p.id, p.enc, p.gram_counts,
           (select json_agg(json_build_object('field', h.field, 'shared', h.shared, 'words', h.words, 'full', h.is_full))
              from hits h where h.patient_id = p.id) as matches,
           (select min(a.starts_at) from appointments a join practices pr on pr.id = a.practice_id
              where a.patient_id = p.id and a.clinician_id = ${params.clinicianId}
                and (a.starts_at at time zone pr.timezone)::date = (now() at time zone pr.timezone)::date) as today_at,
           (select r.last_opened_at from recents r
              where r.clinician_id = ${params.clinicianId} and r.kind = 'patient' and r.ref_id = p.id) as last_opened_at
    from cand join patients p on p.id = cand.patient_id
  `) as PatientRow[];
  const dbMs = performance.now() - dbStart;

  const candidates: Candidate<PatientResultData>[] = rows.map((r) => {
    const p = decryptPatient(r.id, r.enc);
    const matches: FieldMatch[] = r.matches.map((m) => ({
      field: m.field,
      shared: m.shared,
      total: r.gram_counts[m.field] ?? m.shared,
      words: m.words,
      full: m.full,
    }));
    return {
      kind: "patient",
      id: p.id,
      label: displayName(p),
      detail: `MRN ${p.mrn} · DOB ${p.dob}`,
      matches,
      todayAt: r.today_at ? new Date(r.today_at).toISOString() : null,
      lastOpenedAt: r.last_opened_at ? new Date(r.last_opened_at).toISOString() : null,
      data: { mrn: p.mrn, dob: p.dob, preferredName: p.preferredName },
    };
  });

  const ranked = rank({ queryTriCount: q.triCount, queryTokenCount: q.tokenCount, candidates, caps: params.caps });
  const toResult = (r: (typeof ranked.groups)[number]["results"][number]): SearchResult => ({
    kind: r.kind,
    id: r.id,
    label: r.label,
    detail: r.detail,
    score: r.score,
    coverage: r.coverage,
    exact: r.exact,
    matchedField: r.matchedField,
    todayAt: r.todayAt ?? null,
    reasons: r.reasons,
    data: r.data,
  });
  const groups = ranked.groups.map((g: ResultGroup<PatientResultData>) => ({ kind: g.kind, results: g.results.map(toResult) }));

  return {
    query: params.query,
    groups,
    top: ranked.top ? toResult(ranked.top) : null,
    strength: ranked.strength,
    serverMs: round(performance.now() - started),
    dbMs: round(dbMs),
  };
}

function round(n: number) {
  return Math.round(n * 10) / 10;
}
