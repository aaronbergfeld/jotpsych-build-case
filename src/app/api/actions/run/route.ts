import { recordActionRun } from "@/lib/action-history";
import { gateFailure, getClinicianContext, getEntry } from "@/lib/registry";

// POST /api/actions/run {practice, clinician, key}: the clinician started an action's flow.
// Gate-checked and idempotent (see recordActionRun). The /p/[key] stub records runs itself;
// this is for flows that open elsewhere (e.g. an action card).
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { practice?: string; clinician?: string; key?: string } | null;
  if (!body?.practice || !body.clinician || !body.key) {
    return Response.json({ error: "practice, clinician, key are required" }, { status: 400 });
  }
  const [entry, ctx] = await Promise.all([getEntry(body.key), getClinicianContext(body.practice, body.clinician)]);
  if (!entry || entry.kind !== "action") return Response.json({ error: "unknown action" }, { status: 404 });
  if (!ctx) return Response.json({ error: "unknown clinician for this practice" }, { status: 404 });
  const failed = gateFailure(entry, ctx);
  if (failed) return Response.json({ error: `blocked by ${failed} gate` }, { status: 403 });
  return Response.json({ ok: await recordActionRun(body.practice, body.clinician, body.key) });
}
