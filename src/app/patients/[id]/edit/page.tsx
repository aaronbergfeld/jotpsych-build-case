import Link from "next/link";
import { Suspense } from "react";
import { getClinicianContext } from "@/lib/registry";
import { displayName, loadPatients } from "@/lib/patients";
import { PatientForm } from "@/components/patient-form";

// Edit / rename a patient (#12). /patients/[id]/edit?practice=&clinician=[&saved=created|updated]
// Gate: the clinician must belong to the practice and hold edit_patients (checked again in the action).
export default function EditPatientPage({ params, searchParams }: PageProps<"/patients/[id]/edit">) {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-zinc-50 text-zinc-900">
      <header className="flex items-center gap-3 border-b border-zinc-200 bg-white px-6 py-3">
        <span className="font-semibold text-indigo-700">JotPsych</span>
        <Link href="/" className="ml-auto text-sm text-indigo-700 hover:underline">
          ← Back to Home
        </Link>
      </header>
      <main className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-6 pt-16">
        <Suspense fallback={<p className="text-sm text-zinc-500">Loading…</p>}>
          <Edit params={params} searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}

async function Edit({ params, searchParams }: Pick<PageProps<"/patients/[id]/edit">, "params" | "searchParams">) {
  const { id } = await params;
  const sp = await searchParams;
  const practice = typeof sp.practice === "string" ? sp.practice : null;
  const clinician = typeof sp.clinician === "string" ? sp.clinician : null;
  const ctx = practice && clinician ? await getClinicianContext(practice, clinician) : null;
  if (!ctx || !ctx.permissions.includes("edit_patients")) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">
        <p className="font-medium">You don&apos;t have access to this.</p>
        <p className="text-amber-800">Editing patients needs the edit_patients permission.</p>
      </div>
    );
  }
  const [patient] = await loadPatients(ctx.practiceId, [id]);
  if (!patient) return <p className="text-sm text-zinc-500">No such patient in this practice.</p>;
  const saved = sp.saved === "created" || sp.saved === "updated" ? sp.saved : null;
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-6">
      <p className="text-xs uppercase tracking-wide text-zinc-400">Patient</p>
      <h1 className="text-2xl font-semibold">{displayName(patient)}</h1>
      <p className="text-zinc-500">
        MRN {patient.mrn} · DOB {patient.dob}
      </p>
      {saved && (
        <p className="mt-4 rounded-md bg-emerald-50 p-3 text-sm text-emerald-800">
          {saved === "created" ? "Created." : "Saved."} The search index was updated in the same transaction:{" "}
          <Link href="/" className="font-medium underline">
            search for them on Home
          </Link>{" "}
          now, typos included{saved === "updated" ? "; the old name no longer matches" : ""}.
        </p>
      )}
      <PatientForm
        key={`${patient.firstName}|${patient.lastName}|${patient.preferredName}|${patient.dob}`}
        practiceId={ctx.practiceId}
        clinicianId={ctx.clinicianId}
        patientId={patient.id}
        defaults={patient}
      />
    </div>
  );
}
