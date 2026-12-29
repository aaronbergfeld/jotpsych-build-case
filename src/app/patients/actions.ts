"use server";

import { redirect } from "next/navigation";
import { getClinicianContext } from "@/lib/registry";
import { createPatient, PatientInput, updatePatient } from "@/lib/patient-write";

export interface SavePatientState {
  error?: string;
}

/**
 * Create or rename a patient (#12). Gate-checked here, not only in the UI: the clinician must
 * belong to the practice and hold edit_patients. The write encrypts the patient and updates
 * the blind index in one transaction (patient-write.ts), so Search finds the result at once.
 */
export async function savePatient(_prev: SavePatientState, form: FormData): Promise<SavePatientState> {
  const practice = String(form.get("practice") ?? "");
  const clinician = String(form.get("clinician") ?? "");
  const patientId = String(form.get("patientId") ?? "") || null;
  const ctx = practice && clinician ? await getClinicianContext(practice, clinician) : null;
  if (!ctx || !ctx.permissions.includes("edit_patients")) return { error: "You don't have permission to edit patients." };
  const parsed = PatientInput.safeParse({
    firstName: form.get("firstName"),
    lastName: form.get("lastName"),
    preferredName: form.get("preferredName") || null,
    dob: form.get("dob"),
  });
  if (!parsed.success) return { error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  let id: string;
  try {
    id = patientId ? (await updatePatient(ctx.practiceId, patientId, parsed.data)).id : (await createPatient(ctx.practiceId, parsed.data)).id;
  } catch (err) {
    console.error("savePatient failed", (err as Error).message);
    return { error: patientId ? "Couldn't save: patient not found in this practice." : "Couldn't save the patient. Try again." };
  }
  const qs = new URLSearchParams({ practice: ctx.practiceId, clinician: ctx.clinicianId, saved: patientId ? "updated" : "created" });
  redirect(`/patients/${id}/edit?${qs}`);
}
