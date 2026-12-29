// Rebuilds the blind index (patient_grams + patients.gram_counts) from the encrypted patients,
// in the given index format (ADR 0001). Decrypts in this process only; plaintext never leaves it.
// One transaction per practice, so search sees the old index or the new one, never a mix.
//
// Run: pnpm reindex --format v2 [--keep-old] [--practice pr_lakeside] [--dry-run]
//   --format     v1 | v2 (default: BLIND_INDEX_FORMAT, else v1)
//   --keep-old   add the new rows next to the existing ones instead of replacing them, and keep
//                gram_counts. Old and new hashes can't collide (different lengths), so code on
//                either format keeps working while a deploy rolls out. Run again without the
//                flag afterwards to drop the old rows.
//   --dry-run    print what would be written, write nothing
import { Pool } from "@neondatabase/serverless";
import { INDEX_FORMATS, gramCounts, indexRows, parseIndexFormat } from "../src/lib/blind-index";
import { decryptPatient } from "../src/lib/patients";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const format = parseIndexFormat(arg("format") ?? process.env.BLIND_INDEX_FORMAT);
  const cfg = INDEX_FORMATS[format];
  const keepOld = process.argv.includes("--keep-old");
  const dryRun = process.argv.includes("--dry-run");
  const only = arg("practice");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const c = await pool.connect();
  try {
    const { rows: practices } = await c.query<{ id: string }>(
      only ? "select id from practices where id = $1 order by id" : "select id from practices order by id",
      only ? [only] : [],
    );
    for (const { id: practiceId } of practices) {
      const { rows: patients } = await c.query<{ id: string; enc: string }>(
        "select id, enc from patients where practice_id = $1 order by id",
        [practiceId],
      );
      // Hash under the practice's current index key version, and the next one mid-rotation (#12).
      const { rows: kv } = await c.query<{ cur: number; nxt: number | null }>(
        "select index_key_version as cur, index_key_next as nxt from practices where id = $1",
        [practiceId],
      );
      const versions = [kv[0].cur, ...(kv[0].nxt ? [kv[0].nxt] : [])];
      const grams: { patient: string; field: string; kind: string; gram: string; v: number }[] = [];
      const counts: { id: string; counts: string }[] = [];
      for (const r of patients) {
        const p = decryptPatient(r.id, r.enc);
        const rows = indexRows(practiceId, p, cfg);
        for (const v of versions) {
          for (const g of indexRows(practiceId, p, cfg, { keyVersion: v })) grams.push({ patient: r.id, ...g, v });
        }
        counts.push({ id: r.id, counts: JSON.stringify(cfg.gramCounts ? gramCounts(rows) : {}) });
      }
      const { rows: before } = await c.query<{ n: number }>(
        "select count(*)::int as n from patient_grams where practice_id = $1",
        [practiceId],
      );
      console.log(
        `${practiceId}: ${patients.length} patients, ${before[0].n} index rows now -> ${keepOld ? before[0].n + "+" : ""}${grams.length} (${format}${keepOld ? ", keeping old rows" : ""})`,
      );
      if (dryRun || !patients.length) continue;
      await c.query("begin");
      try {
        if (!keepOld) await c.query("delete from patient_grams where practice_id = $1", [practiceId]);
        await c.query(
          `insert into patient_grams (practice_id, patient_id, field, kind, gram, key_version)
           select $1, * from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::int[])
           on conflict do nothing`,
          [practiceId, grams.map((g) => g.patient), grams.map((g) => g.field), grams.map((g) => g.kind), grams.map((g) => g.gram), grams.map((g) => g.v)],
        );
        if (!keepOld) {
          await c.query(
            `update patients p set gram_counts = x.counts::jsonb
             from unnest($1::text[], $2::text[]) as x(id, counts) where p.id = x.id`,
            [counts.map((x) => x.id), counts.map((x) => x.counts)],
          );
        }
        await c.query("commit");
      } catch (err) {
        await c.query("rollback");
        throw err;
      }
    }
    console.log(dryRun ? "dry run: nothing written" : "reindex done");
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
