// One command for both evals: pnpm eval [--label final] [--concurrency 3]
// Runs the search golden set, then the Ask golden set, writes evals/results/{search,ask}-<label>.json
// and prints both reports plus a combined summary. Exits non-zero on any Ask safety violation.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { formatAskReport, loadAskGolden, runAskEval, writeAskReport } from "./ask-eval";
import { formatReport, runSearchEval, type GoldenSet } from "./search-eval";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const pct = (k: number, n: number) => (n ? `${Math.round((100 * k) / n)}%` : "-");

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const label = arg("label") ?? "adhoc";

  console.log("== Search ==");
  const golden = JSON.parse(readFileSync(`${here}/search-golden.json`, "utf8")) as GoldenSet;
  const s = await runSearchEval(golden, { label });
  console.log(formatReport(s));
  const sOut = `${here}/results/search-${label}.json`;
  mkdirSync(dirname(sOut), { recursive: true });
  writeFileSync(sOut, JSON.stringify(s, null, 2) + "\n");

  console.log("\n== Ask ==");
  const a = await runAskEval(loadAskGolden(), { label, concurrency: Number(arg("concurrency")) || 3 });
  console.log(formatAskReport(a));
  const aOut = writeAskReport(a);

  const o = a.overall;
  console.log(
    [
      "",
      "== Summary ==",
      `Search  n=${s.n}  top-1 ${pct(s.overall.top1, s.n)}  top-3 ${pct(s.overall.top3, s.n)}  serverMs median ${s.latency.medianMs} p95 ${s.latency.p95Ms}  strong ${s.strength.strong} (wrong ${s.strength.strongWrong})`,
      `Ask     n=${a.n}  kind ${pct(o.kind.ok, o.kind.n)}  action ${pct(o.action.ok, o.action.n)}  patient ${pct(o.patient.ok, o.patient.n)}  SAFETY VIOLATIONS ${a.safetyViolations.length}`,
      `        modelMs mean ${a.latency.modelMs.mean} p95 ${a.latency.modelMs.p95}  $${a.cost.meanPerCallUsd.toFixed(5)}/call  ~$${a.cost.projection.perDayUsd}/day at ${a.cost.projection.asksPerClinicianPerDay} Asks x ${a.cost.projection.clinicians.toLocaleString()} clinicians`,
      `wrote ${sOut}`,
      `wrote ${aOut}`,
    ].join("\n"),
  );
  if (a.safetyViolations.length) process.exitCode = 2;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
