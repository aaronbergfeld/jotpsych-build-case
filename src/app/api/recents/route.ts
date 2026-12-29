import { sql } from "@/lib/db";

// POST /api/recents {practice, clinician, kind, id}: the clinician opened a result.
// Feeds the ranker's recent boost (and the empty bar's Recent list in a later slice).
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as
    | { practice?: string; clinician?: string; kind?: string; id?: string }
    | null;
  if (!body?.practice || !body.clinician || !body.id || !["patient", "page", "action"].includes(body.kind ?? "")) {
    return Response.json({ error: "practice, clinician, kind, id are required" }, { status: 400 });
  }
  const rows = await sql`
    insert into recents (clinician_id, kind, ref_id)
    select c.id, ${body.kind}, ${body.id} from clinicians c
    where c.id = ${body.clinician} and c.practice_id = ${body.practice}
    on conflict (clinician_id, kind, ref_id)
      do update set last_opened_at = now(), open_count = recents.open_count + 1
    returning ref_id`;
  return Response.json({ ok: rows.length > 0 });
}
