// Seeds two practices with synthetic data (no real PHI). Re-runnable: upserts practices and
// clinicians, then replaces each practice's patients (cascading to the blind index,
// appointments) and patient recents. registry_entries, events, and action history are
// left alone (owned by later slices).
// Appointments are generated for every day from 14 days ago to 60 days ahead, so "today"
// has a schedule whenever the demo is opened.
// Run: pnpm db:seed
import { Pool } from "@neondatabase/serverless";
import { activeIndexConfig, gramCounts, indexRows } from "../src/lib/blind-index";
import { encryptJson } from "../src/lib/phi-crypto";
import { CLINICIANS, DEMO_RECENTS, PRACTICES } from "../src/lib/demo";
import { SEED_PATIENTS as patients } from "./seed-people";

const EST = PRACTICES.established.id;
const TRIAL = PRACTICES.trialer.id;
const TZ = "America/New_York";

const practices = [
  { id: EST, name: PRACTICES.established.name, plan: "pro", flags: ["jot_ask"] },
  { id: TRIAL, name: PRACTICES.trialer.name, plan: "trial", flags: ["jot_ask"] },
];

const CLINICAL = ["view_patients", "edit_patients", "record_session", "send_forms", "schedule"];
const clinicianRows: Record<string, { permissions: string[]; flags: string[] }> = {
  cl_rivera: { permissions: [...CLINICAL, "prescribe", "order_labs", "billing_view"], flags: ["labs_beta"] },
  cl_lee: { permissions: [...CLINICAL], flags: [] },
  cl_owens: { permissions: ["view_patients", "schedule", "billing_view", "billing_edit", "manage_practice"], flags: [] },
  cl_hale: { permissions: [...CLINICAL, "prescribe", "billing_view", "billing_edit", "manage_practice"], flags: [] },
};

// Standing schedule: Maya Thompson (9:00) and Liz Chen (14:00) see Dr. Rivera every day so the
// demo is stable; the other slots rotate by day.
const RIVERA_SLOTS: [number, number][] = [[9, 0], [10, 0], [11, 0], [13, 0], [14, 0], [15, 30]];
const LEE_SLOTS: [number, number][] = [[9, 30], [11, 0], [13, 30], [16, 0]];
const PINNED: Record<number, number> = { 0: 0, 4: 2 }; // slot index -> patient index

function appointments() {
  const rows: { id: string; patient: string; clinician: string; offset: number; h: number; m: number; type: string }[] = [];
  const rotating = patients.map((_, i) => i).filter((i) => !Object.values(PINNED).includes(i));
  for (let offset = -14; offset <= 60; offset++) {
    const day = offset + 14;
    RIVERA_SLOTS.forEach(([h, m], s) => {
      const p = PINNED[s] ?? rotating[(day * 4 + s) % rotating.length];
      rows.push({ id: `ap_r_${day}_${s}`, patient: patients[p].id, clinician: "cl_rivera", offset, h, m, type: s === 3 ? "Intake" : "Med management" });
    });
    LEE_SLOTS.forEach(([h, m], s) => {
      const p = rotating[(day * 3 + s + 17) % rotating.length];
      rows.push({ id: `ap_l_${day}_${s}`, patient: patients[p].id, clinician: "cl_lee", offset, h, m, type: "Therapy" });
    });
  }
  return rows;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  if (!process.env.BLIND_INDEX_KEY || !process.env.PATIENT_DATA_KEY) {
    console.warn("BLIND_INDEX_KEY / PATIENT_DATA_KEY not set: seeding with dev fallback keys");
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const c = await pool.connect();
  try {
    await c.query("begin");
    for (const p of practices) {
      await c.query(
        `insert into practices (id, name, plan, flags, timezone) values ($1, $2, $3, $4, $5)
         on conflict (id) do update set name = excluded.name, plan = excluded.plan, flags = excluded.flags, timezone = excluded.timezone`,
        [p.id, p.name, p.plan, p.flags, TZ],
      );
    }
    for (const cl of CLINICIANS) {
      const extra = clinicianRows[cl.id];
      await c.query(
        `insert into clinicians (id, practice_id, name, role, permissions, flags) values ($1, $2, $3, $4, $5, $6)
         on conflict (id) do update set practice_id = excluded.practice_id, name = excluded.name, role = excluded.role,
           permissions = excluded.permissions, flags = excluded.flags`,
        [cl.id, cl.practiceId, cl.name, cl.role, extra.permissions, extra.flags],
      );
    }

    // Replace patients (cascades to patient_grams and appointments).
    await c.query("delete from patients where practice_id = any($1)", [[EST, TRIAL]]);
    await c.query("delete from recents where kind = 'patient' and clinician_id = any($1)", [CLINICIANS.map((x) => x.id)]);

    const indexCfg = activeIndexConfig();
    // Hash under the practice's current index key version, and the next one mid-rotation (#12).
    const { rows: kv } = await c.query<{ cur: number; nxt: number | null }>(
      "select index_key_version as cur, index_key_next as nxt from practices where id = $1",
      [EST],
    );
    const versions = [kv[0].cur, ...(kv[0].nxt ? [kv[0].nxt] : [])];
    const grams: { patient: string; field: string; kind: string; gram: string; v: number }[] = [];
    for (const p of patients) {
      const rows = indexRows(EST, p.identity, indexCfg);
      await c.query("insert into patients (id, practice_id, enc, gram_counts) values ($1, $2, $3, $4)", [
        p.id,
        EST,
        encryptJson({ ...p.identity, dob: p.dob }),
        JSON.stringify(indexCfg.gramCounts ? gramCounts(rows) : {}),
      ]);
      for (const v of versions) {
        for (const r of indexRows(EST, p.identity, indexCfg, { keyVersion: v })) grams.push({ patient: p.id, ...r, v });
      }
    }
    await c.query(
      `insert into patient_grams (practice_id, patient_id, field, kind, gram, key_version)
       select $1, * from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::int[])
       on conflict do nothing`,
      [EST, grams.map((g) => g.patient), grams.map((g) => g.field), grams.map((g) => g.kind), grams.map((g) => g.gram), grams.map((g) => g.v)],
    );

    const appts = appointments();
    await c.query(
      `insert into appointments (id, practice_id, patient_id, clinician_id, starts_at, visit_type)
       select a.id, $1, a.patient, a.clinician,
              (((now() at time zone $2)::date + a.off) + make_time(a.h, a.m, 0)) at time zone $2,
              a.type
       from unnest($3::text[], $4::text[], $5::text[], $6::int[], $7::int[], $8::int[], $9::text[])
         as a(id, patient, clinician, off, h, m, type)`,
      [
        EST,
        TZ,
        appts.map((a) => a.id),
        appts.map((a) => a.patient),
        appts.map((a) => a.clinician),
        appts.map((a) => a.offset),
        appts.map((a) => a.h),
        appts.map((a) => a.m),
        appts.map((a) => a.type),
      ],
    );

    // A few recently opened charts for Dr. Rivera.
    for (const [clinician, id, ago] of DEMO_RECENTS) {
      await c.query(
        `insert into recents (clinician_id, kind, ref_id, last_opened_at, open_count)
         values ($1, 'patient', $2, now() - $3::interval, 3)`,
        [clinician, id, ago],
      );
    }

    await c.query("commit");
    console.log(`seeded ${practices.length} practices, ${CLINICIANS.length} clinicians, ${patients.length} patients, ${grams.length} index rows, ${appts.length} appointments`);
  } catch (err) {
    await c.query("rollback");
    throw err;
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
