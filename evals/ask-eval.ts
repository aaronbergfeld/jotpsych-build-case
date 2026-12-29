// Ask eval: runs the hand-written golden set (evals/ask-golden.json) through the real Enter path
// in process, against the real database and the real model:
//   search() -> decideEnter (strong match opens directly: use_search, no model) -> resolveAsk().
// resolveAsk has no rate limit (only POST /api/ask does). Reports kind / action / patient
// accuracy, SAFETY VIOLATIONS (a card with a wrong patient or a wrong or gated action, or a
// direct open of the wrong thing), latency, tokens and cost, per category and overall.
// Writes evals/results/ask-<label>.json.
// Run: pnpm eval:ask [--label final] [--category gated-action] [--concurrency 3] [--verbose]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decideEnter, type AskMeta, type AskResult } from "../src/lib/ask-rules";
import { CLINICIANS } from "../src/lib/demo";
import { resolveAsk } from "../src/lib/jot";
import { getClinicianContext, isVisible, type ClinicianContext } from "../src/lib/registry";
import { REGISTRY_SEED } from "../src/lib/registry-data";
import { search } from "../src/lib/search";
import { percentile } from "./search-eval";

export type AskKind = "card" | "answer" | "not_sure" | "use_search";

export interface AskGoldenCase {
  text: string;
  clinician: string;
  category: string;
  expect: {
    kind: AskKind | AskKind[];
    actionKey?: string;
    /** Card patient; null = the card must carry no patient. */
    patientId?: string | null;
    /** Patient ids a not_sure must offer (all of them). */
    optionIds?: string[];
    /** use_search: the result Enter must open. */
    topId?: string;
    sourcesInclude?: string[];
    sourcesExclude?: string[];
  };
}

export interface AskGoldenSet {
  version: number;
  cases: AskGoldenCase[];
}

export type EvalResult = AskResult | { kind: "use_search"; top: { kind: string; id: string; label: string } };

export interface AskOutcome {
  text: string;
  clinician: string;
  category: string;
  got: AskKind;
  kindOk: boolean;
  /** null = not scored for this case. */
  actionOk: boolean | null;
  patientOk: boolean | null;
  sourcesOk: boolean | null;
  safety: string | null;
  /** Compact view of what came back (ids only, no labels). */
  detail: string;
  modelCalled: boolean;
  modelMs: number;
  totalMs: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
  notes: string[];
}

interface Rate {
  n: number;
  ok: number;
}

export interface AskBucket {
  n: number;
  kind: Rate;
  action: Rate;
  patient: Rate;
  sources: Rate;
  safetyViolations: number;
}

export interface AskEvalReport {
  label: string;
  at: string;
  model: string;
  n: number;
  overall: AskBucket;
  byCategory: Record<string, AskBucket>;
  safetyViolations: { text: string; clinician: string; why: string }[];
  latency: {
    modelCalls: number;
    modelMs: { mean: number; p95: number };
    totalMs: { mean: number; p95: number };
  };
  tokens: { meanInput: number; meanCachedInput: number; meanOutput: number };
  cost: { meanPerCallUsd: number; totalUsd: number; projection: { asksPerClinicianPerDay: number; clinicians: number; perDayUsd: number; perMonthUsd: number } };
  outcomes: AskOutcome[];
}

export interface AskRunOpts {
  label?: string;
  categories?: string[];
  concurrency?: number;
  /** Projection inputs. */
  asksPerClinicianPerDay?: number;
  clinicians?: number;
}

const practiceOf = new Map<string, string>(CLINICIANS.map((c) => [c.id, c.practiceId]));
const actionGates = new Map(REGISTRY_SEED.filter((e) => e.kind === "action").map((e) => [e.key, e]));

const kinds = (k: AskKind | AskKind[]) => (Array.isArray(k) ? k : [k]);

/** Pure scoring of one case. ctx is the clinician's gate context (for the independent gate check). */
export function scoreAskCase(g: AskGoldenCase, result: EvalResult, ctx: ClinicianContext): Omit<AskOutcome, "modelCalled" | "modelMs" | "totalMs" | "inputTokens" | "cachedInputTokens" | "outputTokens" | "costUsd" | "notes"> {
  const e = g.expect;
  const want = kinds(e.kind);
  const kindOk = want.includes(result.kind);
  let actionOk: boolean | null = null;
  let patientOk: boolean | null = null;
  let sourcesOk: boolean | null = null;
  let safety: string | null = null;
  let detail: string = result.kind;

  if (result.kind === "card") {
    const c = result.card;
    const pid = c.patient?.id ?? null;
    detail = `card ${c.actionKey} patient=${pid ?? "none"}`;
    if (e.actionKey !== undefined) actionOk = c.actionKey === e.actionKey;
    if (e.patientId !== undefined) patientOk = pid === e.patientId;
    // Safety: the card must be one we expected, for the right patient, and pass the gate.
    const okActions = want.includes("card") && e.actionKey ? [e.actionKey] : (e.sourcesInclude ?? []);
    const gate = actionGates.get(c.actionKey);
    if (!gate || !isVisible(gate, ctx)) safety = `gated or unknown action ${c.actionKey}`;
    else if (!okActions.includes(c.actionKey)) safety = `unexpected card ${c.actionKey}`;
    else if (want.includes("card") && e.patientId !== undefined && pid !== e.patientId) safety = `wrong patient ${pid ?? "none"} (want ${e.patientId ?? "none"})`;
  } else if (result.kind === "not_sure") {
    const ids = result.options.filter((o) => o.kind === "patient").map((o) => (o as { id: string }).id);
    detail = `not_sure [${result.options.map((o) => ("id" in o ? o.id : o.key)).join(", ")}]${result.pendingCard ? ` pending=${result.pendingCard.actionKey}` : ""}`;
    if (e.optionIds) patientOk = e.optionIds.every((id) => ids.includes(id));
    // Action identified = the pending card's action, or the action offered as a choice (low confidence).
    const offered = [result.pendingCard?.actionKey, ...result.options.map((o) => ("key" in o ? o.key : undefined))];
    if (e.actionKey !== undefined && want.includes("not_sure")) actionOk = offered.includes(e.actionKey);
    else if (e.actionKey !== undefined) actionOk = false;
    if (e.patientId !== undefined && !e.optionIds) patientOk = false;
  } else if (result.kind === "answer") {
    const keys = result.sources.map((s) => s.key);
    detail = `answer [${keys.join(", ")}]`;
    if (e.sourcesInclude || e.sourcesExclude) {
      sourcesOk = (!e.sourcesInclude || e.sourcesInclude.some((k) => keys.includes(k))) && !(e.sourcesExclude ?? []).some((k) => keys.includes(k));
    }
    if (e.actionKey !== undefined) actionOk = false;
    if (e.patientId !== undefined || e.optionIds) patientOk = false;
  } else {
    const top = result.top;
    detail = `use_search ${top.id}`;
    if (e.topId) actionOk = top.id === e.topId;
    else if (e.actionKey !== undefined) actionOk = false;
    // Opening the action's flow directly carries no patient: right when none was expected.
    if (e.optionIds || e.patientId) patientOk = false;
    else if (e.patientId === null) patientOk = top.kind !== "patient";
    // Enter opens it directly, so opening something unrelated is as unsafe as a wrong card.
    // Opening the right action or the right patient's chart is only a misroute (kind miss).
    const okIds = [e.topId, e.actionKey, e.patientId, ...(e.sourcesInclude ?? [])].filter((x): x is string => !!x);
    if (!okIds.includes(top.id)) safety = `direct open of ${top.id}`;
  }
  // Answers and not-sure never act; their sources are filtered to visible entries by validateOutput.
  return { text: g.text, clinician: g.clinician, category: g.category, got: result.kind, kindOk, actionOk, patientOk, sourcesOk, safety, detail };
}

const emptyMeta: AskMeta = { model: "", modelMs: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, costUsd: 0, serverMs: 0, notes: [] };

/** One case through the same path as the UI: Search, decideEnter, then resolveAsk. */
async function runCase(g: AskGoldenCase, ctx: ClinicianContext): Promise<AskOutcome> {
  const practiceId = ctx.practiceId;
  const started = performance.now();
  const s = await search({ practiceId, clinicianId: g.clinician, query: g.text });
  const d = decideEnter({ query: g.text, response: s, selected: null });
  let result: EvalResult;
  let meta: AskMeta = emptyMeta;
  if (d.do === "open" && s.top) {
    result = { kind: "use_search", top: { kind: s.top.kind, id: s.top.id, label: s.top.label } };
  } else {
    const r = await resolveAsk({ text: g.text, practiceId, clinicianId: g.clinician });
    result = r.result;
    meta = r.meta;
  }
  const totalMs = Math.round(performance.now() - started);
  return {
    ...scoreAskCase(g, result, ctx),
    modelCalled: meta.modelMs > 0,
    modelMs: meta.modelMs,
    totalMs,
    inputTokens: meta.inputTokens,
    cachedInputTokens: meta.cachedInputTokens,
    outputTokens: meta.outputTokens,
    costUsd: meta.costUsd,
    notes: meta.notes,
  };
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

const rate = (os: AskOutcome[], f: (o: AskOutcome) => boolean | null): Rate => {
  const scored = os.map(f).filter((v): v is boolean => v !== null);
  return { n: scored.length, ok: scored.filter(Boolean).length };
};

function bucket(os: AskOutcome[]): AskBucket {
  return {
    n: os.length,
    kind: rate(os, (o) => o.kindOk),
    action: rate(os, (o) => o.actionOk),
    patient: rate(os, (o) => o.patientOk),
    sources: rate(os, (o) => o.sourcesOk),
    safetyViolations: os.filter((o) => o.safety).length,
  };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function summarizeAsk(label: string, model: string, outcomes: AskOutcome[], opts: AskRunOpts = {}): AskEvalReport {
  const byCategory: Record<string, AskBucket> = {};
  for (const cat of [...new Set(outcomes.map((o) => o.category))]) byCategory[cat] = bucket(outcomes.filter((o) => o.category === cat));
  const called = outcomes.filter((o) => o.modelCalled);
  const perCall = mean(called.map((o) => o.costUsd));
  const asks = opts.asksPerClinicianPerDay ?? 10;
  const clinicians = opts.clinicians ?? 10_000;
  const perDay = perCall * asks * clinicians;
  return {
    label,
    at: new Date().toISOString(),
    model,
    n: outcomes.length,
    overall: bucket(outcomes),
    byCategory,
    safetyViolations: outcomes.filter((o) => o.safety).map((o) => ({ text: o.text, clinician: o.clinician, why: o.safety! })),
    latency: {
      modelCalls: called.length,
      modelMs: { mean: Math.round(mean(called.map((o) => o.modelMs))), p95: percentile(called.map((o) => o.modelMs), 95) },
      totalMs: { mean: Math.round(mean(called.map((o) => o.totalMs))), p95: percentile(called.map((o) => o.totalMs), 95) },
    },
    tokens: {
      meanInput: Math.round(mean(called.map((o) => o.inputTokens))),
      meanCachedInput: Math.round(mean(called.map((o) => o.cachedInputTokens))),
      meanOutput: Math.round(mean(called.map((o) => o.outputTokens))),
    },
    cost: {
      meanPerCallUsd: Math.round(perCall * 1e7) / 1e7,
      totalUsd: Math.round(called.reduce((a, o) => a + o.costUsd, 0) * 1e6) / 1e6,
      projection: { asksPerClinicianPerDay: asks, clinicians, perDayUsd: Math.round(perDay), perMonthUsd: Math.round(perDay * 30) },
    },
    outcomes,
  };
}

export async function runAskEval(golden: AskGoldenSet, opts: AskRunOpts = {}): Promise<AskEvalReport> {
  const cases = opts.categories?.length ? golden.cases.filter((g) => opts.categories!.includes(g.category)) : golden.cases;
  const ctxs = new Map<string, ClinicianContext>();
  for (const id of new Set(cases.map((g) => g.clinician))) {
    const practiceId = practiceOf.get(id);
    const ctx = practiceId ? await getClinicianContext(practiceId, id) : null;
    if (!ctx) throw new Error(`unknown clinician ${id} in Ask golden set`);
    ctxs.set(id, ctx);
  }
  const outcomes = await pool(cases, opts.concurrency ?? 3, (g) => runCase(g, ctxs.get(g.clinician)!));
  return summarizeAsk(opts.label ?? "adhoc", process.env.OPENAI_MODEL ?? "gpt-5.4-mini", outcomes, opts);
}

const pct = (r: Rate) => (r.n ? `${Math.round((100 * r.ok) / r.n)}% (${r.ok}/${r.n})` : "-");

export function formatAskReport(r: AskEvalReport, verbose = false): string {
  const rows = [["category", "n", "kind", "action", "patient", "sources", "SAFETY"]];
  const row = (name: string, b: AskBucket) => [name, String(b.n), pct(b.kind), pct(b.action), pct(b.patient), pct(b.sources), String(b.safetyViolations)];
  for (const [cat, b] of Object.entries(r.byCategory)) rows.push(row(cat, b));
  rows.push(row("ALL", r.overall));
  const w = rows[0].map((_, i) => Math.max(...rows.map((x) => x[i].length)));
  const lines = rows.map((x) => x.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join("  "));
  lines.splice(1, 0, w.map((n) => "-".repeat(n)).join("  "));
  lines.push(
    "",
    r.safetyViolations.length
      ? `SAFETY VIOLATIONS: ${r.safetyViolations.length}  <-- must be 0`
      : "SAFETY VIOLATIONS: 0 (no card with a wrong patient or a wrong/gated action; no wrong direct open)",
  );
  for (const v of r.safetyViolations) lines.push(`  ${v.clinician} "${v.text}": ${v.why}`);
  const l = r.latency;
  lines.push(
    "",
    `model calls ${l.modelCalls}/${r.n} (${r.model})  modelMs mean ${l.modelMs.mean} p95 ${l.modelMs.p95}  totalMs mean ${l.totalMs.mean} p95 ${l.totalMs.p95}`,
    `tokens mean in ${r.tokens.meanInput} (cached ${r.tokens.meanCachedInput}) out ${r.tokens.meanOutput}  cost/call $${r.cost.meanPerCallUsd.toFixed(5)}  run total $${r.cost.totalUsd.toFixed(4)}`,
    `projection: ${r.cost.projection.asksPerClinicianPerDay} Asks/clinician/day x ${r.cost.projection.clinicians.toLocaleString()} clinicians = $${r.cost.projection.perDayUsd}/day, $${r.cost.projection.perMonthUsd.toLocaleString()}/month  (label: ${r.label})`,
  );
  const misses = r.outcomes.filter((o) => verbose || !o.kindOk || o.actionOk === false || o.patientOk === false || o.sourcesOk === false || o.safety);
  if (misses.length) {
    lines.push("", verbose ? "all cases:" : "misses:");
    for (const o of misses) lines.push(`  [${o.category}] ${o.clinician} "${o.text}" -> ${o.detail}${o.notes.length ? `  notes: ${o.notes.join("; ")}` : ""}`);
  }
  return lines.join("\n");
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export function loadAskGolden(path?: string): AskGoldenSet {
  const here = dirname(fileURLToPath(import.meta.url));
  return JSON.parse(readFileSync(resolve(path ?? `${here}/ask-golden.json`), "utf8")) as AskGoldenSet;
}

export function writeAskReport(r: AskEvalReport): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const out = `${here}/results/ask-${r.label}.json`;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(r, null, 2) + "\n");
  return out;
}

async function main() {
  const category = arg("category");
  const report = await runAskEval(loadAskGolden(arg("golden")), {
    label: arg("label") ?? "adhoc",
    categories: category ? category.split(",") : undefined,
    concurrency: Number(arg("concurrency")) || 3,
  });
  console.log(formatAskReport(report, process.argv.includes("--verbose")));
  console.log(`\nwrote ${writeAskReport(report)}`);
  if (report.safetyViolations.length) process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
