// Seeds two practices with synthetic data (no real PHI). Re-runnable: upserts practices and
// clinicians, then replaces each practice's patients (cascading to the blind index,
// appointments) and patient recents. registry_entries, events, and action history are
// left alone (owned by later slices).
// Appointments are generated for every day from 14 days ago to 60 days ahead, so "today"
// has a schedule whenever the demo is opened.
// Run: pnpm db:seed
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "@neondatabase/serverless";
import { gramCounts, indexRows, type PatientIdentity } from "../src/lib/blind-index";
import { encryptJson } from "../src/lib/phi-crypto";
import { CLINICIANS, DEMO_RECENTS, PRACTICES } from "../src/lib/demo";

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

// [first, last, preferred, dob]. Near-duplicates on purpose: typos must still pick the right one.
export const PEOPLE: [string, string, string | null, string][] = [
  ["Maya", "Thompson", null, "1991-04-12"],
  ["Maia", "Patel", null, "1987-09-30"],
  ["Elizabeth", "Chen", "Liz", "1979-02-03"],
  ["Elisabeth", "Cheng", null, "2001-11-21"],
  ["Katherine", "O'Brien", "Kate", "1985-06-17"],
  ["Kathy", "Brennan", null, "1962-01-09"],
  ["Alejandro", "Gutiérrez", "Alex", "1994-08-25"],
  ["Alexandra", "Gutierrez-Ruiz", "Sasha", "1998-03-14"],
  ["John", "Smith", null, "1970-12-01"],
  ["Jon", "Smyth", null, "1983-05-05"],
  ["Johnathan", "Smithers", "Jack", "1990-07-19"],
  ["Robert", "Johnson", "Bobby", "1958-10-10"],
  ["Roberta", "Johansson", null, "1976-04-28"],
  ["William", "Nguyen", "Will", "1999-01-31"],
  ["Wilhelmina", "Ng", "Mina", "1988-12-12"],
  ["Siobhan", "Murphy", null, "1993-02-14"],
  ["Chloé", "Dubois", null, "2000-06-06"],
  ["Zoë", "Martínez", null, "1996-09-09"],
  ["Marcus", "Williams", null, "1981-03-03"],
  ["Marcos", "Williamson", null, "1974-11-11"],
  ["Priya", "Raman", null, "1992-05-22"],
  ["Priyanka", "Ramanathan", null, "1989-08-08"],
  ["Daniel", "Kim", "Danny", "1986-10-02"],
  ["Danielle", "Kimball", null, "1995-07-07"],
  ["Theodore", "Brooks", "Teddy", "1968-01-20"],
  ["Thomas", "Brookes", "Tom", "1973-06-29"],
  ["Aaliyah", "Jackson", null, "2002-04-04"],
  ["Jacqueline", "Jacobs", "Jackie", "1964-09-15"],
  ["Mohammed", "Al-Sayed", "Mo", "1990-12-24"],
  ["Fatima", "Hassan", null, "1997-03-18"],
  ["Samuel", "Ortiz", "Sam", "1984-02-27"],
  ["Samantha", "Ortega", "Sam", "1991-10-13"],
  ["Grace", "Lindqvist", null, "1977-05-30"],
  ["Benjamin", "Adeyemi", "Ben", "1982-08-21"],
  ["Olivia", "Bennett", "Liv", "1999-11-02"],
  ["Noah", "Feldman", null, "1966-07-24"],
  ["Isabella", "Rossi", "Bella", "1993-01-16"],
  ["Ethan", "Park", null, "1980-04-09"],
  ["Hannah", "Schwartz", null, "1971-12-19"],
  ["Lucas", "Moreau", null, "1987-02-11"],
];

export const patients = PEOPLE.map(([firstName, lastName, preferredName, dob], i) => ({
  id: `pt_${String(i + 1).padStart(3, "0")}`,
  identity: { firstName, lastName, preferredName, mrn: String(4821000 + (i + 1) * 137) } as PatientIdentity,
  dob,
}));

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

    const grams: { patient: string; field: string; kind: string; gram: string }[] = [];
    for (const p of patients) {
      const rows = indexRows(EST, p.identity);
      await c.query("insert into patients (id, practice_id, enc, gram_counts) values ($1, $2, $3, $4)", [
        p.id,
        EST,
        encryptJson({ ...p.identity, dob: p.dob }),
        JSON.stringify(gramCounts(rows)),
      ]);
      for (const r of rows) grams.push({ patient: p.id, ...r });
    }
    await c.query(
      `insert into patient_grams (practice_id, patient_id, field, kind, gram)
       select $1, * from unnest($2::text[], $3::text[], $4::text[], $5::text[])
       on conflict do nothing`,
      [EST, grams.map((g) => g.patient), grams.map((g) => g.field), grams.map((g) => g.kind), grams.map((g) => g.gram)],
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

// Run only as a script, so bench/ can import PEOPLE without seeding.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
