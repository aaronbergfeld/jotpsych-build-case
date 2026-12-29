// Ad-hoc: print the ranked patient results for one query on the bench DB (synthetic data).
// Run: pnpm exec tsx bench/try-one.ts <n> "<query>"
import { benchIds, benchPool, isolateFromProd } from "./db";

isolateFromProd();

async function main() {
  const [n, text] = [Number(process.argv[2]), process.argv[3]];
  const { search } = await import("../src/lib/search");
  const { practiceId, clinicianId } = benchIds(n);
  const pool = benchPool();
  const res = await search({ practiceId, clinicianId, query: text }, { query: async (t, v) => (await pool.query(t, v)).rows });
  for (const r of res.groups.find((g) => g.kind === "patient")?.results ?? []) console.log(r.score, r.label, r.reasons.join(", "));
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
