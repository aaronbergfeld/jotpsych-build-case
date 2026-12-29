import { randomBytes } from "node:crypto";
import { z } from "zod";
import { sql } from "@/lib/db";
import { activeIndexConfig, gramCounts, indexRows, type IndexConfig, type IndexRow } from "@/lib/blind-index";
import { encryptJson } from "@/lib/phi-crypto";
import { decryptPatient, type Patient } from "@/lib/patients";
import type { SqlStatement } from "@/lib/search";

/**
 * Patient writes (#12): create and rename keep the blind index fresh. The encrypted row and its
 * index rows are written in ONE transaction (the Neon HTTP driver's non-interactive
 * `sql.transaction([...])`), so a new patient is searchable the moment the save returns and a
 * rename never leaves the old name's grams behind.
 *
 * Key rotation: the first statement, lock_index_versions() (0004), holds the practice row FOR
 * SHARE and checks we hashed rows for the current version and, mid-rotation, the next one. The
 * rows are hashed before the transaction (HTTP transactions can't branch), under the current
 * version and current + 1, so a rotation that starts or flips between our read and our write
 * is still covered; only the insert's join keeps the versions the practice wants right now.
 * If the versions moved further than that, the lock raises and we retry once with fresh ones.
 */

export const PatientInput = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  preferredName: z
    .string()
    .trim()
    .max(60)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null)),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD"),
});
export type PatientInput = z.infer<typeof PatientInput>;

/** Runs statements in one transaction and returns each statement's rows. Injectable for tests. */
export type TxFn = (statements: SqlStatement[]) => Promise<Record<string, unknown>[][]>;
/** Runs one statement outside a transaction. */
export type QueryFn = (text: string, values: unknown[]) => Promise<Record<string, unknown>[]>;

export interface WriteDeps {
  tx?: TxFn;
  query?: QueryFn;
  cfg?: IndexConfig;
}

const neonTx: TxFn = (statements) =>
  sql.transaction((txn) => statements.map((s) => txn.query(s.text, s.values))) as Promise<Record<string, unknown>[][]>;
const neonQuery: QueryFn = (text, values) => sql.query(text, values) as Promise<Record<string, unknown>[]>;

const VERSION_CHANGED = "index_key_version_changed";

interface VersionedRow extends IndexRow {
  keyVersion: number;
}

/** Index rows for every version that may need writing: current and current + 1 (and next if set). */
export function rowsForVersions(practiceId: string, p: Patient, versions: number[], cfg: IndexConfig): VersionedRow[] {
  return [...new Set(versions)].flatMap((v) => indexRows(practiceId, p, cfg, { keyVersion: v }).map((r) => ({ ...r, keyVersion: v })));
}

function writeVersions(cur: number, next: number | null): number[] {
  return [...new Set([cur, cur + 1, ...(next ? [next] : [])])];
}

function lockStatement(practiceId: string, versions: number[]): SqlStatement {
  return { text: "select cur, nxt from lock_index_versions($1, $2::int[])", values: [practiceId, versions] };
}

/** Inserts the rows of the versions the practice wants right now (current, plus next mid-rotation). */
function gramsStatement(practiceId: string, patientId: string, rows: VersionedRow[]): SqlStatement {
  return {
    text: `insert into patient_grams (practice_id, patient_id, field, kind, gram, key_version)
      select $1, $2, x.f, x.k, x.g, x.v
      from unnest($3::text[], $4::text[], $5::text[], $6::int[]) as x(f, k, g, v)
      join practices p on p.id = $1 and (x.v = p.index_key_version or x.v = p.index_key_next)
      where exists (select 1 from patients where id = $2 and practice_id = $1)
      on conflict do nothing`,
    values: [practiceId, patientId, rows.map((r) => r.field), rows.map((r) => r.kind), rows.map((r) => r.gram), rows.map((r) => r.keyVersion)],
  };
}

function countsJson(p: Patient, practiceId: string, cfg: IndexConfig): string {
  return JSON.stringify(cfg.gramCounts ? gramCounts(indexRows(practiceId, p, cfg)) : {});
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (String((err as Error)?.message ?? err).includes(VERSION_CHANGED)) return fn();
    throw err;
  }
}

/** New patient id. Not derived from anything about the patient. */
export function newPatientId(): string {
  return `pt_${randomBytes(6).toString("hex")}`;
}

export async function createPatient(
  practiceId: string,
  input: PatientInput,
  deps: WriteDeps = {},
): Promise<{ id: string; mrn: string }> {
  const query = deps.query ?? neonQuery;
  const tx = deps.tx ?? neonTx;
  const cfg = deps.cfg ?? activeIndexConfig();
  const id = newPatientId();
  return withRetry(async () => {
    // One read: the practice's key versions and an MRN (MRNs are encrypted, so no max() in SQL).
    const [pre] = (await query(
      "select index_key_version as cur, index_key_next as nxt, nextval('patient_mrn_seq')::text as mrn from practices where id = $1",
      [practiceId],
    )) as { cur: number; nxt: number | null; mrn: string }[];
    if (!pre) throw new Error("unknown practice");
    const patient: Patient = { id, ...input, preferredName: input.preferredName ?? null, mrn: pre.mrn };
    const versions = writeVersions(pre.cur, pre.nxt);
    const { id: _id, ...fields } = patient;
    void _id;
    await tx([
      lockStatement(practiceId, versions),
      {
        text: "insert into patients (id, practice_id, enc, gram_counts) values ($1, $2, $3, $4::jsonb)",
        values: [id, practiceId, encryptJson(fields), countsJson(patient, practiceId, cfg)],
      },
      gramsStatement(practiceId, id, rowsForVersions(practiceId, patient, versions, cfg)),
    ]);
    return { id, mrn: pre.mrn };
  });
}

/** Rename / edit display fields. The MRN is kept. The patient must belong to the practice. */
export async function updatePatient(
  practiceId: string,
  patientId: string,
  input: PatientInput,
  deps: WriteDeps = {},
): Promise<Patient> {
  const query = deps.query ?? neonQuery;
  const tx = deps.tx ?? neonTx;
  const cfg = deps.cfg ?? activeIndexConfig();
  return withRetry(async () => {
    const [pre] = (await query(
      `select pt.enc, pr.index_key_version as cur, pr.index_key_next as nxt
       from patients pt join practices pr on pr.id = pt.practice_id
       where pt.id = $1 and pt.practice_id = $2`,
      [patientId, practiceId],
    )) as { enc: string; cur: number; nxt: number | null }[];
    if (!pre) throw new Error("unknown patient");
    const old = decryptPatient(patientId, pre.enc);
    const patient: Patient = { ...old, ...input, preferredName: input.preferredName ?? null, id: patientId, mrn: old.mrn };
    const versions = writeVersions(pre.cur, pre.nxt);
    const { id: _id, ...fields } = patient;
    void _id;
    await tx([
      lockStatement(practiceId, versions),
      {
        text: "update patients set enc = $3, gram_counts = $4::jsonb where id = $1 and practice_id = $2",
        values: [patientId, practiceId, encryptJson(fields), countsJson(patient, practiceId, cfg)],
      },
      // Every version's rows go: the old name's grams must not match any more, in any version.
      // One statement, so the gram_df trigger adjusts df once for the whole set.
      { text: "delete from patient_grams where patient_id = $1 and practice_id = $2", values: [patientId, practiceId] },
      gramsStatement(practiceId, patientId, rowsForVersions(practiceId, patient, versions, cfg)),
    ]);
    return patient;
  });
}
