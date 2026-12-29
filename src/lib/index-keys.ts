import { activeIndexConfig, queryGrams, type IndexConfig, type QueryGrams } from "@/lib/blind-index";

/**
 * Index key versions on the read path (#12). Search hashes the query in the app before its one
 * SQL round trip, but the practice's current key version lives in the database
 * (practices.index_key_version) and changes when a rotation flips. So search hashes the query
 * under the last version it saw for the practice AND the one after it, and the SQL keeps only
 * the grams of the version that is current inside that statement. A flip therefore costs no
 * extra round trip; the response reports the current version, which updates the hint. Only a
 * cold or far-behind hint (e.g. a practice rotated twice since this process last searched it)
 * costs one retry.
 */

const hints = new Map<string, number>();

export function keyVersionHint(practiceId: string): number {
  return hints.get(practiceId) ?? 1;
}

export function rememberKeyVersion(practiceId: string, version: number | null | undefined) {
  if (typeof version === "number" && Number.isInteger(version) && version > 0) hints.set(practiceId, version);
}

/** Query grams for several key versions; keyVersions[i] is the version of grams[i]. */
export interface VersionedQueryGrams extends QueryGrams {
  keyVersions: number[];
  /** The versions hashed. */
  tried: number[];
}

export function versionedQueryGrams(
  practiceId: string,
  query: string,
  versions: number[],
  cfg: IndexConfig = activeIndexConfig(),
): VersionedQueryGrams {
  const tried = [...new Set(versions)];
  const per = tried.map((v) => ({ v, q: queryGrams(practiceId, query, cfg, v) }));
  return {
    grams: per.flatMap((x) => x.q.grams),
    keyVersions: per.flatMap((x) => x.q.grams.map(() => x.v)),
    triCount: per[0]?.q.triCount ?? 0,
    tokenCount: per[0]?.q.tokenCount ?? 0,
    tried,
  };
}

/** Versions to hash a query under for this practice: the hint and the one after it. */
export function readVersions(practiceId: string): number[] {
  const v = keyVersionHint(practiceId);
  return [v, v + 1];
}
