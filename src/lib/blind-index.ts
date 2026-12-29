import { createHmac } from "node:crypto";

/**
 * Blind index (ADR 0001): patient name, preferred name, and MRN are never stored in
 * plaintext in the index. Each field is normalized, cut into padded trigrams, and every
 * gram is turned into a keyed HMAC. A query goes through the same path, and patients are
 * scored by how many hashed grams they share with it.
 *
 * Three gram kinds, all hashed with distinct prefixes so they never collide:
 *  - "tri":  padded trigram of a token (typo tolerance + ranking by overlap)
 *  - "word": a whole token (lets the ranker tell "John" from "Johnson")
 *  - "full": the whole normalized field value (exact name / MRN match)
 *
 * Keys are derived per practice from one server secret, so a leaked index for one
 * practice can't be joined against another's.
 */

export type IndexedField = "name" | "preferred" | "mrn";
export type GramKind = "tri" | "word" | "full";

export interface IndexRow {
  field: IndexedField;
  kind: GramKind;
  gram: string;
}

export interface PatientIdentity {
  firstName: string;
  lastName: string;
  preferredName?: string | null;
  mrn: string;
}

export interface QueryGrams {
  /** Every hashed gram to look up (tri + word + full), deduplicated. */
  grams: string[];
  /** Number of distinct trigrams in the query: the denominator of coverage. */
  triCount: number;
  /** Number of distinct tokens in the query. */
  tokenCount: number;
}

const DEV_FALLBACK_KEY = "dev-only-blind-index-key-not-for-production";
let warned = false;

function masterKey(): string {
  const key = process.env.BLIND_INDEX_KEY;
  if (key) return key;
  if (process.env.VERCEL_ENV === "production" && !warned) {
    warned = true;
    console.warn("BLIND_INDEX_KEY is not set; using the dev fallback key");
  }
  return DEV_FALLBACK_KEY;
}

const scopeKeys = new Map<string, Buffer>();
function scopeKey(scope: string): Buffer {
  const cacheKey = `${masterKey()}\u0000${scope}`;
  let key = scopeKeys.get(cacheKey);
  if (!key) {
    key = createHmac("sha256", masterKey()).update(`practice:${scope}`).digest();
    scopeKeys.set(cacheKey, key);
  }
  return key;
}

/**
 * A key for another purpose (e.g. "events:query"), derived from the same secret but in a
 * separate namespace from the per-practice gram keys, so its hashes can never be joined
 * against patient_grams.
 */
export function purposeKey(purpose: string): Buffer {
  return createHmac("sha256", masterKey()).update(`purpose:${purpose}`).digest();
}

/** Keyed hash of one plaintext gram, 96 bits, base64url. */
export function hashGram(scope: string, kind: GramKind, gram: string): string {
  return createHmac("sha256", scopeKey(scope))
    .update(`${kind}:${gram}`)
    .digest()
    .subarray(0, 12)
    .toString("base64url");
}

/** Lowercase, strip accents, drop apostrophes, turn other punctuation into spaces. */
export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['\u2019`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function tokens(normalized: string): string[] {
  return normalized ? normalized.split(" ") : [];
}

/**
 * Padded trigrams of one token, pg_trgm style: "  tok ". With `prefix` the trailing
 * pad gram is dropped, so a half-typed last token ("thom") isn't penalized against
 * the full word ("thompson").
 */
export function tokenTrigrams(token: string, prefix = false): string[] {
  const padded = `  ${token}${prefix ? "" : " "}`;
  const out: string[] = [];
  for (let i = 0; i + 3 <= padded.length; i++) out.push(padded.slice(i, i + 3));
  return out;
}

/** Distinct plaintext trigrams of normalized text. Exposed for tests. */
export function trigrams(normalized: string, opts: { prefixLast?: boolean } = {}): string[] {
  const toks = tokens(normalized);
  const set = new Set<string>();
  toks.forEach((t, i) => {
    for (const g of tokenTrigrams(t, opts.prefixLast === true && i === toks.length - 1)) set.add(g);
  });
  return [...set];
}

/** Values indexed per field. Preferred name is indexed with the last name ("Kate O'Brien"). */
export function fieldValues(p: PatientIdentity): Record<IndexedField, string | null> {
  const preferred = p.preferredName?.trim();
  const hasPreferred = !!preferred && normalize(preferred) !== normalize(p.firstName);
  return {
    name: `${p.firstName} ${p.lastName}`,
    preferred: hasPreferred ? `${preferred} ${p.lastName}` : null,
    mrn: p.mrn,
  };
}

/** Index rows for one patient: only keyed hashes, never plaintext. */
export function indexRows(scope: string, p: PatientIdentity): IndexRow[] {
  const rows: IndexRow[] = [];
  const values = fieldValues(p);
  for (const field of Object.keys(values) as IndexedField[]) {
    const value = values[field];
    if (!value) continue;
    const norm = normalize(value);
    if (!norm) continue;
    for (const g of trigrams(norm)) rows.push({ field, kind: "tri", gram: hashGram(scope, "tri", g) });
    for (const t of new Set(tokens(norm))) rows.push({ field, kind: "word", gram: hashGram(scope, "word", t) });
    rows.push({ field, kind: "full", gram: hashGram(scope, "full", norm) });
  }
  return rows;
}

/** Trigram count per field: the precision denominator the ranker needs. */
export function gramCounts(rows: IndexRow[]): Partial<Record<IndexedField, number>> {
  const counts: Partial<Record<IndexedField, number>> = {};
  for (const r of rows) if (r.kind === "tri") counts[r.field] = (counts[r.field] ?? 0) + 1;
  return counts;
}

/** Hashed grams for a query typed into the bar. */
export function queryGrams(scope: string, query: string): QueryGrams {
  const norm = normalize(query);
  const toks = [...new Set(tokens(norm))];
  if (!norm) return { grams: [], triCount: 0, tokenCount: 0 };
  const tris = trigrams(norm, { prefixLast: true });
  const grams = new Set<string>();
  for (const g of tris) grams.add(hashGram(scope, "tri", g));
  for (const t of toks) grams.add(hashGram(scope, "word", t));
  grams.add(hashGram(scope, "full", norm));
  return { grams: [...grams], triCount: tris.length, tokenCount: toks.length };
}
