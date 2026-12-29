import { generateText, Output } from "ai";
import { z } from "zod";
import { model, MODEL_ID } from "@/lib/llm";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { sql } from "@/lib/db";

// Smoke test: proves key, model, structured output, and deploy all work end to end.
const schema = z.object({
  chiefComplaint: z.string(),
  phq9Mentioned: z.boolean(),
  evidence: z.array(z.object({ claim: z.string(), quote: z.string() })),
});

const SAMPLE = `Clinician: What brings you in today?
Patient: I've been sleeping maybe four hours a night and I can't focus at work.
Clinician: Your PHQ-9 today was 14, up from 9 last month.`;

export async function GET() {
  let db = "unreachable";
  try {
    const [row] = await sql`select now() as now`;
    db = `ok ${row.now}`;
  } catch {}
  return Response.json({ ok: true, model: MODEL_ID, keyConfigured: !!process.env.OPENAI_API_KEY, db });
}

export async function POST(req: Request) {
  if (!rateLimit(clientIp(req))) return Response.json({ error: "rate limited" }, { status: 429 });
  const started = Date.now();
  const { output, usage } = await generateText({
    model: model(),
    output: Output.object({ schema }),
    system: "Extract facts from a synthetic therapy transcript. Every claim must cite a verbatim quote.",
    prompt: SAMPLE,
  });
  return Response.json({ output, usage, latencyMs: Date.now() - started, model: MODEL_ID });
}
