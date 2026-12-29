import { EventBatchSchema } from "@/lib/events";
import { recordEvents } from "@/lib/event-log";
import { clientIp, rateLimit } from "@/lib/rate-limit";

// POST /api/events {events: ClientEvent[]} -> 204.
// Body is read as text so navigator.sendBeacon (text/plain) and fetch keepalive both work.
// The raw query in each event is hashed and dropped here; see src/lib/event-privacy.ts.
export async function POST(req: Request) {
  if (!rateLimit(`events:${clientIp(req)}`, 240)) return new Response(null, { status: 429 });
  const text = await req.text();
  if (text.length > 64_000) return new Response(null, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  const parsed = EventBatchSchema.safeParse(body);
  if (!parsed.success) return Response.json({ error: "invalid events", issues: parsed.error.issues.slice(0, 5) }, { status: 400 });
  await recordEvents(parsed.data.events);
  return new Response(null, { status: 204 });
}
