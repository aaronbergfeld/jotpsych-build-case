// Search eval: runs the hand-written golden set (evals/search-golden.json) through search()
// in process, against the real database, and reports top-1 / top-3 accuracy per category plus
// median and p95 serverMs. Writes evals/results/search-<label>.json.
// Run: pnpm eval:search [--label before] [--golden path] [--category phrasing] [--verbose]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CLINICIANS } from "../src/lib/demo";
import { search, type SearchResponse, type SearchResult } from "../src/lib/search";

export interface GoldenQuery {
  q: string;
  clinician: string;
  /** Result id that should rank first: a registry key or a patient id. */
  expect: string;
  /** Other ids that count as a correct answer. */
  alsoAccept?: string[];
  kind: "page" | "action" | "patient";
  category: string;
  /** Opening anything directly would be wrong (Enter should ask Jot); expect is then "ask". */
  expectWeak?: boolean;
  note?: string;
}

export interface GoldenSet {
  version: number;
  queries: GoldenQuery[];
}

export interface QueryOutcome {
  q: string;
  category: string;
  clinician: string;
  expect: string;
  /** 1-based rank of the first accepted id in the flattened results, or null. */
  rank: number | null;
  top1: boolean;
  top3: boolean;
  got: string[];
  strength: SearchResponse["strength"];
  serverMs: number;
}

export interface Bucket {
  n: number;
  top1: number;
  top3: number;
}

export interface SearchEvalReport {
  label: string;
  at: string;
  n: number;
  overall: Bucket;
  byCategory: Record<string, Bucket>;
  latency: { medianMs: number; p95Ms: number };
  /** Strong-match threshold data. Enter opens a strong top-1 directly, so strong + wrong is the dangerous case. */
  strength: { strong: number; strongWrong: number; weak: number; weakTop1: number };
  outcomes: QueryOutcome[];
}

export interface RunOpts {
  label?: string;
  /** Only run these categories. */
  categories?: string[];
  /** Warm-up queries (not measured) so the first cold DB round trip doesn't skew p95. */
  warmup?: number;
}

const practiceOf = new Map<string, string>(CLINICIANS.map((c) => [c.id, c.practiceId]));

/** All results across groups in the order the bar ranks them (same rule as ranker.compareRanked). */
export function flatten(res: SearchResponse): SearchResult[] {
  return res.groups
    .flatMap((g) => g.results)
    .sort((a, b) => {
      if (a.exact !== b.exact) return a.exact ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      if (!!a.todayAt !== !!b.todayAt) return a.todayAt ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
}

export function scoreQuery(g: GoldenQuery, res: SearchResponse): QueryOutcome {
  const ids = flatten(res).map((r) => r.id);
  const accepted = new Set([g.expect, ...(g.alsoAccept ?? [])]);
  const idx = ids.findIndex((id) => accepted.has(id));
  const rank = idx < 0 ? null : idx + 1;
  return {
    q: g.q,
    category: g.category,
    clinician: g.clinician,
    expect: g.expect,
    rank,
    top1: rank === 1,
    top3: rank !== null && rank <= 3,
    got: ids.slice(0, 3),
    strength: res.strength,
    serverMs: res.serverMs,
  };
}

export function percentile(xs: number[], p: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i];
}

export function summarize(label: string, outcomes: QueryOutcome[]): SearchEvalReport {
  const bucket = (os: QueryOutcome[]): Bucket => ({
    n: os.length,
    top1: os.filter((o) => o.top1).length,
    top3: os.filter((o) => o.top3).length,
  });
  const byCategory: Record<string, Bucket> = {};
  for (const cat of [...new Set(outcomes.map((o) => o.category))]) {
    byCategory[cat] = bucket(outcomes.filter((o) => o.category === cat));
  }
  const ms = outcomes.map((o) => o.serverMs);
  return {
    label,
    at: new Date().toISOString(),
    n: outcomes.length,
    overall: bucket(outcomes),
    byCategory,
    latency: { medianMs: percentile(ms, 50), p95Ms: percentile(ms, 95) },
    strength: {
      strong: outcomes.filter((o) => o.strength === "strong").length,
      strongWrong: outcomes.filter((o) => o.strength === "strong" && !o.top1).length,
      weak: outcomes.filter((o) => o.strength === "weak").length,
      weakTop1: outcomes.filter((o) => o.strength === "weak" && o.top1).length,
    },
    outcomes,
  };
}

/** Runs each golden query sequentially (so latency is per query, not contended). */
export async function runSearchEval(golden: GoldenSet, opts: RunOpts = {}): Promise<SearchEvalReport> {
  const queries = opts.categories?.length
    ? golden.queries.filter((g) => opts.categories!.includes(g.category))
    : golden.queries;
  const run = (g: GoldenQuery) => {
    const practiceId = practiceOf.get(g.clinician);
    if (!practiceId) throw new Error(`unknown clinician ${g.clinician} in golden query "${g.q}"`);
    return search({ practiceId, clinicianId: g.clinician, query: g.q });
  };
  for (const g of queries.slice(0, opts.warmup ?? 3)) await run(g);
  const outcomes: QueryOutcome[] = [];
  for (const g of queries) outcomes.push(scoreQuery(g, await run(g)));
  return summarize(opts.label ?? "adhoc", outcomes);
}

const pct = (k: number, n: number) => (n ? `${((100 * k) / n).toFixed(0)}%` : "-");

export function formatReport(r: SearchEvalReport, verbose = false): string {
  const rows = [["category", "n", "top-1", "top-3"]];
  for (const [cat, b] of Object.entries(r.byCategory)) rows.push([cat, String(b.n), pct(b.top1, b.n), pct(b.top3, b.n)]);
  rows.push(["ALL", String(r.overall.n), pct(r.overall.top1, r.overall.n), pct(r.overall.top3, r.overall.n)]);
  const w = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  const lines = rows.map((row) => row.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join("  "));
  lines.splice(1, 0, w.map((n) => "-".repeat(n)).join("  "));
  lines.push("", `serverMs  median ${r.latency.medianMs}  p95 ${r.latency.p95Ms}  (label: ${r.label})`);
  const st = r.strength;
  lines.push(
    `strength  strong ${st.strong} (wrong top-1: ${st.strongWrong}, opened directly on Enter)  weak ${st.weak} (top-1 right anyway: ${st.weakTop1}; Enter asks Jot)`,
  );
  for (const o of r.outcomes.filter((x) => x.strength === "strong" && !x.top1)) {
    lines.push(`  STRONG BUT WRONG [${o.category}] "${o.q}" want ${o.expect}, got ${o.got[0] ?? "(none)"}`);
  }
  const misses = r.outcomes.filter((o) => !o.top1);
  if (misses.length) {
    lines.push("", "misses (top-1):");
    for (const o of verbose ? misses : misses.slice(0, 40)) {
      lines.push(`  [${o.category}] "${o.q}" want ${o.expect}, rank ${o.rank ?? "-"}, got ${o.got.join(", ") || "(none)"}`);
    }
  }
  return lines.join("\n");
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const goldenPath = resolve(arg("golden") ?? `${here}/search-golden.json`);
  const label = arg("label") ?? "adhoc";
  const golden = JSON.parse(readFileSync(goldenPath, "utf8")) as GoldenSet;
  const category = arg("category");
  const report = await runSearchEval(golden, { label, categories: category ? category.split(",") : undefined });
  console.log(formatReport(report, process.argv.includes("--verbose")));
  const out = `${here}/results/search-${label}.json`;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
  console.log(`\nwrote ${out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
