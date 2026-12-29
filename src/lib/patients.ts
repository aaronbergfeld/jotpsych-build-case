import { sql } from "@/lib/db";
import { decryptJson } from "@/lib/phi-crypto";

/** Decrypted patient display fields. Only ever built server-side. */
export interface Patient {
  id: string;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  mrn: string;
  dob: string;
}

export function decryptPatient(id: string, enc: string): Patient {
  const p = decryptJson<Omit<Patient, "id">>(enc);
  return { id, ...p, preferredName: p.preferredName ?? null };
}

/** "Katherine (Kate) O'Brien" */
export function displayName(p: Patient): string {
  return p.preferredName && p.preferredName !== p.firstName
    ? `${p.firstName} (${p.preferredName}) ${p.lastName}`
    : `${p.firstName} ${p.lastName}`;
}

/** Load and decrypt patients by id, scoped to a practice. Unknown ids are dropped. */
export async function loadPatients(practiceId: string, ids: string[]): Promise<Patient[]> {
  if (!ids.length) return [];
  const rows = (await sql`select id, enc from patients where practice_id = ${practiceId} and id = any(${ids})`) as {
    id: string;
    enc: string;
  }[];
  return rows.map((r) => decryptPatient(r.id, r.enc));
}
