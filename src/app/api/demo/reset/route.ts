import { resetDemoHistory } from "@/lib/action-history";

// POST /api/demo/reset {practice, clinician}: replay the demo. Clears this clinician's action
// history and recents and restores the seeded recents. Scoped to one clinician: the database
// is shared with prod.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { practice?: string; clinician?: string } | null;
  if (!body?.practice || !body.clinician) {
    return Response.json({ error: "practice and clinician are required" }, { status: 400 });
  }
  const ok = await resetDemoHistory(body.practice, body.clinician);
  return Response.json({ ok }, { status: ok ? 200 : 404 });
}
