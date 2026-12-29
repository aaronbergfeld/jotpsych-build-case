// Builds the scale benchmark DB on a LOCAL Postgres (bench/db.ts; never Neon).
// One benchmark practice per size, side by side in the same tables (as in production, where
// every practice shares patient_grams): pr_bench_1k, pr_bench_10k, pr_bench_100k. Each holds the
// 40 demo patients from db/seed.ts (so the golden patient queries have known targets) plus
// synthetic patients (bench/names.ts), indexed with the real indexRows().
// Run: pnpm bench:seed --n 100000      (or --n 1000,10000,100000)
import { benchIds, benchPool, isolateFromProd, migrate } from "./db";
import { benchSeed, syntheticPeople } from "./names";

isolateFromProd();

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const RIVERA_PERMS = ["view_patients", "edit_patients", "record_session", "send_forms", "schedule", "prescribe", "order_labs", "billing_view"];

async function main() {
  const sizes = (arg("n") ?? "1000,10000,100000").split(",").map((s) => Number(s.trim()));
  const { activeIndexConfig, gramCounts, indexRows } = await import("../src/lib/blind-index");
  const indexCfg = activeIndexConfig(); // BLIND_INDEX_FORMAT, default v2 (same as db/seed.ts)
  const { encryptJson } = await import("../src/lib/phi-crypto");
  const { SEED_PATIENTS: DEMO } = await import("../db/seed-people");
  const { DEMO_RECENTS } = await import("../src/lib/demo");
  const { REGISTRY_SEED } = await import("../src/lib/registry-data");
  const { stubHref } = await import("../src/lib/registry");

  const pool = benchPool();
  await migrate(pool);

  // Registry (global, not PHI): so the bench runs the whole statement, registry branch included.
  for (const e of REGISTRY_SEED) {
    await pool.query(
      `insert into registry_entries (id, kind, key, label, description, href, aliases, gate_permission, gate_plan, gate_flag)
       values ($1, $2, $1, $3, $4, $5, $6, $7, $8, $9)
       on conflict (key) do update set label = excluded.label, aliases = excluded.aliases`,
      [e.key, e.kind, e.label, e.description ?? null, e.href ?? stubHref(e.key), JSON.stringify(e.aliases), e.gate.permission ?? null, e.gate.plan ?? null, e.gate.flag ?? null],
    );
  }

  for (const n of sizes) {
    const t0 = performance.now();
    const { practiceId, clinicianId, prefix } = benchIds(n);
    await pool.query(
      `insert into practices (id, name, plan, flags) values ($1, $2, 'pro', '{jot_ask}') on conflict (id) do nothing`,
      [practiceId, `Bench practice (${n} patients)`],
    );
    await pool.query(
      `insert into clinicians (id, practice_id, name, role, permissions, flags) values ($1, $2, 'Bench Psychiatrist', 'psychiatrist', $3, '{labs_beta}')
       on conflict (id) do nothing`,
      [clinicianId, practiceId, RIVERA_PERMS],
    );
    await pool.query("delete from patients where practice_id = $1", [practiceId]);
    await pool.query("delete from recents where clinician_id = $1", [clinicianId]);

    const demo = DEMO.map((p) => ({ id: prefix + p.id, ...p.identity, preferredName: p.identity.preferredName ?? null, dob: p.dob }));
    const synth = syntheticPeople(n - demo.length, benchSeed(n), new Set(demo.map((d) => d.mrn))).map((p, i) => ({
      id: `${prefix}s${String(i + 1).padStart(6, "0")}`,
      ...p,
    }));
    const all = [...demo, ...synth];

    let gramRows = 0;
    const BATCH = 2000;
    for (let i = 0; i < all.length; i += BATCH) {
      const chunk = all.slice(i, i + BATCH);
      const ids: string[] = [];
      const encs: string[] = [];
      const counts: string[] = [];
      const g = { patient: [] as string[], field: [] as string[], kind: [] as string[], gram: [] as string[] };
      for (const p of chunk) {
        const identity = { firstName: p.firstName, lastName: p.lastName, preferredName: p.preferredName, mrn: p.mrn };
        const rows = indexRows(practiceId, identity, indexCfg);
        ids.push(p.id);
        encs.push(encryptJson({ ...identity, dob: p.dob }));
        counts.push(JSON.stringify(indexCfg.gramCounts ? gramCounts(rows) : {}));
        // Same dedup the primary key enforces (on conflict do nothing in db/seed.ts).
        const seen = new Set<string>();
        for (const r of rows) {
          const k = `${r.gram}|${r.field}`;
          if (seen.has(k)) continue;
          seen.add(k);
          g.patient.push(p.id);
          g.field.push(r.field);
          g.kind.push(r.kind);
          g.gram.push(r.gram);
        }
      }
      await pool.query(
        `insert into patients (id, practice_id, enc, gram_counts)
         select id, $1, enc, gc::jsonb from unnest($2::text[], $3::text[], $4::text[]) as t(id, enc, gc)`,
        [practiceId, ids, encs, counts],
      );
      await pool.query(
        `insert into patient_grams (practice_id, patient_id, field, kind, gram)
         select $1, * from unnest($2::text[], $3::text[], $4::text[], $5::text[])`,
        [practiceId, g.patient, g.field, g.kind, g.gram],
      );
      gramRows += g.gram.length;
      if ((i / BATCH) % 10 === 0) process.stdout.write(`\r${practiceId}: ${i + chunk.length}/${all.length}`);
    }

    // Today's schedule for the bench clinician: the two demo patients Rivera sees every day
    // (golden "maya" relies on the today boost) plus a few synthetic ones.
    const todayIds = [`${prefix}pt_001`, `${prefix}pt_003`, ...synth.slice(100, 106).map((p) => p.id)];
    await pool.query(
      `insert into appointments (id, practice_id, patient_id, clinician_id, starts_at)
       select $1 || 'ap_' || i, $2, pid, $3, ((now() at time zone 'America/New_York')::date + make_time(8 + i::int, 0, 0)) at time zone 'America/New_York'
       from unnest($4::text[]) with ordinality as t(pid, i)
       on conflict (id) do nothing`,
      [prefix, practiceId, clinicianId, todayIds],
    );
    for (const [cl, id, ago] of DEMO_RECENTS) {
      if (cl !== "cl_rivera") continue;
      await pool.query(
        `insert into recents (clinician_id, kind, ref_id, last_opened_at, open_count) values ($1, 'patient', $2, now() - $3::interval, 3)
         on conflict do nothing`,
        [clinicianId, prefix + id, ago],
      );
    }
    console.log(`\r${practiceId}: ${all.length} patients, ${gramRows} index rows (${(gramRows / all.length).toFixed(1)}/patient) in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  }
  // Steady state, as an autovacuumed production table would be: fresh stats, visibility map set.
  await pool.query("vacuum analyze patients");
  await pool.query("vacuum analyze patient_grams");
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
