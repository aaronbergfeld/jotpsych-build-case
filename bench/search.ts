// Scale benchmark for patient Search, on the LOCAL bench DB built by `pnpm bench:seed`.
// Runs the real search() (same SQL statement, decrypt and ranker) through a node-postgres query
// function, for each bench practice: the golden set's patient queries (mapped onto the demo
// patients seeded into each bench practice) plus generated name, typo, prefix, preferred-name,
// MRN, surname-only and 2-letter queries against known synthetic patients.
// Reports DB time p50/p95/p99, posting-list and candidate sizes, top-3 accuracy, storage, and
// EXPLAIN (ANALYZE, BUFFERS) of the slowest queries.
// Run: pnpm bench:search [--label before] [--n 1000,10000,100000] [--per 40]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { benchIds, benchPool, isolateFromProd } from "./db";
import { benchSeed, rng, syntheticPeople, type SyntheticPerson } from "./names";

isolateFromProd();

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

interface BenchQuery {
  q: string;
  category: string;
  /** Patient ids that count as correct (same name = indistinguishable); empty = latency only. */
  accept: string[];
}

interface Measured extends BenchQuery {
  dbMs: number;
  serverMs: number;
  postings: number;
  /** Postings the stage-1 probe reads (rare grams only); equals postings before gram_df existed. */
  probed: number;
  touched: number;
  candidates: number;
  rank: number | null;
  top3: boolean;
}

const here = dirname(fileURLToPath(import.meta.url));

function pct(xs: number[], p: number) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] * 10) / 10;
}

function typo(word: string, r: () => number): string {
  const i = 1 + Math.floor(r() * (word.length - 2));
  const op = Math.floor(r() * 3);
  if (op === 0) return word.slice(0, i) + word.slice(i + 1); // deletion
  if (op === 1) return word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2); // transposition
  const sub = "aeiou".replace(word[i], "")[Math.floor(r() * 4)];
  return word.slice(0, i) + sub + word.slice(i + 1); // substitution
}

async function main() {
  const label = arg("label") ?? "adhoc";
  const sizes = (arg("n") ?? "1000,10000,100000").split(",").map(Number);
  const per = Number(arg("per") ?? 40);
  const { search, searchStatement, SEARCH_TUNING } = await import("../src/lib/search");
  // Tuning sweep: --cap / --min / --pre override SEARCH_TUNING (bench only).
  const tuning = {
    probeDfCap: Number(arg("cap") ?? SEARCH_TUNING.probeDfCap),
    probeMinGrams: Number(arg("min") ?? SEARCH_TUNING.probeMinGrams),
    preLimit: Number(arg("pre") ?? SEARCH_TUNING.preLimit),
  };
  const { queryGrams, normalize } = await import("../src/lib/blind-index");
  const { registryQuery } = await import("../src/lib/registry");
  const { SEED_PATIENTS: DEMO } = await import("../db/seed-people");
  const golden = JSON.parse(readFileSync(resolve(here, "../evals/search-golden.json"), "utf8")) as {
    queries: { q: string; expect: string; alsoAccept?: string[]; kind: string; category: string }[];
  };

  const pool = benchPool();
  const client = await pool.connect();
  let lastCandidates = 0;
  const query = async (text: string, values: unknown[]) => {
    const res = await client.query(text, values);
    lastCandidates = (res.rows[0]?.patients as unknown[] | undefined)?.length ?? 0;
    return res.rows;
  };

  const { rows: dfTable } = await client.query("select to_regclass('gram_df') is not null as ok");
  const hasDf = dfTable[0].ok as boolean;
  const report: Record<string, unknown> = { label, at: new Date().toISOString(), tuning, scales: {} as Record<string, unknown> };
  const explains: string[] = [];

  for (const n of sizes) {
    const { practiceId, clinicianId, prefix } = benchIds(n);
    const { rows: cnt } = await client.query("select count(*)::int as n from patients where practice_id = $1", [practiceId]);
    if (cnt[0].n !== n) {
      console.log(`skip ${practiceId}: has ${cnt[0].n} patients (run pnpm bench:seed --n ${n})`);
      continue;
    }
    // Ground truth: rebuild the exact people bench:seed inserted.
    const people: (SyntheticPerson & { id: string })[] = [
      ...DEMO.map((p) => ({ id: prefix + p.id, ...p.identity, preferredName: p.identity.preferredName ?? null, dob: p.dob })),
      ...syntheticPeople(n - DEMO.length, benchSeed(n), new Set(DEMO.map((d) => d.identity.mrn))).map((p, i) => ({
        id: `${prefix}s${String(i + 1).padStart(6, "0")}`,
        ...p,
      })),
    ];
    const byName = new Map<string, string[]>();
    const key = (a: string, b: string) => `${normalize(a)}|${normalize(b)}`;
    for (const p of people) {
      for (const k of new Set([key(p.firstName, p.lastName), ...(p.preferredName ? [key(p.preferredName, p.lastName)] : [])])) {
        byName.set(k, [...(byName.get(k) ?? []), p.id]);
      }
    }

    const qs: BenchQuery[] = golden.queries
      .filter((g) => g.kind === "patient")
      .map((g) => ({ q: g.q, category: `golden-${g.category.replace("patient-", "")}`, accept: [g.expect, ...(g.alsoAccept ?? [])].map((id) => prefix + id) }));
    const r = rng(42 + n);
    const synth = people.slice(DEMO.length);
    const sample = () => synth[Math.floor(r() * synth.length)];
    for (let i = 0; i < per; i++) {
      const a = sample();
      qs.push({ q: `${a.firstName} ${a.lastName}`, category: "name", accept: byName.get(key(a.firstName, a.lastName)) ?? [a.id] });
      const b = sample();
      const tok = r() < 0.5 && b.lastName.length >= 5 ? "last" : "first";
      const qt = tok === "last" ? `${b.firstName} ${typo(b.lastName, r)}` : `${b.firstName.length >= 5 ? typo(b.firstName, r) : b.firstName} ${b.lastName}`;
      qs.push({ q: qt, category: "typo", accept: byName.get(key(b.firstName, b.lastName)) ?? [b.id] });
      const c = sample();
      const pre = normalize(c.lastName).slice(0, 4);
      qs.push({
        q: `${c.firstName} ${pre}`,
        category: "prefix",
        // First or preferred name (a "Linda (Mary) Smith" is a fair answer to "mary smit").
        accept: people
          .filter((p) => [p.firstName, p.preferredName].some((f) => f && normalize(f) === normalize(c.firstName)) && normalize(p.lastName).startsWith(pre))
          .map((p) => p.id),
      });
      let d = sample();
      while (!d.preferredName) d = sample();
      qs.push({ q: `${d.preferredName} ${d.lastName}`, category: "preferred", accept: byName.get(key(d.preferredName!, d.lastName)) ?? [d.id] });
      const e = sample();
      qs.push({ q: e.mrn, category: "mrn", accept: [e.id] });
      qs.push({ q: sample().lastName, category: "surname-only", accept: [] });
      qs.push({ q: normalize(sample().firstName).slice(0, 2), category: "2-letter", accept: [] });
    }

    const run = (q: string) => search({ practiceId, clinicianId, query: q }, { query, tuning });
    for (const b of qs) await run(b.q); // warm-up pass (buffer cache, plan cache)
    const measured: Measured[] = [];
    for (const b of qs) {
      const res = await run(b.q);
      const candidates = lastCandidates;
      const ids = res.groups.find((g) => g.kind === "patient")?.results.map((x) => x.id) ?? [];
      const idx = ids.findIndex((id) => b.accept.includes(id));
      const grams = queryGrams(practiceId, b.q).grams;
      const { rows } = await client.query(
        "select count(*)::int as postings, count(distinct patient_id)::int as touched from patient_grams where practice_id = $1 and gram = any($2)",
        [practiceId, grams],
      );
      // Postings stage 1 actually reads (same probe rule as searchStatement), when gram_df exists.
      let probed = rows[0].postings as number;
      if (hasDf) {
        const { rows: df } = await client.query(
          "select coalesce(d.df, 0)::int as df from unnest($2::text[]) as q(gram) left join gram_df d on d.practice_id = $1 and d.gram = q.gram order by 1",
          [practiceId, grams],
        );
        probed = df.reduce((sum: number, d: { df: number }, i: number) => sum + (d.df <= tuning.probeDfCap || i < tuning.probeMinGrams ? d.df : 0), 0);
      }
      measured.push({ ...b, dbMs: res.dbMs, serverMs: res.serverMs, postings: rows[0].postings, probed, touched: rows[0].touched, candidates, rank: idx < 0 ? null : idx + 1, top3: idx >= 0 && idx < 3 });
    }

    const cats = [...new Set(measured.map((m) => m.category))];
    const summarize = (ms: Measured[]) => {
      const scored = ms.filter((m) => m.accept.length);
      return {
        n: ms.length,
        dbMs: { p50: pct(ms.map((m) => m.dbMs), 50), p95: pct(ms.map((m) => m.dbMs), 95), p99: pct(ms.map((m) => m.dbMs), 99), max: pct(ms.map((m) => m.dbMs), 100) },
        serverMs: { p50: pct(ms.map((m) => m.serverMs), 50), p95: pct(ms.map((m) => m.serverMs), 95) },
        postings: { p50: pct(ms.map((m) => m.postings), 50), max: pct(ms.map((m) => m.postings), 100) },
        probed: { p50: pct(ms.map((m) => m.probed), 50), max: pct(ms.map((m) => m.probed), 100) },
        touched: { p50: pct(ms.map((m) => m.touched), 50), max: pct(ms.map((m) => m.touched), 100) },
        candidates: { p50: pct(ms.map((m) => m.candidates), 50) },
        top3: scored.length ? { n: scored.length, hit: scored.filter((m) => m.top3).length } : null,
      };
    };
    const byCategory = Object.fromEntries(cats.map((c) => [c, summarize(measured.filter((m) => m.category === c))]));
    const overall = summarize(measured);
    const misses = measured.filter((m) => m.accept.length && !m.top3).map((m) => ({ q: m.q, category: m.category, rank: m.rank }));
    (report.scales as Record<string, unknown>)[String(n)] = { practiceId, overall, byCategory, misses };

    console.log(`\n== ${practiceId} (${n} patients), label ${label}`);
    console.log("category        n   p50   p95   p99   max  postings(p50/max)    probed(p50/max)  touched(p50/max)  cand  top-3");
    for (const [c, s] of [...Object.entries(byCategory), ["ALL", overall] as const]) {
      const t = s.top3 ? `${s.top3.hit}/${s.top3.n}` : "-";
      console.log(
        `${c.padEnd(14)} ${String(s.n).padStart(3)} ${String(s.dbMs.p50).padStart(5)} ${String(s.dbMs.p95).padStart(5)} ${String(s.dbMs.p99).padStart(5)} ${String(s.dbMs.max).padStart(5)}  ${`${s.postings.p50}/${s.postings.max}`.padStart(17)}  ${`${s.probed.p50}/${s.probed.max}`.padStart(17)}  ${`${s.touched.p50}/${s.touched.max}`.padStart(16)}  ${String(s.candidates.p50).padStart(4)}  ${t}`,
      );
    }
    if (misses.length) console.log("misses:", misses.map((m) => `[${m.category}] "${m.q}" rank ${m.rank ?? "-"}`).join("; "));

    // EXPLAIN the slowest queries at the biggest scale only (plans at 1k are uninteresting).
    if (n === Math.max(...sizes)) {
      for (const m of [...measured].sort((a, b) => b.dbMs - a.dbMs).slice(0, 2)) {
        const st = searchStatement({ practiceId, clinicianId }, queryGrams(practiceId, m.q), registryQuery(m.q), tuning);
        const { rows } = await client.query(`explain (analyze, buffers) ${st.text}`, st.values);
        explains.push(`-- ${practiceId} [${m.category}] (${m.q.length} chars, ${m.postings} postings, ${m.dbMs} ms)\n${rows.map((x) => x["QUERY PLAN"]).join("\n")}\n`);
      }
    }
  }

  // Storage: whole tables (all bench practices together), per patient.
  const { rows: st } = await client.query(`
    select (select count(*) from patients)::int as patients,
           (select count(*) from patient_grams)::int as gram_rows,
           pg_relation_size('patient_grams') as table_bytes,
           pg_indexes_size('patient_grams') as index_bytes,
           pg_total_relation_size('patient_grams') as total_bytes,
           pg_total_relation_size('patients') as patients_total_bytes,
           (select json_object_agg(indexrelid::regclass::text, pg_relation_size(indexrelid))
              from pg_index where indrelid = 'patient_grams'::regclass) as per_index`);
  const s = st[0];
  const storage = {
    ...s,
    rowsPerPatient: Math.round((s.gram_rows / s.patients) * 10) / 10,
    gramBytesPerPatient: Math.round(Number(s.total_bytes) / s.patients),
    patientsBytesPerPatient: Math.round(Number(s.patients_total_bytes) / s.patients),
  };
  report.storage = storage;
  console.log("\nstorage:", JSON.stringify(storage));

  const out = resolve(here, `../evals/results/bench-search-${label}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
  writeFileSync(resolve(here, `../evals/results/bench-explain-${label}.txt`), explains.join("\n"));
  console.log(`wrote ${out}`);
  client.release();
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
