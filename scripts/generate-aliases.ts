// Offline alias generator (Slice 6, ADR 0002). Asks the model for the phrasings clinicians
// and front-desk staff actually type for each page and action, filters them (src/lib/aliases.ts),
// and stores them as {text, generated: true}. Query time never calls a model: the aliases are
// ordinary index rows (registry_terms trigger re-indexes on write).
//
//   pnpm aliases:generate --dry-run          propose + filter, print diff, write review file only
//   pnpm aliases:generate                    propose + filter + write to the DB
//   pnpm aliases:generate --apply [file]     write a reviewed file to the DB (no model call)
//   pnpm aliases:generate --refilter         re-run the filter on the review file's raw proposals
//   --only key1,key2                         limit to some entries
//
// Re-running is safe: each entry's previous generated set is replaced; hand-written aliases
// are never touched. The model sees only registry text (labels, descriptions, aliases) and
// never the search golden set (evals/search-golden.json).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "@neondatabase/serverless";
import { generateText, Output } from "ai";
import { z } from "zod";
import { model, MODEL_ID } from "../src/lib/llm";
import { filterProposals, replaceGenerated, ALIAS_RULES, type Rejected } from "../src/lib/aliases";
import type { Alias, RegistryKind } from "../src/lib/registry";

const HERE = dirname(fileURLToPath(import.meta.url));
const REVIEW_FILE = resolve(HERE, "../evals/results/aliases-proposed.json");
/** Entries per model call: enough context to keep aliases distinct, small enough to stay focused. */
const BATCH = 8;
/** USD per 1M tokens. Assumed list prices; override with env if the model or price changes. */
const PRICE_IN = Number(process.env.OPENAI_PRICE_IN_PER_M ?? 0.75);
const PRICE_OUT = Number(process.env.OPENAI_PRICE_OUT_PER_M ?? 4.5);

interface Entry {
  key: string;
  kind: RegistryKind;
  label: string;
  description: string | null;
  aliases: Alias[];
}

interface ReviewFile {
  model: string;
  at: string;
  usage: { inputTokens: number; outputTokens: number; costUsd: number; calls: number };
  /** Edit this before --apply: these lists become each entry's generated aliases. */
  accepted: Record<string, string[]>;
  rejected: Rejected[];
  raw: Record<string, string[]>;
}

const SYSTEM = `You write search aliases for the command bar of JotPsych, an AI note-taking and practice tool for US behavioral health practices (psychiatrists, psychiatric NPs, therapists, LCSWs, psychologists, and their front-desk and billing staff).

For each entry, list the short phrases these people would actually type into a search bar to get to it: their everyday words, abbreviations and jargon, not marketing copy. Think of US psych practice vocabulary: payer and billing terms (CPT, superbill, ERA, copay, CMS-1500, clearinghouse, credentialing), clinical documentation (progress note, SOAP/DAP, tx plan), measurement-based care (PHQ-9, GAD-7, rating scales), psychiatry (eRx, EPCS, refills, lithium levels), scheduling and admin terms.

Rules:
- 1 to 4 words each, lowercase, plain ASCII. Write acronyms as people type them (phq9, phq 9, cms 1500).
- Each phrase must clearly mean THIS entry and not another entry in the registry list. Skip generic words (settings, new, add, list, patient, note) on their own.
- Do not repeat the entry's label or its existing aliases, or trivial plural/singular variants of them.
- Prefer variety: synonyms, abbreviations, task phrasings ("bill a visit"), and common misspellings only if very common.
- Up to 12 per entry, best first.`;

function registryOverview(all: Entry[]): string {
  return all.map((e) => `- ${e.key} (${e.kind}): ${e.label}${e.description ? ` - ${e.description}` : ""}`).join("\n");
}

function batchPrompt(all: Entry[], batch: Entry[]): string {
  const items = batch
    .map(
      (e) =>
        `key: ${e.key}\nkind: ${e.kind}\nlabel: ${e.label}\ndescription: ${e.description ?? ""}\nexisting aliases (do not repeat): ${e.aliases.map((a) => a.text).join(", ") || "(none)"}`,
    )
    .join("\n\n");
  return `Full registry, so your aliases stay distinct from other entries:\n${registryOverview(all)}\n\nWrite aliases for these entries:\n\n${items}`;
}

const schema = z.object({
  entries: z.array(
    z.object({
      key: z.string().describe("The entry key, copied exactly"),
      aliases: z.array(z.string()).describe("Phrases clinicians or staff would type, best first"),
    }),
  ),
});

async function propose(all: Entry[], targets: Entry[]) {
  const raw = new Map<string, string[]>();
  let inputTokens = 0;
  let outputTokens = 0;
  const batches: Entry[][] = [];
  for (let i = 0; i < targets.length; i += BATCH) batches.push(targets.slice(i, i + BATCH));
  const results = await Promise.all(
    batches.map(async (batch) => {
      const started = performance.now();
      const res = await generateText({
        model: model(),
        system: SYSTEM,
        prompt: batchPrompt(all, batch),
        output: Output.object({ schema }),
      });
      console.log(`  batch of ${batch.length}: ${Math.round(performance.now() - started)} ms, ${res.usage.inputTokens ?? 0} in / ${res.usage.outputTokens ?? 0} out tokens`);
      return { batch, res };
    }),
  );
  for (const { batch, res } of results) {
    inputTokens += res.usage.inputTokens ?? 0;
    outputTokens += res.usage.outputTokens ?? 0;
    const wanted = new Set(batch.map((e) => e.key));
    for (const item of res.output.entries) {
      if (!wanted.has(item.key)) {
        console.warn(`  model returned unknown/unrequested key "${item.key}", ignored`);
        continue;
      }
      raw.set(item.key, [...(raw.get(item.key) ?? []), ...item.aliases]);
    }
    for (const k of wanted) if (!raw.has(k)) console.warn(`  no aliases returned for ${k}`);
  }
  const costUsd = (inputTokens * PRICE_IN + outputTokens * PRICE_OUT) / 1e6;
  return { raw, usage: { inputTokens, outputTokens, costUsd: Math.round(costUsd * 1e5) / 1e5, calls: batches.length } };
}

function printDiff(targets: Entry[], accepted: Record<string, string[]>, rejected: Rejected[]) {
  for (const e of targets) {
    const before = e.aliases.filter((a) => a.generated).map((a) => a.text);
    const after = accepted[e.key] ?? [];
    const added = after.filter((t) => !before.includes(t));
    const removed = before.filter((t) => !after.includes(t));
    const rej = rejected.filter((r) => r.key === e.key);
    console.log(`\n${e.key} (${e.label})`);
    if (added.length) console.log(`  + ${added.join(" | ")}`);
    if (removed.length) console.log(`  - ${removed.join(" | ")}`);
    if (!added.length && !removed.length) console.log(`  = ${after.join(" | ") || "(none)"}`);
    if (rej.length) console.log(`  x ${rej.map((r) => `${r.text} [${r.reason}${r.other ? `:${r.other}` : ""}]`).join(" | ")}`);
  }
}

async function loadEntries(pool: Pool): Promise<Entry[]> {
  const { rows } = await pool.query<Entry>("select key, kind, label, description, aliases from registry_entries order by kind, key");
  return rows.map((r) => ({ ...r, aliases: r.aliases ?? [] }));
}

async function write(pool: Pool, accepted: Record<string, string[]>) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const { rows } = await c.query<{ key: string; aliases: Alias[] }>(
      "select key, aliases from registry_entries where key = any($1) for update",
      [Object.keys(accepted)],
    );
    let n = 0;
    for (const r of rows) {
      const next = replaceGenerated(r.aliases ?? [], accepted[r.key]);
      n += accepted[r.key].length;
      // The registry_terms trigger re-indexes this entry's label and aliases on update.
      await c.query("update registry_entries set aliases = $2, updated_at = now() where key = $1", [r.key, JSON.stringify(next)]);
    }
    await c.query("commit");
    console.log(`\nwrote ${n} generated aliases across ${rows.length} entries`);
  } catch (err) {
    await c.query("rollback");
    throw err;
  } finally {
    c.release();
  }
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  return v && !v.startsWith("--") ? v : undefined;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const all = await loadEntries(pool);
    const only = arg("only")?.split(",");

    if (process.argv.includes("--apply")) {
      const file = resolve(arg("apply") ?? REVIEW_FILE);
      const review = JSON.parse(readFileSync(file, "utf8")) as ReviewFile;
      // Re-run the filter on the reviewed lists so a hand edit can't sneak in a collision.
      const proposals = new Map(Object.entries(review.accepted).filter(([k]) => !only || only.includes(k)));
      const { accepted, rejected } = filterProposals(all, proposals);
      if (rejected.length) console.warn(`filter dropped ${rejected.length} reviewed aliases:`, rejected);
      await write(pool, Object.fromEntries(accepted));
      return;
    }

    const targets = all.filter((e) => !only || only.includes(e.key));
    const refilter = process.argv.includes("--refilter");
    if (refilter) {
      // Re-run the filter on the raw proposals saved in the review file (no model call).
      const prev = JSON.parse(readFileSync(REVIEW_FILE, "utf8")) as ReviewFile;
      const raw = new Map(Object.entries(prev.raw).filter(([k]) => targets.some((e) => e.key === k)));
      const { accepted, rejected } = filterProposals(all, raw);
      const acceptedObj = Object.fromEntries(targets.map((e) => [e.key, accepted.get(e.key) ?? []]));
      printDiff(targets, acceptedObj, rejected);
      writeFileSync(REVIEW_FILE, JSON.stringify({ ...prev, at: new Date().toISOString(), accepted: acceptedObj, rejected }, null, 2) + "\n");
      console.log(`\nrefiltered ${REVIEW_FILE}; nothing written to the DB. Apply with: pnpm aliases:generate --apply`);
      return;
    }
    console.log(`proposing aliases for ${targets.length} entries with ${MODEL_ID} (${Math.ceil(targets.length / BATCH)} calls)`);
    const { raw, usage } = await propose(all, targets);
    const { accepted, rejected } = filterProposals(all, raw);
    const acceptedObj = Object.fromEntries(targets.map((e) => [e.key, accepted.get(e.key) ?? []]));
    printDiff(targets, acceptedObj, rejected);

    const review: ReviewFile = {
      model: MODEL_ID,
      at: new Date().toISOString(),
      usage,
      accepted: acceptedObj,
      rejected,
      raw: Object.fromEntries(raw),
    };
    mkdirSync(dirname(REVIEW_FILE), { recursive: true });
    writeFileSync(REVIEW_FILE, JSON.stringify(review, null, 2) + "\n");
    const kept = Object.values(acceptedObj).reduce((n, l) => n + l.length, 0);
    const proposed = [...raw.values()].reduce((n, l) => n + l.length, 0);
    console.log(`\n${proposed} proposed, ${kept} kept (cap ${ALIAS_RULES.MAX_PER_ENTRY}/entry), ${rejected.length} rejected`);
    console.log(`tokens: ${usage.inputTokens} in / ${usage.outputTokens} out over ${usage.calls} calls, est. $${usage.costUsd.toFixed(4)} (at $${PRICE_IN}/$${PRICE_OUT} per 1M)`);
    console.log(`review file: ${REVIEW_FILE}`);

    if (process.argv.includes("--dry-run")) {
      console.log("dry run: nothing written. Edit the review file, then: pnpm aliases:generate --apply");
      return;
    }
    await write(pool, acceptedObj);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
