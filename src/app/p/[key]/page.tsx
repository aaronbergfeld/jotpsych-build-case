import Link from "next/link";
import { Suspense } from "react";
import { gateFailure, getClinicianContext, getEntry } from "@/lib/registry";
import { recordActionRun } from "@/lib/action-history";
import { PatientForm } from "@/components/patient-form";
import { PrefillPanel, prefillName } from "./prefill";

// Stub of an existing JotPsych page or flow, opened from the Home bar. Real flows are out of
// scope; this proves the target resolves and that the gate is enforced here too, not only in
// Search. /p/[key]?practice=&clinician=
export default function StubPage({ params, searchParams }: PageProps<"/p/[key]">) {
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
          <Stub params={params} searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}

async function Stub({ params, searchParams }: Pick<PageProps<"/p/[key]">, "params" | "searchParams">) {
  const { key } = await params;
  const sp = await searchParams;
  const practice = typeof sp.practice === "string" ? sp.practice : null;
  const clinician = typeof sp.clinician === "string" ? sp.clinician : null;
  const [entry, ctx] = await Promise.all([
    getEntry(key),
    practice && clinician ? getClinicianContext(practice, clinician) : Promise.resolve(null),
  ]);

  if (!entry) return <p className="text-sm text-zinc-500">No page or action called “{key}”.</p>;
  const failed = ctx ? gateFailure(entry, ctx) : "permission";
  if (failed) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">
        <p className="font-medium">You don&apos;t have access to this.</p>
        <p className="text-amber-800">Blocked by its {failed} gate for this clinician.</p>
      </div>
    );
  }
  // Opening an action's flow past its gate counts as running it: it drops off Try next.
  // Idempotent within a few seconds, so a refresh or re-render isn't a second run.
  if (entry.kind === "action" && ctx) await recordActionRun(ctx.practiceId, ctx.clinicianId, entry.key);
  // Create patient is a real flow (#12): it writes the patient and its index rows in one
  // transaction. Pre-filled from an Ask card's name slot when there is one.
  if (entry.key === "create_patient" && ctx) {
    return (
      <div className="rounded-xl border border-zinc-200 bg-white p-6">
        <p className="text-xs uppercase tracking-wide text-zinc-400">Action</p>
        <h1 className="text-2xl font-semibold">{entry.label}</h1>
        <p className="text-zinc-500">Searchable from the Home bar as soon as it&apos;s saved. An MRN is assigned.</p>
        <PatientForm
          practiceId={ctx.practiceId}
          clinicianId={ctx.clinicianId}
          defaults={prefillName(typeof sp.prefill === "string" ? sp.prefill : null)}
        />
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-6">
      <p className="text-xs uppercase tracking-wide text-zinc-400">{entry.kind === "page" ? "Page" : "Action"}</p>
      <h1 className="text-2xl font-semibold">{entry.label}</h1>
      {entry.description && <p className="text-zinc-500">{entry.description}</p>}
      <PrefillPanel actionKey={entry.key} practiceId={practice} patientId={typeof sp.patient === "string" ? sp.patient : null} prefill={typeof sp.prefill === "string" ? sp.prefill : null} />
      <p className="mt-4 rounded-md bg-zinc-50 p-3 text-sm text-zinc-500">
        Stub of the existing {entry.kind === "page" ? "page" : "flow"}. The Home bar&apos;s job ends here: it found this,
        checked the gate, and opened it.
      </p>
    </div>
  );
}
