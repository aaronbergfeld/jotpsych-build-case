// Ad-hoc: EXPLAIN (ANALYZE, BUFFERS, SUMMARY) one query on the bench DB.
// Run: pnpm exec tsx bench/explain-one.ts <n> "<query>"
import { benchIds, benchPool, isolateFromProd } from "./db";

isolateFromProd();

async function main() {
  const [n, text] = [Number(process.argv[2]), process.argv[3]];
  const { searchStatement } = await import("../src/lib/search");
  const { queryGrams } = await import("../src/lib/blind-index");
  const { registryQuery } = await import("../src/lib/registry");
  const { practiceId, clinicianId } = benchIds(n);
  const st = searchStatement({ practiceId, clinicianId }, queryGrams(practiceId, text), registryQuery(text));
  const pool = benchPool();
  for (let i = 0; i < 3; i++) await pool.query(st.text, st.values);
  const { rows } = await pool.query(`explain (analyze, buffers, summary) ${st.text}`, st.values);
  console.log(rows.map((r) => r["QUERY PLAN"]).join("\n"));
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
