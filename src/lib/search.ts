import { sql } from "@/lib/db";
import { queryGrams } from "@/lib/blind-index";
import { decryptPatient, displayName } from "@/lib/patients";
import { entryFromRow, isVisible, registryQuery, type ClinicianContext, type Plan, type RegistryResultData } from "@/lib/registry";
import { rank, type Candidate, type FieldMatch, type ResultGroup, type ResultKind, type Strength } from "@/lib/ranker";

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

interface PatientRow {
  id: string;
  enc: string;
  gram_counts: Record<string, number>;
  matches: { field: string; shared: number; words: number; full: boolean }[];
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
}

export async function search(params: SearchParams, deps: SearchDeps = {}): Promise<SearchResponse> {
  const started = performance.now();
  const q = queryGrams(params.practiceId, params.query);
  if (!q.grams.length) {
    return { query: params.query, groups: [], top: null, strength: "weak", hiddenByGates: 0, serverMs: 0, dbMs: 0 };
  }
  // Registry text isn't PHI: plain trigrams with the same normalizer, matched against
  // registry_terms (one row per label/alias, grams kept in sync by a trigger; 0002_registry.sql).
  const rq = registryQuery(params.query);

  const dbStart = performance.now();
  const statement = searchStatement(params, q.grams, rq);
  const [row] = (await (deps.query ?? neonQuery)(statement.text, statement.values)) as unknown as {
    ctx: CtxRow | null;
    patients: PatientRow[];
    registry: RegistryRow[];
  }[];
  const dbMs = performance.now() - dbStart;
  const rows = row?.patients ?? [];

  const patientCandidates: Candidate<PatientResultData>[] = rows.map((r) => {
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
  grams: string[],
  rq: ReturnType<typeof registryQuery>,
): SqlStatement {
  const q = { grams };
  return stmt`
    with ctx as (
      select c.id, c.practice_id, c.role, c.permissions, c.flags || p.flags as flags, p.plan
      from clinicians c join practices p on p.id = c.practice_id
      where c.id = ${params.clinicianId} and c.practice_id = ${params.practiceId}
    ),
    q(gram) as (select unnest(${q.grams}::text[])),
    hits as (
      select g.patient_id, g.field,
             (count(*) filter (where g.kind = 'tri'))::int  as shared,
             (count(*) filter (where g.kind = 'word'))::int as words,
             bool_or(g.kind = 'full')                     as is_full
      from patient_grams g join q on q.gram = g.gram
      where g.practice_id = ${params.practiceId}
        and exists (select 1 from ctx)
      group by g.patient_id, g.field
    ),
    cand as (
      select patient_id from hits group by patient_id
      order by bool_or(is_full) desc, max(shared) desc limit ${CANDIDATE_LIMIT}
    ),
    pat as (
      select p.id, p.enc, p.gram_counts,
             (select json_agg(json_build_object('field', h.field, 'shared', h.shared, 'words', h.words, 'full', h.is_full))
                from hits h where h.patient_id = p.id) as matches,
             (select min(a.starts_at) from appointments a join practices pr on pr.id = a.practice_id
                where a.patient_id = p.id and a.clinician_id = ${params.clinicianId}
                  and (a.starts_at at time zone pr.timezone)::date = (now() at time zone pr.timezone)::date) as today_at,
             (select r.last_opened_at from recents r
                where r.clinician_id = ${params.clinicianId} and r.kind = 'patient' and r.ref_id = p.id) as last_opened_at
      from cand join patients p on p.id = cand.patient_id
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
           coalesce((select json_agg(reg) from reg), '[]'::json) as registry
  `;
}

function round(n: number) {
  return Math.round(n * 10) / 10;
}
