import { z } from "zod";
import { actionSpec, displayDate } from "@/lib/ask-rules";
import { displayName, loadPatients } from "@/lib/patients";

// Pre-filled values from a Jot action card (/p/[key]?patient=&prefill=). The URL is user-
// controlled, so everything is re-checked here: the patient must be in this practice, slots
// must belong to this action, and enum values must be allowed. Nothing is sent from here.
const Prefill = z.record(z.string(), z.object({ v: z.string().max(200), s: z.enum(["typed", "patient_record", "default", "inferred"]) }));

const SOURCE_LABEL = { typed: "you typed", patient_record: "patient record", default: "default", inferred: "Jot inferred" } as const;

/** An Ask card's name slot ("Jane Q Doe") split into first and last name for Create patient. */
export function prefillName(prefill: string | null): { firstName?: string; lastName?: string } {
  try {
    const parsed = Prefill.safeParse(prefill ? JSON.parse(prefill) : {});
    const name = parsed.success ? parsed.data.name?.v.trim().replace(/\s+/g, " ") : undefined;
    if (!name) return {};
    const i = name.lastIndexOf(" ");
    return i > 0 ? { firstName: name.slice(0, i), lastName: name.slice(i + 1) } : { firstName: name };
  } catch {
    return {};
  }
}

export async function PrefillPanel({ actionKey, practiceId, patientId, prefill }: { actionKey: string; practiceId: string | null; patientId: string | null; prefill: string | null }) {
  if (!patientId && !prefill) return null;
  const spec = actionSpec(actionKey);
  const [patient] = patientId && practiceId ? await loadPatients(practiceId, [patientId]) : [];
  let values: { label: string; display: string; source: keyof typeof SOURCE_LABEL }[] = [];
  try {
    const parsed = Prefill.safeParse(prefill ? JSON.parse(prefill) : {});
    if (parsed.success) {
      values = Object.entries(parsed.data).flatMap(([slot, { v, s }]) => {
        const def = spec.slots[slot];
        if (!def) return [];
        if (def.kind === "enum" && !def.values.some((x) => x.value === v)) return [];
        return [{ label: def.label, display: def.kind === "date" ? displayDate(v) : v, source: s }];
      });
    }
  } catch {
    // malformed prefill: show none
  }
  return (
    <div className="mt-4 rounded-lg border border-indigo-100 bg-indigo-50/40 p-4 text-sm">
      <p className="mb-2 text-xs font-medium uppercase tracking-wide text-indigo-700">Pre-filled by Jot: review before sending</p>
      <dl className="grid grid-cols-[7rem_1fr_auto] gap-x-3 gap-y-1.5">
        {patientId && (
          <>
            <dt className="text-zinc-500">Patient</dt>
            <dd className="font-medium">{patient ? displayName(patient) : "Unknown patient (not in this practice)"}</dd>
            <dd className="text-xs text-zinc-400">checked</dd>
          </>
        )}
        {values.map((v) => (
          <div key={v.label} className="contents">
            <dt className="text-zinc-500">{v.label}</dt>
            <dd className="font-medium">{v.display}</dd>
            <dd className="text-xs text-zinc-400">{SOURCE_LABEL[v.source]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
