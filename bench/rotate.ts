// Key rotation cost on the local bench Postgres (#12; never Neon). Runs the real rotateKey()
// (src/lib/key-rotation.ts) on the bench practices and prints time per phase and rows per patient.
// Run: pnpm bench:rotate [--n 1000,10000] [--batch 500]
import { benchIds, benchPool, isolateFromProd, migrate } from "./db";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  isolateFromProd();
  const { rotateKey } = await import("../src/lib/key-rotation");
  const pool = benchPool();
  await migrate(pool);
  const sizes = (arg("n") ?? "1000,10000").split(",").map(Number);
  const c = await pool.connect();
  try {
    for (const n of sizes) {
      const { practiceId } = benchIds(n);
      const { rows: pts } = await c.query<{ n: number }>("select count(*)::int as n from patients where practice_id = $1", [practiceId]);
      if (!pts[0].n) {
        console.log(`${practiceId}: not seeded (pnpm bench:seed --n ${n})`);
        continue;
      }
      const t = performance.now();
      const r = await rotateKey(c, practiceId, { batchSize: Number(arg("batch") ?? 500) });
      const ms = Math.round(performance.now() - t);
      console.log(
        JSON.stringify({
          practiceId,
          patients: r.patients,
          from: r.from,
          to: r.to,
          rowsWritten: r.rowsWritten,
          rowsPerPatient: +(r.rowsWritten / r.patients).toFixed(1),
          rowsDropped: r.rowsDropped,
          totalMs: ms,
          msPerPatient: +(ms / r.patients).toFixed(2),
          phaseMs: r.ms,
        }),
      );
    }
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
