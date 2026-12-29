import { sql } from "@/lib/db";
import { verifyMatches, type QueryGrams } from "@/lib/blind-index";
import { readVersions, rememberKeyVersion, versionedQueryGrams } from "@/lib/index-keys";
import { decryptPatient, displayName } from "@/lib/patients";
import { entryFromRow, isVisible, registryQuery, type ClinicianContext, type Plan, type RegistryResultData } from "@/lib/registry";
import { RANKER, rank, type Candidate, type FieldMatch, type ResultGroup, type ResultKind, type Strength } from "@/lib/ranker";

/**
 * Search service: the only entry point for Search. Deterministic, no model (ADR 0002).
 * practice + clinician + query -> grouped results, top-match strength, timings.
 * One round trip to Postgres: the clinician's gate context, blind-index lookup with per-field
 * overlap, today's appointment, recents, and registry (page/action) label and alias matches
 * come back in a single query; gating, decryption and ranking happen in process.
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
  /** Matching pages/actions dropped because the clinician fails their gate (count only). */
  hiddenByGates: number;
  /** Total server time inside the search service (DB + decrypt + rank). */
  serverMs: number;
  /** Time spent in the single database round trip. */
  dbMs: number;
}

/** Most candidates pulled from the index before decrypting and ranking. */
const CANDIDATE_LIMIT = 50;

/**
 * Gram lookup tuning (#10; chosen by a sweep in bench/, README "Search at scale"). When every
 * query gram is under the cap and at most preLimit patients match (e.g. the 40-patient demo
 * practice), stage 1 keeps every match and results are the same as the single-stage lookup.
 */
export interface SearchTuning {
  /** Grams whose posting list (gram_df.df) is at most this are probed in stage 1. */
  probeDfCap: number;
  /** The rarest this-many query grams are always probed, whatever their df. */
  probeMinGrams: number;
  /** Most stage-1 candidates rescored exactly in stage 2. */
  preLimit: number;
}

export const SEARCH_TUNING: SearchTuning = { probeDfCap: 2000, probeMinGrams: 4, preLimit: 200 };

interface PatientRow {
  id: string;
  enc: string;
  today_at: string | null;
  last_opened_at: string | null;
}

interface RegistryRow {
  key: string;
  kind: "page" | "action";
  label: string;
  description: string | null;
  href: string | null;
  gate_permission: string | null;
  gate_plan: Plan | null;
  gate_flag: string | null;
  matches: { field: "label" | "alias"; shared: number; total: number; words: number; full: boolean }[];
  last_opened_at: string | null;
}

interface CtxRow {
  id: string;
  practice_id: string;
  role: string;
  permissions: string[];
  flags: string[];
  plan: Plan;
}

/** A SQL statement with $1..$n placeholders and its parameter values. */
export interface SqlStatement {
  text: string;
  values: unknown[];
}

/** Runs one statement and returns its rows. Injectable so the benchmark can run the real SQL on plain Postgres. */
export type QueryFn = (text: string, values: unknown[]) => Promise<Record<string, unknown>[]>;

const neonQuery: QueryFn = (text, values) => sql.query(text, values) as Promise<Record<string, unknown>[]>;

/** Tagged template -> parameterized statement (same placeholder numbering as the Neon tag). */
function stmt(strings: TemplateStringsArray, ...values: unknown[]): SqlStatement {
  let text = strings[0];
  for (let i = 1; i < strings.length; i++) text += `$${i}${strings[i]}`;
  return { text, values };
}

export interface SearchDeps {
  query?: QueryFn;
  /** Benchmark override; production uses SEARCH_TUNING. */
  tuning?: SearchTuning;
}

export async function search(params: SearchParams, deps: SearchDeps = {}): Promise<SearchResponse> {
  const started = performance.now();
  // Hashed under the last key version seen for this practice and the next one; the SQL keeps the
  // grams of whichever is current (index-keys.ts), so a rotation's flip needs no extra round trip.
  let q = versionedQueryGrams(params.practiceId, params.query, readVersions(params.practiceId));
  if (!q.grams.length) {
    return { query: params.query, groups: [], top: null, strength: "weak", hiddenByGates: 0, serverMs: 0, dbMs: 0 };
  }
  // Registry text isn't PHI: plain trigrams with the same normalizer, matched against
  // registry_terms (one row per label/alias, grams kept in sync by a trigger; 0002_registry.sql).
  const rq = registryQuery(params.query);

  const dbStart = performance.now();
  type Row = { ctx: CtxRow | null; patients: PatientRow[]; registry: RegistryRow[]; key_version: number | null };
  const run = async () => {
    const statement = searchStatement(params, q, rq, deps.tuning);
    return ((await (deps.query ?? neonQuery)(statement.text, statement.values)) as unknown as Row[])[0];
  };
  let row = await run();
  // The hint was stale by more than one rotation (or cold): hash under the real version, once.
  if (row?.key_version != null && !q.tried.includes(row.key_version)) {
    q = versionedQueryGrams(params.practiceId, params.query, [row.key_version]);
    row = await run();
  }
  rememberKeyVersion(params.practiceId, row?.key_version);
  const dbMs = performance.now() - dbStart;
  const rows = row?.patients ?? [];

  // The index only proposes candidates; each one is re-scored from its decrypted fields
  // (verifyMatches), so ranking doesn't depend on the index format (ADR 0001): a truncated
  // index's false-positive candidates come back with no matches and are dropped here.
  const patientCandidates: Candidate<PatientResultData>[] = rows.flatMap((r) => {
    const p = decryptPatient(r.id, r.enc);
    const matches: FieldMatch[] = verifyMatches(p, params.query);
    if (!matches.length) return [];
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

  // Gates are applied here, before ranking, with the same isVisible the rest of the app uses:
  // a page or action the clinician fails never reaches the ranker or the response.
  const ctx: ClinicianContext | null = row?.ctx
    ? {
        clinicianId: row.ctx.id,
        practiceId: row.ctx.practice_id,
        role: row.ctx.role,
        permissions: row.ctx.permissions,
        flags: row.ctx.flags,
        plan: row.ctx.plan,
      }
    : null;
  const registryCandidates: Candidate<RegistryResultData>[] = [];
  const gatedCandidates: Candidate<RegistryResultData>[] = [];
  for (const r of ctx ? (row?.registry ?? []) : []) {
    const entry = entryFromRow({ ...r, aliases: [] });
    (isVisible(entry, ctx!) ? registryCandidates : gatedCandidates).push({
      kind: r.kind,
      id: r.key,
      label: r.label,
      detail: r.description ?? undefined,
      matches: r.matches.map((m) => ({ field: m.field, shared: m.shared, total: m.total, words: m.words, full: m.full })),
      lastOpenedAt: r.last_opened_at ? new Date(r.last_opened_at).toISOString() : null,
      data: { key: r.key, href: entry.href },
    });
  }

  // Count (never return) gated entries that would otherwise have been shown.
  const hiddenByGates = rank({
    queryTriCount: rq.triCount,
    queryTokenCount: rq.tokenCount,
    candidates: gatedCandidates,
    caps: { page: Infinity, action: Infinity },
  }).groups.reduce((n, g) => n + g.results.length, 0);

  const candidates: Candidate<PatientResultData | RegistryResultData>[] = [...patientCandidates, ...registryCandidates];
  const ranked = rank({
    queryTriCount: q.triCount,
    queryTokenCount: q.tokenCount,
    queryChars: rq.norm.replace(/ /g, "").length,
    candidates,
    caps: params.caps,
  });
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
  const groups = ranked.groups.map((g: ResultGroup<PatientResultData | RegistryResultData>) => ({ kind: g.kind, results: g.results.map(toResult) }));

  return {
    query: params.query,
    groups,
    top: ranked.top ? toResult(ranked.top) : null,
    strength: ranked.strength,
    hiddenByGates,
    serverMs: round(performance.now() - started),
    dbMs: round(dbMs),
  };
}

/**
 * The search statement. One statement, one round trip: clinician gate context, patient
 * candidates from the blind index, and page/action candidates from the registry come back
 * as one row of JSON. Exported so the scale benchmark (bench/) runs exactly this SQL.
 */
export function searchStatement(
  params: Pick<SearchParams, "practiceId" | "clinicianId">,
  q: QueryGrams & { keyVersions?: number[] },
  rq: ReturnType<typeof registryQuery>,
  tuning: SearchTuning = SEARCH_TUNING,
): SqlStatement {
  const { probeDfCap, probeMinGrams, preLimit } = tuning;
  const tri = Math.max(1, q.triCount);
  const tok = Math.max(1, q.tokenCount);
  // Without versions (bench callers), the grams are taken to be the current version's.
  const versions = q.keyVersions ?? null;
  return stmt`
    with ctx as (
      select c.id, c.practice_id, c.role, c.permissions, c.flags || p.flags as flags, p.plan
      from clinicians c join practices p on p.id = c.practice_id
      where c.id = ${params.clinicianId} and c.practice_id = ${params.practiceId}
    ),
    -- The practice's current index key version (#12): only its rows and df are read, and only the
    -- query grams hashed under it are used. Mid-rotation the next version's rows sit alongside.
    kv as (select index_key_version as v from practices where id = ${params.practiceId}),
    q(gram) as (
      select x.g from unnest(${q.grams}::text[], ${versions}::int[]) as x(g, v)
      where x.v is null or x.v = (select v from kv)
    ),
    -- Stage 1 probes the index with the query's rare grams only: every gram whose posting list
    -- is under the cap, plus the rarest few (so an all-common query like "ma" still probes).
    -- Common grams ("  m", " jo", "son") are skipped here and counted in stage 2.
    qdf as (
      select q.gram, row_number() over (order by coalesce(d.df, 0), q.gram) as rn, coalesce(d.df, 0) as df
      from q left join gram_df d on d.practice_id = ${params.practiceId} and d.gram = q.gram
        and d.key_version = (select v from kv)
    ),
    probe as (select gram from qdf where df <= ${probeDfCap}::int or rn <= ${probeMinGrams}::int),
    skipped as (select array_agg(gram) as grams from qdf where gram not in (select gram from probe)),
    today as (
      select a.patient_id, min(a.starts_at) as starts_at
      from appointments a join practices pr on pr.id = a.practice_id
      where a.clinician_id = ${params.clinicianId} and a.practice_id = ${params.practiceId}
        and (a.starts_at at time zone pr.timezone)::date = (now() at time zone pr.timezone)::date
      group by a.patient_id
    ),
    recent as (
      select r.ref_id as patient_id, r.last_opened_at from recents r
      where r.clinician_id = ${params.clinicianId} and r.kind = 'patient'
    ),
    -- Stage 1: per-field overlap on the probed grams (index-only scan of their posting lists).
    probe_hits as (
      select g.patient_id, g.field,
             (count(*) filter (where g.kind = 'tri'))::int  as shared,
             (count(*) filter (where g.kind = 'word'))::int as words,
             bool_or(g.kind = 'full')                     as is_full
      from patient_grams g join probe on probe.gram = g.gram
      where g.practice_id = ${params.practiceId}
        and g.key_version = (select v from kv)
        and exists (select 1 from ctx)
      group by g.patient_id, g.field
    ),
    pre as (
      (select patient_id from probe_hits group by patient_id
       order by bool_or(is_full) desc, max(shared + words) desc
       limit ${preLimit}::int)
      union
      -- Today's and recent patients always reach scoring: the ranker boosts them on ties.
      select patient_id from today
      union
      (select patient_id from recent order by last_opened_at desc limit 20)
    ),
    -- Per-field trigram totals (ranker precision) for the candidates: one pkey lookup each.
    pre_totals as (
      select pre.patient_id, pt.gram_counts from pre join patients pt on pt.id = pre.patient_id
    ),
    -- Stage 2, only when stage 1 skipped common grams: count those for the stage-1 candidates.
    -- Lateral = one patient_id index probe per candidate (~30 rows, stored together), never a
    -- scan of the common grams' posting lists. The array test keeps the planner off the
    -- gram-leading primary key (one descent per gram per patient; see bench-explain-*.txt).
    extra as (
      select pre.patient_id, x.field, x.shared, x.words, false as is_full
      from pre cross join lateral (
        select g.field,
               (count(*) filter (where g.kind = 'tri'))::int  as shared,
               (count(*) filter (where g.kind = 'word'))::int as words
        from patient_grams g
        where g.patient_id = pre.patient_id and g.practice_id = ${params.practiceId}
          and g.key_version = (select v from kv)
          and array[g.gram] <@ (select grams from skipped)
        group by g.field
      ) x
      where (select grams from skipped) is not null
    ),
    -- Exact per-field overlap over every query gram, for the candidates; plus the field's
    -- trigram total for the cut below.
    hits as (
      select h.patient_id, h.field, sum(h.shared)::int as shared, sum(h.words)::int as words,
             bool_or(h.is_full) as is_full,
             coalesce((max(pt.gram_counts ->> h.field))::int, sum(h.shared)::int) as total
      from (
        select ph.patient_id, ph.field, ph.shared, ph.words, ph.is_full
        from probe_hits ph join pre on pre.patient_id = ph.patient_id
        union all
        select * from extra
      ) h join pre_totals pt on pt.patient_id = h.patient_id
      group by h.patient_id, h.field
    ),
    -- Keep the best CANDIDATE_LIMIT by the ranker's own text score (+ today/recent boosts),
    -- so the cut agrees with the final order (src/lib/ranker.ts RANKER weights).
    cand as (
      select h.patient_id
      from hits h
      group by h.patient_id
      order by bool_or(h.is_full) desc,
               max(${RANKER.COVERAGE_WEIGHT}::float8 * least(1, h.shared::float8 / ${tri}::float8)
                 + ${RANKER.PRECISION_WEIGHT}::float8 * least(1, h.shared::float8 / greatest(1, h.total))
                 + ${RANKER.WORD_BONUS}::float8 * least(1, h.words::float8 / ${tok}::float8))
               + case when h.patient_id in (select patient_id from today) then ${RANKER.TODAY_BOOST}::float8 else 0 end
               + case when h.patient_id in (select patient_id from recent) then ${RANKER.RECENT_BOOST}::float8 else 0 end desc,
               h.patient_id
      limit ${CANDIDATE_LIMIT}
    ),
    -- Only ids, ciphertext and boosts go back: candidates are re-scored from plaintext after
    -- decryption (verifyMatches), so the SQL's counts only decide which 50 make the cut.
    pat as (
      select p.id, p.enc, t.starts_at as today_at, r.last_opened_at
      from cand join patients p on p.id = cand.patient_id
        left join today t on t.patient_id = p.id
        left join recent r on r.patient_id = p.id
    ),
    term_hits as (
      select t.entry_id as id, t.field, cardinality(t.tris) as total,
             cardinality(array(select unnest(t.tris) intersect select unnest(${rq.tris}::text[]))) as shared,
             cardinality(array(select unnest(t.toks) intersect select unnest(${rq.tokens}::text[]))) as words,
             t.norm = ${rq.norm} as is_full
      from registry_terms t
      where (t.tris && ${rq.tris}::text[] or t.norm = ${rq.norm})
        and exists (select 1 from ctx)
    ),
    reg as (
      select e.key, e.kind, e.label, e.description, e.href, e.gate_permission, e.gate_plan, e.gate_flag,
             json_agg(json_build_object('field', h.field, 'shared', h.shared, 'total', h.total, 'words', h.words, 'full', h.is_full)) as matches,
             (select r.last_opened_at from recents r
                where r.clinician_id = ${params.clinicianId} and r.kind = e.kind and r.ref_id = e.key) as last_opened_at
      from term_hits h join registry_entries e on e.id = h.id
      group by e.id
    )
    select (select row_to_json(ctx) from ctx) as ctx,
           coalesce((select json_agg(pat) from pat), '[]'::json) as patients,
           coalesce((select json_agg(reg) from reg), '[]'::json) as registry,
           (select v from kv) as key_version
  `;
}

function round(n: number) {
  return Math.round(n * 10) / 10;
}
