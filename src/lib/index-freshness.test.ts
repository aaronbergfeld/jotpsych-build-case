import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool as PoolT, PoolClient } from "@neondatabase/serverless";

// Integration tests for #12 against the real database (Neon, shared with prod), on a throwaway
// practice that is created here and deleted afterwards. Skipped when no DATABASE_URL is set.
if (!process.env.DATABASE_URL && existsSync(".env.local")) process.loadEnvFile(".env.local");
const DB = process.env.DATABASE_URL ?? "";
const live = /^postgres(ql)?:\/\//.test(DB) && !DB.includes("127.0.0.1:1/");

const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
const PRACTICE = `pr_test_${suffix}`;
const CLINICIAN = `cl_test_${suffix}`;

let search: typeof import("./search").search;
let pw: typeof import("./patient-write");
let rot: typeof import("./key-rotation");
let sql: typeof import("./db").sql;
let pool: PoolT;
let client: PoolClient;

const BASE = [
  { firstName: "Maya", lastName: "Thompson", dob: "1988-03-14" },
  { firstName: "Maia", lastName: "Patel", dob: "1990-07-02" },
  { firstName: "Katherine", lastName: "O'Brien", preferredName: "Kate", dob: "1979-11-30" },
  { firstName: "Liz", lastName: "Chen", dob: "1985-01-21" },
];

async function topPatient(query: string): Promise<string | null> {
  const r = await search({ practiceId: PRACTICE, clinicianId: CLINICIAN, query });
  return r.groups.find((g) => g.kind === "patient")?.results[0]?.id ?? null;
}

async function patientIds(query: string): Promise<string[]> {
  const r = await search({ practiceId: PRACTICE, clinicianId: CLINICIAN, query });
  return r.groups.find((g) => g.kind === "patient")?.results.map((x) => x.id) ?? [];
}

/** gram_df rows that disagree with count(*) over patient_grams, per (gram, key_version). */
async function dfMismatches(): Promise<number> {
  const [r] = (await sql`
    select count(*)::int as n from (
      select gram, key_version, count(*)::int as df from patient_grams where practice_id = ${PRACTICE} group by 1, 2
    ) a full outer join (
      select gram, key_version, df from gram_df where practice_id = ${PRACTICE}
    ) d using (gram, key_version)
    where a.df is distinct from d.df`) as { n: number }[];
  return r.n;
}

async function rowsByVersion(): Promise<Record<number, number>> {
  const rows = (await sql`
    select key_version as v, count(*)::int as n from patient_grams where practice_id = ${PRACTICE} group by 1`) as { v: number; n: number }[];
  return Object.fromEntries(rows.map((r) => [r.v, r.n]));
}

async function versions(): Promise<{ cur: number; nxt: number | null }> {
  const [r] = (await sql`select index_key_version as cur, index_key_next as nxt from practices where id = ${PRACTICE}`) as {
    cur: number;
    nxt: number | null;
  }[];
  return r;
}

describe.skipIf(!live)("index freshness and key rotation (live DB, throwaway practice)", { timeout: 120_000 }, () => {
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    ({ search } = await import("./search"));
    pw = await import("./patient-write");
    rot = await import("./key-rotation");
    ({ sql } = await import("./db"));
    const { Pool } = await import("@neondatabase/serverless");
    pool = new Pool({ connectionString: DB });
    client = await pool.connect();
    await sql`insert into practices (id, name, plan, flags) values (${PRACTICE}, 'Test practice (#12, deleted after tests)', 'pro', '{}')`;
    await sql`insert into clinicians (id, practice_id, name, role, permissions)
              values (${CLINICIAN}, ${PRACTICE}, 'Test Clinician', 'therapist', ${["view_patients", "edit_patients"]})`;
    for (const p of BASE) ids[p.lastName] = (await pw.createPatient(PRACTICE, pw.PatientInput.parse(p))).id;
  }, 120_000);

  afterAll(async () => {
    // Index rows first, in one statement (one df trigger run), then the practice cascades.
    await sql`delete from patient_grams where practice_id = ${PRACTICE}`.catch(() => {});
    await sql`delete from practices where id = ${PRACTICE}`.catch(() => {});
    client?.release();
    await pool?.end();
  });

  it("read-your-writes: a new patient is found by a misspelled search right after the save", async () => {
    const { id, mrn } = await pw.createPatient(PRACTICE, pw.PatientInput.parse({ firstName: "Rosalind", lastName: "Featherstone", dob: "1972-05-09" }));
    ids.Featherstone = id;
    expect(mrn).toMatch(/^\d{7,}$/);
    expect(await topPatient("rosalnd fethrstone")).toBe(id);
    expect(await topPatient(mrn)).toBe(id);
    expect(await dfMismatches()).toBe(0);
  });

  it("rename: the old name no longer matches, the new one does, MRN kept", async () => {
    const id = ids.Featherstone;
    const before = (await sql`select count(*)::int as n from patient_grams where patient_id = ${id}`)[0].n;
    const p = await pw.updatePatient(PRACTICE, id, pw.PatientInput.parse({ firstName: "Rosalind", lastName: "Ashcombe", dob: "1972-05-09" }));
    expect(await patientIds("featherstone")).not.toContain(id);
    expect(await topPatient("rosalind ashcomb")).toBe(id);
    expect(await topPatient(p.mrn)).toBe(id);
    const after = (await sql`select count(*)::int as n from patient_grams where patient_id = ${id}`)[0].n;
    expect(after).toBeGreaterThan(0);
    expect(after).toBeLessThanOrEqual(before + 2);
    expect(await dfMismatches()).toBe(0);
  });

  it("rename refuses a patient from another practice", async () => {
    await expect(pw.updatePatient(PRACTICE, "pt_001", pw.PatientInput.parse({ firstName: "X", lastName: "Y", dob: "2000-01-01" }))).rejects.toThrow(
      /unknown patient/,
    );
  });

  it("rotation interrupted mid-build, then after build: search keeps reading v1; a re-run finishes", async () => {
    const n = Object.keys(ids).length;
    // Crash after the first batch of 2 patients commits.
    await expect(
      rot.rotateKey(client, PRACTICE, {
        batchSize: 2,
        onBatch: (done) => {
          if (done >= 2) throw new rot.SimulatedCrash("crash mid-build");
        },
      }),
    ).rejects.toThrow(/crash mid-build/);
    expect(await versions()).toEqual({ cur: 1, nxt: 2 });
    for (const [last, id] of Object.entries(ids)) expect(await topPatient(last === "Featherstone" ? "rosalind ashcombe" : last)).toBe(id);
    // Second attempt dies right after the build finishes (before the flip).
    await expect(rot.rotateKey(client, PRACTICE, { batchSize: 2, crashAfter: "build" })).rejects.toThrow(/after build/);
    expect(await versions()).toEqual({ cur: 1, nxt: 2 });
    expect(await topPatient("maya thompson")).toBe(ids.Thompson);
    expect(await dfMismatches()).toBe(0);
    // Re-run completes: flipped to v2, v1 rows gone, everyone findable, df exact.
    const r = await rot.rotateKey(client, PRACTICE, { batchSize: 2 });
    expect(r).toMatchObject({ resumed: true, from: 1, to: 2, patients: n });
    expect(await versions()).toEqual({ cur: 2, nxt: null });
    expect(Object.keys(await rowsByVersion())).toEqual(["2"]);
    expect(await topPatient("maia patel")).toBe(ids.Patel);
    expect(await topPatient("kate obrien")).toBe(ids["O'Brien"]);
    expect(await dfMismatches()).toBe(0);
  });

  it("rotation interrupted after the flip: a re-run only drops the old rows", async () => {
    await expect(rot.rotateKey(client, PRACTICE, { crashAfter: "flip" })).rejects.toThrow(/after flip/);
    expect(await versions()).toEqual({ cur: 3, nxt: null });
    expect(Object.keys(await rowsByVersion()).sort()).toEqual(["2", "3"]);
    expect(await topPatient("liz chen")).toBe(ids.Chen);
    const r = await rot.rotateKey(client, PRACTICE);
    expect(r.resumed).toBe(true);
    expect(r.rowsWritten).toBe(0);
    expect(r.rowsDropped).toBeGreaterThan(0);
    expect(Object.keys(await rowsByVersion())).toEqual(["3"]);
    expect(await dfMismatches()).toBe(0);
  });

  it("a write during rotation is findable before and after the flip; a rename during rotation drops the old name in both", async () => {
    await expect(rot.rotateKey(client, PRACTICE, { crashAfter: "start" })).rejects.toThrow(/after start/);
    expect(await versions()).toEqual({ cur: 3, nxt: 4 });
    const { id } = await pw.createPatient(PRACTICE, pw.PatientInput.parse({ firstName: "Quentin", lastName: "Blackwood", dob: "1966-02-17" }));
    // Written under both versions, in the same transaction.
    const byV = (await sql`select key_version as v, count(*)::int as n from patient_grams where patient_id = ${id} group by 1 order by 1`) as {
      v: number;
      n: number;
    }[];
    expect(byV.map((r) => r.v)).toEqual([3, 4]);
    expect(byV[0].n).toBe(byV[1].n);
    expect(await topPatient("quentn blackwod")).toBe(id);
    await pw.updatePatient(PRACTICE, ids.Chen, pw.PatientInput.parse({ firstName: "Elizabeth", lastName: "Chen-Marlowe", preferredName: "Liz", dob: "1985-01-21" }));
    expect(await topPatient("liz chen marlowe")).toBe(ids.Chen);
    // Finish the rotation: flip to v4 and drop v3.
    await rot.rotateKey(client, PRACTICE);
    expect(await versions()).toEqual({ cur: 4, nxt: null });
    expect(await topPatient("quentn blackwod")).toBe(id);
    expect(await topPatient("elizabeth marlowe")).toBe(ids.Chen);
    expect(await patientIds("featherstone")).not.toContain(ids.Featherstone);
    expect(await dfMismatches()).toBe(0);
  });

  it("search recovers when its key-version hint is more than one rotation behind", async () => {
    const im = await import("./index-keys");
    im.rememberKeyVersion(PRACTICE, 1);
    expect(await topPatient("maya thompson")).toBe(ids.Thompson);
    expect(im.keyVersionHint(PRACTICE)).toBe(4);
  });
});
