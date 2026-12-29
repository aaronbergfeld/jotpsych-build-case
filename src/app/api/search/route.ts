import { search } from "@/lib/search";

// GET /api/search?q=&practice=&clinician=
// Deterministic Search (no model). Public by design for the demo: synthetic data, no sign-in.
export async function GET(req: Request) {
  const started = performance.now();
  const url = new URL(req.url);
  const query = (url.searchParams.get("q") ?? "").slice(0, 200);
  const practiceId = url.searchParams.get("practice");
  const clinicianId = url.searchParams.get("clinician");
  if (!practiceId || !clinicianId) {
    return Response.json({ error: "practice and clinician are required" }, { status: 400 });
  }
  const result = await search({ practiceId, clinicianId, query });
  const totalMs = Math.round((performance.now() - started) * 10) / 10;
  return Response.json(result, {
    headers: {
      "Cache-Control": "no-store",
      "Server-Timing": `db;dur=${result.dbMs}, search;dur=${result.serverMs}, total;dur=${totalMs}`,
    },
  });
}
