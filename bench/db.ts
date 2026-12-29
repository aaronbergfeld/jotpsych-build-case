// Local Postgres for the scale benchmark. Never the shared Neon DB: the URL comes from
// BENCH_DATABASE_URL (default: the docker container in the README), and any Neon host is refused.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

export const BENCH_URL = process.env.BENCH_DATABASE_URL ?? "postgres://postgres:bench@localhost:55432/postgres";

export function benchPool(): pg.Pool {
  if (/neon\.tech|neon\.build/i.test(BENCH_URL)) throw new Error("refusing to run the scale bench against Neon");
  return new pg.Pool({ connectionString: BENCH_URL, max: 2 });
}

/**
 * search.ts imports db.ts, which builds a Neon client from DATABASE_URL at import time. Point it
 * at a dead placeholder before importing search, so nothing in the bench can reach production.
 */
export function isolateFromProd() {
  process.env.DATABASE_URL = "postgres://bench-isolated@127.0.0.1:1/none";
  process.env.BLIND_INDEX_KEY = "bench-only-blind-index-key";
  process.env.PATIENT_DATA_KEY = "bench-only-patient-data-key";
}

/** Applies db/migrations/*.sql in order, once each (same rules as db/migrate.ts). */
export async function migrate(pool: pg.Pool) {
  const dir = join(import.meta.dirname, "..", "db", "migrations");
  const c = await pool.connect();
  try {
    await c.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
    const { rows } = await c.query<{ name: string }>("select name from schema_migrations");
    const applied = new Set(rows.map((r) => r.name));
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      if (applied.has(file)) continue;
      console.log(`applying ${file}`);
      await c.query("begin");
      try {
        await c.query(readFileSync(join(dir, file), "utf8"));
        await c.query("insert into schema_migrations (name) values ($1)", [file]);
        await c.query("commit");
      } catch (err) {
        await c.query("rollback");
        throw err;
      }
    }
  } finally {
    c.release();
  }
}

/** Bench practice / clinician ids for a scale. */
export function benchIds(n: number) {
  const tag = n >= 1000 && n % 1000 === 0 ? `${n / 1000}k` : String(n);
  return { practiceId: `pr_bench_${tag}`, clinicianId: `cl_bench_${tag}`, prefix: `b${tag}_` };
}
