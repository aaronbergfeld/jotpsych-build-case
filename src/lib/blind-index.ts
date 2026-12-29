import { createHmac, randomBytes } from "node:crypto";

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
 *
 * Index formats (IndexConfig, picked by BLIND_INDEX_FORMAT; see ADR 0001 and
 * `pnpm attack:sim` for the leak measurements behind them):
 *  - v1: tri + word + full, 96-bit hashes, per-field trigram counts in patients.gram_counts.
 *  - v2 (default): tri only, no gram_counts. The `word` and `full` hashes are exact-token and
 *        exact-name equality, which is what a frequency or chosen-plaintext attacker exploits
 *        most; v2 drops them. The index is only a candidate generator: search re-scores the
 *        decrypted candidates from plaintext (verifyMatches), so ranking inputs are the same.
 *  Truncation (`bits`) and dummy padding (`padTo`) are supported for experiments, but the
 *  simulation showed they don't buy enough to ship (ADR 0001).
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

export interface IndexConfig {
  /** Gram kinds written to, and looked up in, the index. */
  kinds: readonly GramKind[];
  /** Bits kept from each HMAC (8..96). Below ~16 bits distinct grams share buckets on purpose. */
  bits: number;
  /** Pad each field's tri rows up to a multiple of this with random dummy grams (0 = off). */
  padTo: number;
  /** Write per-field trigram counts to patients.gram_counts. */
  gramCounts: boolean;
}

export type IndexFormat = "v1" | "v2";

export const INDEX_FORMATS: Record<IndexFormat, IndexConfig> = {
  v1: { kinds: ["tri", "word", "full"], bits: 96, padTo: 0, gramCounts: true },
  v2: { kinds: ["tri"], bits: 96, padTo: 0, gramCounts: false },
};

export const DEFAULT_INDEX_FORMAT: IndexFormat = "v2";

export function parseIndexFormat(v: string | undefined | null): IndexFormat {
  return v === "v1" || v === "v2" ? v : DEFAULT_INDEX_FORMAT;
}

/** The format this process writes and queries (BLIND_INDEX_FORMAT, default v2). */
export function activeIndexConfig(): IndexConfig {
  return INDEX_FORMATS[parseIndexFormat(process.env.BLIND_INDEX_FORMAT)];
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

/**
 * Index key versions (#12). Version 1 is the key the index has always used, HMAC(master,
 * "practice:<id>"); version n > 1 is HMAC(master, "practice:<id>:v<n>"). Rotating a practice
 * to a new version re-hashes its index with an unrelated key (`pnpm rotate-key`), with no new
 * secret to store. practices.index_key_version says which version search reads.
 */
export const FIRST_KEY_VERSION = 1;

const scopeKeys = new Map<string, Buffer>();
function scopeKey(scope: string, version = FIRST_KEY_VERSION): Buffer {
  const cacheKey = `${masterKey()}\u0000${scope}\u0000${version}`;
  let key = scopeKeys.get(cacheKey);
  if (!key) {
    const label = version === FIRST_KEY_VERSION ? `practice:${scope}` : `practice:${scope}:v${version}`;
    key = createHmac("sha256", masterKey()).update(label).digest();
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

/** Keep the first `bits` bits of a digest (zeroing the rest of the last byte), base64url. */
export function truncateDigest(digest: Buffer, bits: number): string {
  const b = Math.max(1, Math.min(96, Math.floor(bits)));
  const out = Buffer.from(digest.subarray(0, Math.ceil(b / 8)));
  if (b % 8) out[out.length - 1] &= (0xff << (8 - (b % 8))) & 0xff;
  return out.toString("base64url");
}

/** Keyed hash of one plaintext gram, base64url. 96 bits by default, key version 1 by default. */
export function hashGram(scope: string, kind: GramKind, gram: string, bits = 96, keyVersion = FIRST_KEY_VERSION): string {
  return truncateDigest(createHmac("sha256", scopeKey(scope, keyVersion)).update(`${kind}:${gram}`).digest(), bits);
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

export interface IndexOpts {
  /** Randomness for dummy grams (tests and the attack simulation pass a seeded one). */
  random?: () => number;
  /** Index key version to hash with (default 1). */
  keyVersion?: number;
}

function randomHash(bits: number, random?: () => number): string {
  const bytes = random
    ? Buffer.from(Array.from({ length: 12 }, () => Math.floor(random() * 256)))
    : randomBytes(12);
  return truncateDigest(bytes, bits);
}

/**
 * Index rows for one patient: only keyed hashes, never plaintext. Rows are unique per
 * (field, gram), matching the table's primary key: with truncated hashes two grams of one
 * field can share a bucket, and then only one row is written.
 */
export function indexRows(
  scope: string,
  p: PatientIdentity,
  cfg: IndexConfig = activeIndexConfig(),
  opts: IndexOpts = {},
): IndexRow[] {
  const rows: IndexRow[] = [];
  const values = fieldValues(p);
  const kinds = new Set(cfg.kinds);
  for (const field of Object.keys(values) as IndexedField[]) {
    const value = values[field];
    if (!value) continue;
    const norm = normalize(value);
    if (!norm) continue;
    const seen = new Set<string>();
    const add = (kind: GramKind, gram: string) => {
      if (seen.has(gram)) return;
      seen.add(gram);
      rows.push({ field, kind, gram });
    };
    const v = opts.keyVersion ?? FIRST_KEY_VERSION;
    if (kinds.has("tri")) for (const g of trigrams(norm)) add("tri", hashGram(scope, "tri", g, cfg.bits, v));
    if (kinds.has("word")) for (const t of new Set(tokens(norm))) add("word", hashGram(scope, "word", t, cfg.bits, v));
    if (kinds.has("full")) add("full", hashGram(scope, "full", norm, cfg.bits, v));
    if (cfg.padTo > 0 && kinds.has("tri")) {
      const tri = rows.filter((r) => r.field === field && r.kind === "tri").length;
      const target = Math.ceil(tri / cfg.padTo) * cfg.padTo;
      // Dummies look like any other tri row. Capped tries: at low bits a field can't always
      // find enough free buckets, which is fine (it's padding, not a contract).
      for (let n = tri, tries = 0; n < target && tries < 64 * cfg.padTo; tries++) {
        const before = seen.size;
        add("tri", randomHash(cfg.bits, opts.random));
        if (seen.size > before) n++;
      }
    }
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
export function queryGrams(
  scope: string,
  query: string,
  cfg: IndexConfig = activeIndexConfig(),
  keyVersion = FIRST_KEY_VERSION,
): QueryGrams {
  const norm = normalize(query);
  const toks = [...new Set(tokens(norm))];
  if (!norm) return { grams: [], triCount: 0, tokenCount: 0 };
  const tris = trigrams(norm, { prefixLast: true });
  const kinds = new Set(cfg.kinds);
  const grams = new Set<string>();
  if (kinds.has("tri")) for (const g of tris) grams.add(hashGram(scope, "tri", g, cfg.bits, keyVersion));
  if (kinds.has("word")) for (const t of toks) grams.add(hashGram(scope, "word", t, cfg.bits, keyVersion));
  if (kinds.has("full")) grams.add(hashGram(scope, "full", norm, cfg.bits, keyVersion));
  return { grams: [...grams], triCount: tris.length, tokenCount: toks.length };
}

/** A field's overlap with a query, computed from plaintext (same shape as ranker FieldMatch). */
export interface VerifiedMatch {
  field: IndexedField;
  shared: number;
  total: number;
  words: number;
  full: boolean;
}

/**
 * Re-score a decrypted candidate against the query from plaintext, server-side. Gives exactly
 * what the v1 SQL counts from 96-bit hashes (shared trigrams, whole-word hits, exact field,
 * field trigram total), so ranking doesn't depend on the index format: a truncated index can
 * return false-positive candidates (they come back with no matches and are dropped) and needs
 * no word/full hashes or gram_counts.
 */
export function verifyMatches(p: PatientIdentity, query: string): VerifiedMatch[] {
  const qNorm = normalize(query);
  if (!qNorm) return [];
  const qTris = trigrams(qNorm, { prefixLast: true });
  const qToks = [...new Set(tokens(qNorm))];
  const out: VerifiedMatch[] = [];
  const values = fieldValues(p);
  for (const field of Object.keys(values) as IndexedField[]) {
    const value = values[field];
    if (!value) continue;
    const norm = normalize(value);
    if (!norm) continue;
    const tris = new Set(trigrams(norm));
    const toks = new Set(tokens(norm));
    const shared = qTris.filter((g) => tris.has(g)).length;
    const words = qToks.filter((t) => toks.has(t)).length;
    const full = norm === qNorm;
    if (shared || words || full) out.push({ field, shared, total: tris.size, words, full });
  }
  return out;
}
