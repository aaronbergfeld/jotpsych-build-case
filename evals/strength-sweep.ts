// Strong-match calibration (#13). Runs search once per query on the golden and held-out sets,
// keeps each query's top two results, then recomputes the strong/weak rule offline for every
// parameter set in a grid (no DB per config). Writes evals/results/strength-sweep.json.
// Run: pnpm eval:strength [--from-capture]   (--from-capture reuses the last capture, no DB)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CLINICIANS } from "../src/lib/demo";
import { registryQuery } from "../src/lib/registry";
import { DEFAULT_STRENGTH_RULE, strengthOf, type StrengthRule } from "../src/lib/ranker";
import { flatten, type GoldenQuery, type GoldenSet } from "./search-eval";

const here = dirname(fileURLToPath(import.meta.url));
const capturePath = `${here}/results/strength-capture.json`;

type Top = { id: string; kind: "patient" | "page" | "action"; coverage: number; exact: boolean; score: number };
export interface Captured {
  set: "golden" | "holdout";
  q: string;
  category: string;
  accepted: string[];
  expectWeak: boolean;
  queryChars: number;
  top: Top | null;
  runnerUp: Top | null;
}

async function capture(): Promise<Captured[]> {
  const { search } = await import("../src/lib/search");
  const practiceOf = new Map<string, string>(CLINICIANS.map((c) => [c.id, c.practiceId]));
  const out: Captured[] = [];
  for (const set of ["golden", "holdout"] as const) {
    const file = set === "golden" ? "search-golden.json" : "search-holdout.json";
    const golden = JSON.parse(readFileSync(`${here}/${file}`, "utf8")) as GoldenSet;
    for (const g of golden.queries as GoldenQuery[]) {
      const res = await search({ practiceId: practiceOf.get(g.clinician)!, clinicianId: g.clinician, query: g.q });
      const [a, b] = flatten(res);
      const pick = (r: typeof a | undefined): Top | null =>
        r ? { id: r.id, kind: r.kind, coverage: r.coverage, exact: r.exact, score: r.score } : null;
      out.push({
        set,
        q: g.q,
        category: g.category,
        accepted: g.expectWeak ? [] : [g.expect, ...(g.alsoAccept ?? [])],
        expectWeak: !!g.expectWeak,
        queryChars: registryQuery(g.q).norm.replace(/ /g, "").length,
        top: pick(a),
        runnerUp: pick(b),
      });
    }
  }
  return out;
}

export interface SetMetrics {
  n: number;
  strong: number;
  /** Strong, a right answer exists, but top-1 isn't it: Enter opens the wrong thing. */
  strongWrong: number;
  /** Strong on a query where opening anything is wrong. */
  strongOnExpectWeak: number;
  /** Weak although top-1 was right: an Ask that wasn't needed. */
  unneededAsk: number;
}

export function measure(rows: Captured[], rule: StrengthRule): SetMetrics {
  const m: SetMetrics = { n: rows.length, strong: 0, strongWrong: 0, strongOnExpectWeak: 0, unneededAsk: 0 };
  for (const r of rows) {
    const strong = strengthOf(r.top, r.runnerUp, rule, r.queryChars) === "strong";
    const right = !!r.top && r.accepted.includes(r.top.id);
    if (strong) {
      m.strong++;
      if (r.expectWeak) m.strongOnExpectWeak++;
      else if (!right) m.strongWrong++;
    } else if (right) m.unneededAsk++;
  }
  return m;
}

const COVS = [0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95];
const MARGINS = [0, 0.025, 0.05, 0.075, 0.1, 0.125, 0.15, 0.2];

function* grid(): Generator<StrengthRule & { name: string; perKind: boolean }> {
  for (const minQueryChars of [0, 3])
  for (const exactRule of [true, false])
    for (const minMargin of MARGINS) {
      const tag = `${exactRule ? "exact on " : "exact off"} minChars ${minQueryChars}`;
      for (const minCoverage of COVS)
        yield { name: `cov ${minCoverage} margin ${minMargin} ${tag}`, perKind: false, minCoverage, minMargin, exactRule, minQueryChars };
      // Per kind: patients vs pages/actions get separate coverage floors.
      for (const pc of COVS)
        for (const rc of COVS) {
          if (pc === rc) continue;
          yield {
            name: `cov patient ${pc} / page+action ${rc} margin ${minMargin} ${tag}`,
            perKind: true,
            minCoverage: pc,
            minCoverageByKind: { page: rc, action: rc },
            minMargin,
            exactRule,
            minQueryChars,
          };
        }
    }
}

const COST_WRONG = 50;

async function main() {
  const rows: Captured[] =
    process.argv.includes("--from-capture") && existsSync(capturePath)
      ? JSON.parse(readFileSync(capturePath, "utf8"))
      : await capture();
  writeFileSync(capturePath, JSON.stringify(rows, null, 2) + "\n");
  const golden = rows.filter((r) => r.set === "golden");
  const holdout = rows.filter((r) => r.set === "holdout");
  const dangerous = (m: SetMetrics) => m.strongWrong + m.strongOnExpectWeak;

  const results = [...grid()].map((cfg) => {
    const g = measure(golden, cfg);
    const h = measure(holdout, cfg);
    return { ...cfg, golden: g, holdout: h, cost: COST_WRONG * dangerous(g) + g.unneededAsk };
  });
  type Row = (typeof results)[number];
  const find = (minCoverage: number, minMargin: number, minQueryChars: number) =>
    results.find((r) => !r.perKind && r.exactRule && r.minCoverage === minCoverage && r.minMargin === minMargin && r.minQueryChars === minQueryChars)!;
  // The rule before #13 (no short-query guard).
  const before = find(DEFAULT_STRENGTH_RULE.minCoverage, DEFAULT_STRENGTH_RULE.minMargin, 0);
  // Some held-out danger may be out of reach of every config (no runner-up, full coverage):
  // the constraint is then "no more than the floor", and the residual is listed.
  const holdoutFloor = Math.min(...results.map((r) => dangerous(r.holdout)));
  const feasible = results
    .filter((r) => dangerous(r.golden) === 0 && dangerous(r.holdout) === holdoutFloor)
    .sort(
      (a, b) =>
        a.cost - b.cost ||
        Number(a.perKind) - Number(b.perKind) ||
        b.minCoverage - a.minCoverage ||
        b.minMargin - a.minMargin ||
        Number(b.exactRule) - Number(a.exactRule),
    );
  const best = feasible[0];
  const shipped = find(DEFAULT_STRENGTH_RULE.minCoverage, DEFAULT_STRENGTH_RULE.minMargin, DEFAULT_STRENGTH_RULE.minQueryChars);

  const fmt = (r: Row) => {
    const g = r.golden;
    const h = r.holdout;
    return `${r.name.padEnd(64)} | golden strong ${String(g.strong).padStart(2)} wrong ${g.strongWrong} unneededAsk ${String(g.unneededAsk).padStart(2)} | holdout strong ${String(h.strong).padStart(2)} wrong ${h.strongWrong} onExpectWeak ${h.strongOnExpectWeak} unneededAsk ${String(h.unneededAsk).padStart(2)} | cost ${r.cost}`;
  };
  const dangerList = (r: Row) =>
    rows
      .filter((x) => strengthOf(x.top, x.runnerUp, r, x.queryChars) === "strong" && !(x.top && x.accepted.includes(x.top.id)))
      .map((x) => `${x.set}:"${x.q}"->${x.top?.id}`);
  console.log(`golden n=${golden.length}  holdout n=${holdout.length} (${holdout.filter((r) => r.expectWeak).length} expectWeak)  configs ${results.length}\n`);
  console.log("BEFORE   " + fmt(before) + "\n         dangerous: " + dangerList(before).join(", "));
  console.log("SHIPPED  " + fmt(shipped) + "\n         dangerous: " + dangerList(shipped).join(", "));
  console.log(`held-out dangerous floor over all configs: ${holdoutFloor}`);
  console.log("BEST     " + (best ? fmt(best) + "\n         dangerous: " + dangerList(best).join(", ") : "(none feasible)"));
  for (const mc of [0, 3]) {
    console.log(`\nuniform, exact on, minChars ${mc}:`);
    for (const r of results.filter((x) => !x.perKind && x.exactRule && x.minQueryChars === mc && [0.05, 0.075, 0.1, 0.15].includes(x.minMargin)))
      console.log("  " + fmt(r));
  }
  console.log("\nexact off vs on (minChars 3, margin 0.1):");
  for (const r of results.filter((x) => !x.perKind && x.minQueryChars === 3 && x.minMargin === 0.1 && [0.65, 0.7, 0.8].includes(x.minCoverage)))
    console.log("  " + fmt(r));
  console.log("\ntop 10 feasible:");
  for (const r of feasible.slice(0, 10)) console.log("  " + fmt(r));

  writeFileSync(
    `${here}/results/strength-sweep.json`,
    JSON.stringify(
      { at: new Date().toISOString(), costWrong: COST_WRONG, holdoutFloor, before, shipped, best, dangerous: { before: dangerList(before), shipped: dangerList(shipped), best: best ? dangerList(best) : [] }, feasibleTop: feasible.slice(0, 20), uniform: results.filter((r) => !r.perKind) },
      null,
      2,
    ) + "\n",
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
