/**
 * Ranker: a pure function from candidate rows plus signals to scored, grouped, capped
 * results and a top-match strength. Kind-agnostic: patients come from the blind index,
 * pages and actions (later) from the registry; both describe their match the same way,
 * as gram overlap per field.
 *
 * Order rules (deck p105):
 *  1. Exact match (a whole field equals the query: full name, preferred name, MRN, label).
 *  2. Otherwise by score = text match + today boost + recent boost. The boosts are small,
 *     so they break near-ties (today's patient wins a tie) but never beat a clearly
 *     better text match.
 */

export type ResultKind = "patient" | "page" | "action";
export type Strength = "strong" | "weak";

export interface FieldMatch {
  field: string;
  /** Query trigrams found in this field. */
  shared: number;
  /** Trigrams the field has in total (precision denominator). */
  total: number;
  /** Query tokens that equal a whole word of this field. */
  words?: number;
  /** The whole normalized query equals the whole field. */
  full?: boolean;
}

export interface Candidate<T = unknown> {
  kind: ResultKind;
  id: string;
  label: string;
  detail?: string;
  matches: FieldMatch[];
  /** ISO time of today's appointment with this clinician, if any. */
  todayAt?: string | null;
  /** ISO time this clinician last opened it, if ever. */
  lastOpenedAt?: string | null;
  data?: T;
}

export interface RankedResult<T = unknown> extends Candidate<T> {
  score: number;
  /** Share of the query's trigrams explained by the best field (0..1). */
  coverage: number;
  exact: boolean;
  matchedField: string | null;
  reasons: string[];
}

export interface ResultGroup<T = unknown> {
  kind: ResultKind;
  results: RankedResult<T>[];
}

export interface RankInput<T = unknown> {
  queryTriCount: number;
  queryTokenCount: number;
  candidates: Candidate<T>[];
  now?: Date;
  caps?: Partial<Record<ResultKind, number>>;
}

export interface RankOutput<T = unknown> {
  groups: ResultGroup<T>[];
  top: RankedResult<T> | null;
  strength: Strength;
}

export const RANKER = {
  /** Candidates explaining less of the query than this are dropped as noise. */
  MIN_COVERAGE: 0.34,
  /**
   * Stricter floor per kind. Pages and actions are a small fixed vocabulary full of short
   * common words, so sharing only a word's first letters ("  i", " in") is noise there; a
   * miss falls through to Ask anyway. Patients keep the looser floor for typo tolerance.
   */
  MIN_COVERAGE_BY_KIND: { page: 0.6, action: 0.6 } as Partial<Record<ResultKind, number>>,
  COVERAGE_WEIGHT: 0.7,
  PRECISION_WEIGHT: 0.3,
  /** Bonus scaled by the share of query tokens that equal whole words. */
  WORD_BONUS: 0.1,
  TODAY_BOOST: 0.12,
  /** Max recent boost, decaying with a 7-day half-life. */
  RECENT_BOOST: 0.06,
  RECENT_HALF_LIFE_DAYS: 7,
  /** Strong match: top explains this much of the query... */
  STRONG_COVERAGE: 0.8,
  /** ...and leads the runner-up by at least this much (or is the only exact match). */
  STRONG_MARGIN: 0.1,
  DEFAULT_CAPS: { patient: 5, page: 3, action: 3 } as Record<ResultKind, number>,
};

const KIND_ORDER: ResultKind[] = ["patient", "page", "action"];

function scoreCandidate<T>(c: Candidate<T>, input: RankInput<T>, now: Date): RankedResult<T> | null {
  const q = Math.max(1, input.queryTriCount);
  const tokens = Math.max(1, input.queryTokenCount);
  const reasons: string[] = [];
  const perField = c.matches.map((m) => {
    const coverage = m.full ? 1 : Math.min(1, m.shared / q);
    const precision = m.full ? 1 : m.total > 0 ? Math.min(1, m.shared / m.total) : 0;
    const words = Math.min(1, (m.words ?? 0) / tokens);
    const text =
      RANKER.COVERAGE_WEIGHT * coverage + RANKER.PRECISION_WEIGHT * precision + RANKER.WORD_BONUS * words;
    return { field: m.field, full: !!m.full, coverage, text };
  });
  const exact = perField.some((f) => f.full);
  // Best field: an exact one if any, else the highest text score.
  const best = perField.reduce<(typeof perField)[number] | null>((acc, f) => {
    if (!acc) return f;
    if (f.full !== acc.full) return f.full ? f : acc;
    return f.text > acc.text ? f : acc;
  }, null) ?? { field: null, full: false, coverage: 0, text: 0 };

  const floor = RANKER.MIN_COVERAGE_BY_KIND[c.kind] ?? RANKER.MIN_COVERAGE;
  if (!exact && best.coverage < floor) return null;
  if (exact) reasons.push(`exact ${best.field}`);
  else reasons.push(`${Math.round(best.coverage * 100)}% of query in ${best.field}`);

  let score = best.text;
  if (c.todayAt) {
    score += RANKER.TODAY_BOOST;
    reasons.push("today");
  }
  if (c.lastOpenedAt) {
    const ageDays = Math.max(0, (now.getTime() - new Date(c.lastOpenedAt).getTime()) / 86_400_000);
    const boost = RANKER.RECENT_BOOST * Math.pow(0.5, ageDays / RANKER.RECENT_HALF_LIFE_DAYS);
    if (boost > 0.005) {
      score += boost;
      reasons.push("recent");
    }
  }

  return { ...c, score: round(score), coverage: round(best.coverage), exact, matchedField: best.field, reasons };
}

function round(n: number) {
  return Math.round(n * 1000) / 1000;
}

/** Ordering shared by every group and by the top-match pick. */
export function compareRanked(a: RankedResult, b: RankedResult): number {
  if (a.exact !== b.exact) return a.exact ? -1 : 1;
  if (b.score !== a.score) return b.score - a.score;
  if (!!a.todayAt !== !!b.todayAt) return a.todayAt ? -1 : 1;
  return a.label.localeCompare(b.label);
}

export function strengthOf(top: RankedResult | null, runnerUp: RankedResult | null): Strength {
  if (!top || top.coverage < RANKER.STRONG_COVERAGE) return "weak";
  if (!runnerUp) return "strong";
  if (top.exact && !runnerUp.exact) return "strong";
  return top.score - runnerUp.score >= RANKER.STRONG_MARGIN ? "strong" : "weak";
}

export function rank<T>(input: RankInput<T>): RankOutput<T> {
  const now = input.now ?? new Date();
  const caps = { ...RANKER.DEFAULT_CAPS, ...input.caps };
  const scored = input.candidates
    .map((c) => scoreCandidate(c, input, now))
    .filter((r): r is RankedResult<T> => r !== null)
    .sort(compareRanked);

  const top = scored[0] ?? null;
  const strength = strengthOf(top, scored[1] ?? null);

  const groups: ResultGroup<T>[] = [];
  for (const kind of KIND_ORDER) {
    const results = scored.filter((r) => r.kind === kind).slice(0, caps[kind]);
    if (results.length) groups.push({ kind, results });
  }
  // The group holding the top match goes first, so the first row the bar highlights is the top match.
  groups.sort((a, b) => compareRanked(a.results[0], b.results[0]));

  return { groups, top, strength };
}
