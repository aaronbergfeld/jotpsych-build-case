import { loadEmptyBar } from "@/lib/empty-bar-data";
import { BLANK_PROMPT } from "@/lib/empty-bar";
import { DEFAULT_VARIANT, parseVariant } from "@/lib/variant";

// GET /api/empty-bar?practice=&clinician=&variant=suggest|blank
// The empty bar's sections (Today, Recent, Try next) for this clinician. One DB round trip.
// Blank skips the database entirely: it is only a prompt.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const practiceId = url.searchParams.get("practice");
  const clinicianId = url.searchParams.get("clinician");
  const variant = parseVariant(url.searchParams.get("variant")) ?? DEFAULT_VARIANT;
  if (!practiceId || !clinicianId) {
    return Response.json({ error: "practice and clinician are required" }, { status: 400 });
  }
  if (variant === "blank") {
    return Response.json({ variant, practiceState: null, sections: [], prompt: BLANK_PROMPT, serverMs: 0, dbMs: 0 }, { headers: { "Cache-Control": "no-store" } });
  }
  const bar = await loadEmptyBar({ practiceId, clinicianId, variant });
  if (!bar) return Response.json({ error: "unknown clinician for this practice" }, { status: 404 });
  return Response.json(bar, {
    headers: { "Cache-Control": "no-store", "Server-Timing": `db;dur=${bar.dbMs}, total;dur=${bar.serverMs}` },
  });
}
