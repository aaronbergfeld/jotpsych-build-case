"use client";

import { useActionState } from "react";
import { savePatient, type SavePatientState } from "@/app/patients/actions";

export interface PatientFormDefaults {
  firstName?: string;
  lastName?: string;
  preferredName?: string | null;
  dob?: string;
}

/** Minimal create / rename form. Display fields only; the MRN is assigned on create and kept. */
export function PatientForm({
  practiceId,
  clinicianId,
  patientId,
  defaults,
}: {
  practiceId: string;
  clinicianId: string;
  patientId?: string;
  defaults: PatientFormDefaults;
}) {
  const [state, action, pending] = useActionState<SavePatientState, FormData>(savePatient, {});
  const input = "rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm";
  return (
    <form action={action} className="mt-4 grid grid-cols-2 gap-3 text-sm">
      <input type="hidden" name="practice" value={practiceId} />
      <input type="hidden" name="clinician" value={clinicianId} />
      {patientId && <input type="hidden" name="patientId" value={patientId} />}
      <label className="flex flex-col gap-1">
        <span className="text-zinc-500">First name</span>
        <input name="firstName" required maxLength={60} defaultValue={defaults.firstName} className={input} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-zinc-500">Last name</span>
        <input name="lastName" required maxLength={60} defaultValue={defaults.lastName} className={input} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-zinc-500">Preferred name (optional)</span>
        <input name="preferredName" maxLength={60} defaultValue={defaults.preferredName ?? ""} className={input} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-zinc-500">Date of birth</span>
        <input name="dob" type="date" required defaultValue={defaults.dob} className={input} />
      </label>
      <div className="col-span-2 flex items-center gap-3">
        <button type="submit" disabled={pending} className="rounded-md bg-indigo-600 px-3 py-1.5 font-medium text-white disabled:opacity-50">
          {pending ? "Saving…" : patientId ? "Save changes" : "Create patient"}
        </button>
        {state.error && <span className="text-red-700">{state.error}</span>}
      </div>
    </form>
  );
}
