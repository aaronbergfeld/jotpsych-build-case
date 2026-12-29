import { z } from "zod";
import { serverShouldSkipModel } from "@/lib/ask-rules";
import { resolveAsk } from "@/lib/jot";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { search } from "@/lib/search";

// POST /api/ask {text, practice, clinician} -> {result, meta}
// Ask: one model call, made only on Enter (ADR 0002). Public by design for the demo
// (synthetic data, no sign-in), so it's rate limited per IP to protect the API budget.
const Body = z.strictObject({
  text: z.string().trim().min(1).max(300),
  practice: z.string().min(1).max(64),
  clinician: z.string().min(1).max(64),
});

export async function POST(req: Request) {
  const started = performance.now();
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid body" }, { status: 400 });
  const { text, practice, clinician } = parsed.data;
  if (!rateLimit(`ask:${clientIp(req)}`, 12, 60_000)) {
    return Response.json({ error: "Too many requests to Jot. Wait a minute and try again." }, { status: 429 });
  }

  // Cheap skip: a strong Search match that doesn't read as a request or question opens directly.
  // The client already enforces this; this covers Enter pressed before Search answered.
  const s = await search({ practiceId: practice, clinicianId: clinician, query: text });
  if (s.top && serverShouldSkipModel(s.strength, text)) {
    return Response.json(
      { result: { kind: "use_search", top: s.top }, meta: { model: null, modelMs: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, costUsd: 0, serverMs: s.serverMs, notes: ["strong match: no model call"] } },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const { result, meta } = await resolveAsk({ text, practiceId: practice, clinicianId: clinician });
  const totalMs = Math.round(performance.now() - started);
  // Server log: timings and token counts only. Never the text, names or result labels.
  console.log(JSON.stringify({ ask: result.kind, model: meta.model, modelMs: meta.modelMs, in: meta.inputTokens, out: meta.outputTokens, usd: meta.costUsd, totalMs }));
  return Response.json(
    { result, meta: { ...meta, totalMs } },
    { headers: { "Cache-Control": "no-store", "Server-Timing": `model;dur=${meta.modelMs}, total;dur=${totalMs}` } },
  );
}
