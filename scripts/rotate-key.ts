// Rotates one practice's blind-index key with no search downtime (#12; ADR 0001).
// Builds the next key version's rows next to the current ones, flips the practice's version in
// one statement, then drops the old rows. Safe to re-run after a crash at any step: the state
// is in practices.index_key_version / index_key_next (src/lib/key-rotation.ts).
//
// Run: pnpm rotate-key --practice pr_lakeside [--batch 500] [--status]
//   --status   print the practice's rotation state and row counts, change nothing
import { Pool } from "@neondatabase/serverless";
import { rotateKey, rotationState } from "../src/lib/key-rotation";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const practiceId = arg("practice");
  if (!practiceId) throw new Error("--practice <id> is required");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const c = await pool.connect();
  try {
    const counts = async () =>
      (
        await c.query<{ v: number; rows: number }>(
          "select key_version as v, count(*)::int as rows from patient_grams where practice_id = $1 group by 1 order by 1",
          [practiceId],
        )
      ).rows;
    const before = await rotationState(c, practiceId);
    console.log(`${practiceId}: current v${before.current}${before.next ? `, rotating to v${before.next}` : ""}; rows by version`, await counts());
    if (process.argv.includes("--status")) return;
    const t = performance.now();
    const r = await rotateKey(c, practiceId, { batchSize: Number(arg("batch") ?? 500) });
    const total = Math.round(performance.now() - t);
    console.log(
      `${r.resumed ? "resumed and finished" : "rotated"} v${r.from} -> v${r.to}: ${r.patients} patients, ${r.rowsWritten} rows written` +
        ` (${r.patients ? (r.rowsWritten / r.patients).toFixed(1) : "0"} per patient), ${r.rowsDropped} old rows dropped, ${total} ms`,
      r.ms,
    );
    console.log("rows by version now", await counts());
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
