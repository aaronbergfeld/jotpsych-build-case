import { sql } from "@/lib/db";
import { activeIndexConfig, fieldValues, hashGram, normalize, queryGrams, tokens } from "@/lib/blind-index";
import { decryptPatient } from "@/lib/patients";
import { decideNorm, queryHash } from "@/lib/event-privacy";
import type { ClientEvent } from "@/lib/events";

/**
 * Event log (append-only). Server-only. Takes validated client events, applies the privacy
 * rules (hash the query, keep a norm only for safe zero-result queries, drop the raw text),
 * and writes the batch in one insert. Events for a clinician outside the given practice are
 * dropped by the join.
 */

interface EventRow {
  name: string;
  variant: string;
  practice_id: string;
  clinician_id: string;
  query_hash: string | null;
  query_norm: string | null;
  result_kind: string | null;
  result_id: string | null;
  props: Record<string, unknown>;
}

/** Does any query word (or the whole query) match a patient name word in this practice? */
async function matchesPatientName(practiceId: string, query: string): Promise<boolean> {
  const norm = normalize(query);
  const qToks = [...new Set(tokens(norm))];
  if (!qToks.length) return false;
  // The practice's current index key version (#12). Read first, not guessed: a wrong version
  // would make every query look name-free and let a name into query_norm.
  const [kv] = (await sql`select index_key_version as v from practices where id = ${practiceId}`) as { v: number }[];
  if (!kv) return false;
  const cfg = activeIndexConfig();
  if (cfg.kinds.includes("word")) {
    // v1: whole-word and full-value hashes answer it in the index.
    const grams = qToks.map((t) => hashGram(practiceId, "word", t, cfg.bits, kv.v));
    grams.push(hashGram(practiceId, "full", norm, cfg.bits, kv.v));
    const rows = await sql`
      select 1 from patient_grams
      where practice_id = ${practiceId} and key_version = ${kv.v} and field in ('name', 'preferred') and kind in ('word', 'full')
        and gram = any(${grams}::text[])
      limit 1`;
    return rows.length > 0;
  }
  // Trigram-only index (v2): a patient holding a query word holds all of its trigrams, so take
  // the patients sharing the most query trigrams, decrypt them, and compare words in plaintext.
  const q = queryGrams(practiceId, query, cfg, kv.v);
  const rows = (await sql`
    select p.id, p.enc from (
      select patient_id, count(*) as n from patient_grams
      where practice_id = ${practiceId} and key_version = ${kv.v} and field in ('name', 'preferred') and gram = any(${q.grams}::text[])
      group by patient_id order by n desc limit 100
    ) c join patients p on p.id = c.patient_id`) as { id: string; enc: string }[];
  return rows.some((r) => {
    const p = decryptPatient(r.id, r.enc);
    return Object.entries(fieldValues(p)).some(([field, value]) => {
      if (field === "mrn" || !value) return false;
      const vNorm = normalize(value);
      const vToks = new Set(tokens(vNorm));
      return vNorm === norm || qToks.some((t) => vToks.has(t));
    });
  });
}

export async function toRow(e: ClientEvent): Promise<EventRow> {
  const q = e.query ?? "";
  let norm: string | null = null;
  if (e.name === "zero_results" && q) {
    // Cheap pure checks first; the blind-index lookup runs only for queries that pass them.
    const pre = decideNorm(q);
    if (pre.store) {
      const final = decideNorm(q, { matchesPatientName: await matchesPatientName(e.practiceId, q) });
      norm = final.store ? final.norm : null;
    }
  }
  return {
    name: e.name,
    variant: e.variant,
    practice_id: e.practiceId,
    clinician_id: e.clinicianId,
    query_hash: q ? queryHash(q) : null,
    query_norm: norm,
    result_kind: e.resultKind ?? null,
    result_id: e.resultId ?? null,
    props: e.props ?? {},
  };
}

export async function recordEvents(events: ClientEvent[]): Promise<number> {
  const rows = await Promise.all(events.map(toRow));
  const inserted = await sql`
    insert into events (name, variant, practice_id, clinician_id, query_hash, query_norm, result_kind, result_id, props)
    select e.name, e.variant, e.practice_id, e.clinician_id, e.query_hash, e.query_norm, e.result_kind, e.result_id,
           coalesce(e.props, '{}'::jsonb)
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as e(
      name text, variant text, practice_id text, clinician_id text, query_hash text, query_norm text,
      result_kind text, result_id text, props jsonb)
    join clinicians c on c.id = e.clinician_id and c.practice_id = e.practice_id
    returning id`;
  return inserted.length;
}

// ---- Readout -------------------------------------------------------------------------

export interface VariantStats {
  variant: string;
  counts: Record<string, number>;
  /** zero_results / query_typed: share of settled queries that showed nothing. */
  zeroRate: number | null;
  /** result_selected / bar_opened: share of opens that ended in opening a result. */
  selectRate: number | null;
}

export interface ZeroResultRow {
  createdAt: string;
  variant: string;
  practiceId: string;
  queryNorm: string | null;
  hashPrefix: string | null;
}

export interface MissRow {
  label: string;
  stored: boolean;
  count: number;
}

export interface Readout {
  total: number;
  byVariant: VariantStats[];
  recentZero: ZeroResultRow[];
  topMisses: MissRow[];
}

const ratio = (num: number, den: number) => (den > 0 ? num / den : null);

export async function readout(): Promise<Readout> {
  const [counts, recent, misses] = await Promise.all([
    sql`select coalesce(variant, 'none') as variant, name, count(*)::int as n from events group by 1, 2`,
    sql`select created_at, coalesce(variant, 'none') as variant, practice_id, query_norm, left(query_hash, 8) as hash_prefix
        from events where name = 'zero_results' order by created_at desc limit 25`,
    sql`select coalesce(query_norm, left(query_hash, 8)) as label, bool_or(query_norm is not null) as stored,
               count(*)::int as n
        from events where name = 'zero_results' and query_hash is not null
        group by query_hash, query_norm order by n desc, label limit 10`,
  ]);

  const byVariant = new Map<string, Record<string, number>>();
  let total = 0;
  for (const r of counts as { variant: string; name: string; n: number }[]) {
    const c = byVariant.get(r.variant) ?? {};
    c[r.name] = r.n;
    byVariant.set(r.variant, c);
    total += r.n;
  }
  const all: Record<string, number> = {};
  for (const c of byVariant.values()) for (const [k, v] of Object.entries(c)) all[k] = (all[k] ?? 0) + v;
  const stats = (variant: string, c: Record<string, number>): VariantStats => ({
    variant,
    counts: c,
    zeroRate: ratio(c.zero_results ?? 0, c.query_typed ?? 0),
    selectRate: ratio(c.result_selected ?? 0, c.bar_opened ?? 0),
  });

  return {
    total,
    byVariant: [...[...byVariant.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([v, c]) => stats(v, c)), stats("all", all)],
    recentZero: (recent as { created_at: string; variant: string; practice_id: string; query_norm: string | null; hash_prefix: string | null }[]).map(
      (r) => ({
        createdAt: new Date(r.created_at).toISOString(),
        variant: r.variant,
        practiceId: r.practice_id,
        queryNorm: r.query_norm,
        hashPrefix: r.hash_prefix,
      }),
    ),
    topMisses: (misses as { label: string; stored: boolean; n: number }[]).map((r) => ({ label: r.label, stored: r.stored, count: r.n })),
  };
}
