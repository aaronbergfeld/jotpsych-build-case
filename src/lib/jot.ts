import { generateText, Output } from "ai";
import { z } from "zod";
import { sql } from "@/lib/db";
import { MODEL_ID, model } from "@/lib/llm";
import { loadPatients } from "@/lib/patients";
import { entryFromRow, gateFailure, isVisible, type ClinicianContext, type Plan, type RegistryEntry } from "@/lib/registry";
import { search, type SearchResponse, type SearchParams } from "@/lib/search";
import {
  ACTION_SLOTS,
  costUsd,
  extractNameSpans,
  matchType,
  validateOutput,
  type AskMeta,
  type AskResult,
  type EntryLite,
  type MentionGroup,
  type ModelOutput,
} from "@/lib/ask-rules";

/**
 * Jot resolver (Ask). text + practice + clinician -> an answer, one action card, or "not sure".
 *
 *  1. Search, server-side, on each span that might be a patient's name (blind index; names
 *     stay on the server). Gate-checked pages and actions come from the registry.
 *  2. ONE schema-validated model call. The model sees only: the typed text, today's date, the
 *     pages/actions this clinician can open (and the names of ones they can't), and for each
 *     possible patient mention an opaque ref ("p1") with how it matched. No patient names,
 *     DOB, MRN, notes or appointment details beyond "appointment with you today".
 *  3. Post-validation (ask-rules.ts validateOutput): gates, patient existence, deterministic
 *     disambiguation, slot enums/dates/quotes, confidence. Any failure -> "not sure".
 */

export interface AskInput {
  text: string;
  practiceId: string;
  clinicianId: string;
}

export interface AskResponse {
  result: AskResult;
  meta: AskMeta;
}

export interface ModelCall {
  system: string;
  prompt: string;
  schema: typeof OUTPUT_SCHEMA;
}

export interface ModelReply {
  output: ModelOutput;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  ms: number;
}

export interface JotDeps {
  loadContext(practiceId: string, clinicianId: string): Promise<{ ctx: ClinicianContext; timezone: string; entries: RegistryEntry[] } | null>;
  search(params: SearchParams): Promise<SearchResponse>;
  loadPatients(practiceId: string, ids: string[]): Promise<{ id: string }[]>;
  lastVisitTypes(practiceId: string, clinicianId: string, ids: string[]): Promise<Record<string, string>>;
  callModel(call: ModelCall): Promise<ModelReply>;
  modelId: string;
  now(): Date;
}

/** Strict-mode compatible (every field required; nullable instead of optional). */
export const OUTPUT_SCHEMA = z.object({
  kind: z.enum(["action", "answer", "unclear"]).describe("action: a request to do something; answer: a how-to / where-is question; unclear: neither, or you can't tell"),
  confidence: z.enum(["high", "medium", "low"]),
  action_key: z.string().nullable().describe("One key from AVAILABLE ACTIONS, or null"),
  patient_ref: z.string().nullable().describe("A ref from PATIENT MENTIONS (e.g. p1) if the request is about that person, else null"),
  slots: z
    .array(
      z.object({
        name: z.string(),
        value: z.string(),
        source: z.enum(["typed", "default", "inferred"]),
        quote: z.string().nullable().describe("For typed: the exact words from the text"),
        reason: z.string().nullable().describe("For inferred: a short why"),
      }),
    )
    .describe("Only slots the action lists. Omit anything not stated or clearly implied."),
  answer: z.string().nullable().describe("For kind=answer: 1-3 short sentences naming where to go"),
  page_keys: z.array(z.string()).describe("Keys of pages/actions your answer points to (from AVAILABLE lists only)"),
  reason: z.string().describe("One short sentence: why this result (shown to the clinician when unsure)"),
});

const SYSTEM = `You are Jot, the assistant inside JotPsych (software for behavioral health clinicians). A clinician typed into the Home bar and pressed Enter. Decide ONE of:
- kind "action": they want to start something. Pick exactly one action_key from AVAILABLE ACTIONS and pre-fill its slots. The card only opens the existing flow; nothing is sent.
- kind "answer": they ask how or where to do something. Answer in 1-3 short sentences that name the page (by its label) and list its key in page_keys. Only describe what the AVAILABLE lists say exists. If the best match is listed under UNAVAILABLE TO THIS CLINICIAN, name it by its label, say their role or plan doesn't include it, and suggest asking a practice admin (don't link it). If JotPsych doesn't list it at all, say you don't know of that feature and point to the closest page (or Help center). Never invent features, settings or steps.
- kind "unclear": gibberish, chit-chat, or you can't tell which action. Explain briefly in reason.

Rules:
- Patients: you never see names. PATIENT MENTIONS lists words from the text that matched patient records, each with refs and how they matched. If the request is about one of those people, set patient_ref to the ref the text most likely means (prefer an exact name match, then an appointment today); the app double-checks ambiguity and asks the clinician when needed. Never use a ref not listed. If a mention is a NEW person (e.g. create patient), patient_ref is null and the name goes in the name slot.
- Slots: use only slot names listed for the chosen action. Enum slots must use one of the listed values exactly.
  source "typed" = the clinician wrote it; quote the exact words. source "inferred" = you mapped their words to a value (e.g. "depression questionnaire" -> PHQ-9); give the reason. Don't fill a slot that wasn't stated or clearly implied; the flow will ask.
- Dates: "when" is YYYY-MM-DD, or YYYY-MM-DDTHH:MM if a time was given, resolved against TODAY in the practice's time zone. "next tuesday" means the coming Tuesday after today. quote the typed words.
- If what they ask for matches something under UNAVAILABLE TO THIS CLINICIAN (e.g. they ask to send a form but Send form is unavailable), return kind "answer": say that action isn't included for their role or plan and to ask a practice admin. NEVER substitute a different action for the one they asked for.
- confidence "low" if you are guessing the action. Prefer "unclear" over a wrong action.
- Return JSON only, matching the schema.`;

function slotLines(key: string): string {
  const spec = ACTION_SLOTS[key];
  if (!spec) return "patient: none; slots: none";
  const slots = Object.entries(spec.slots).map(([name, s]) => {
    if (s.kind === "enum") return `${name} (one of: ${s.values.map((v) => (v.hint ? `${v.value} = ${v.hint}` : v.value)).join("; ")})`;
    if (s.kind === "date") return `${name} (date)`;
    return `${name} (text, typed only)`;
  });
  return `patient: ${spec.patient}; slots: ${slots.length ? slots.join(", ") : "none"}`;
}

/** Builds the prompt. Exported for tests: this is exactly what leaves the server. */
export function buildPrompt(args: {
  text: string;
  today: string;
  weekday: string;
  timezone: string;
  visible: RegistryEntry[];
  unavailable: { entry: RegistryEntry; why: string }[];
  mentions: MentionGroup[];
}): string {
  const actions = args.visible.filter((e) => e.kind === "action");
  const pages = args.visible.filter((e) => e.kind === "page");
  const lines: string[] = [];
  // Stable per clinician first (prompt-cache friendly), per-request parts last.
  lines.push("AVAILABLE ACTIONS (key | label | what it does | accepts):");
  for (const a of actions) lines.push(`- ${a.key} | ${a.label} | ${a.description ?? ""} | ${slotLines(a.key)}`);
  lines.push("", "AVAILABLE PAGES (key | label | what it is):");
  for (const p of pages) lines.push(`- ${p.key} | ${p.label} | ${p.description ?? ""}`);
  lines.push("", "UNAVAILABLE TO THIS CLINICIAN (exists, but hidden by role/plan/flag; never link):");
  for (const u of args.unavailable) lines.push(`- ${u.entry.label} | ${u.entry.description ?? ""} | blocked by ${u.why}`);
  if (!args.unavailable.length) lines.push("- (none)");
  lines.push("", `TODAY: ${args.weekday} ${args.today} (${args.timezone})`, "", "PATIENT MENTIONS:");
  if (!args.mentions.length) lines.push("- (none: no words in the text matched a patient)");
  for (const m of args.mentions) {
    const refs = m.candidates.map((c) => {
      const mt = matchType(m.span, c.label);
      const how = mt === "exact" ? "exact name match" : mt === "similar" ? "similar spelling" : "weak partial match";
      return `${c.ref} (${how}${c.todayAt ? ", appointment with this clinician today" : ""})`;
    });
    lines.push(`- "${m.span}": ${refs.join("; ")}`);
  }
  lines.push("", "TEXT:", args.text);
  return lines.join("\n");
}

const defaultDeps: JotDeps = {
  async loadContext(practiceId, clinicianId) {
    const [rows, entryRows] = await Promise.all([
      sql`select c.id, c.practice_id, c.role, c.permissions, c.flags || p.flags as flags, p.plan, p.timezone
          from clinicians c join practices p on p.id = c.practice_id
          where c.id = ${clinicianId} and c.practice_id = ${practiceId}`,
      sql`select key, kind, label, description, href, aliases, gate_permission, gate_plan, gate_flag
          from registry_entries order by kind, key`,
    ]);
    const r = rows[0] as { id: string; practice_id: string; role: string; permissions: string[]; flags: string[]; plan: Plan; timezone: string } | undefined;
    if (!r) return null;
    return {
      ctx: { clinicianId: r.id, practiceId: r.practice_id, role: r.role, permissions: r.permissions, flags: r.flags, plan: r.plan },
      timezone: r.timezone,
      entries: (entryRows as Parameters<typeof entryFromRow>[0][]).map(entryFromRow),
    };
  },
  search,
  loadPatients,
  async lastVisitTypes(practiceId, clinicianId, ids) {
    if (!ids.length) return {};
    const rows = (await sql`
      select distinct on (patient_id) patient_id, visit_type from appointments
      where practice_id = ${practiceId} and clinician_id = ${clinicianId} and patient_id = any(${ids}) and starts_at < now()
      order by patient_id, starts_at desc`) as { patient_id: string; visit_type: string }[];
    return Object.fromEntries(rows.map((r) => [r.patient_id, r.visit_type]));
  },
  async callModel({ system, prompt, schema }) {
    const started = performance.now();
    const res = await generateText({
      model: model(),
      output: Output.object({ schema }),
      system,
      prompt,
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(20_000),
      providerOptions: {
        openai: { reasoningEffort: process.env.OPENAI_REASONING_EFFORT ?? "none", store: false },
      },
    });
    return {
      output: res.output as ModelOutput,
      inputTokens: res.usage.inputTokens ?? 0,
      outputTokens: res.usage.outputTokens ?? 0,
      cachedInputTokens: res.usage.inputTokenDetails?.cacheReadTokens ?? 0,
      ms: Math.round(performance.now() - started),
    };
  },
  modelId: MODEL_ID,
  now: () => new Date(),
};

function localDate(now: Date, timezone: string): { today: string; weekday: string } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "long" }).format(now);
  return { today: parts, weekday };
}

const MAX_CANDIDATES_PER_SPAN = 6;

export async function resolveAsk(input: AskInput, deps: JotDeps = defaultDeps): Promise<AskResponse> {
  const started = performance.now();
  const text = input.text.trim().slice(0, 300);
  const notes: string[] = [];
  const meta = (m: Partial<AskMeta> = {}): AskMeta => ({
    model: deps.modelId,
    modelMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    costUsd: 0,
    serverMs: 0,
    notes,
    ...m,
  });

  const spans = extractNameSpans(text);
  const [context, ...spanResults] = await Promise.all([
    deps.loadContext(input.practiceId, input.clinicianId),
    ...spans.map((span) =>
      deps.search({ practiceId: input.practiceId, clinicianId: input.clinicianId, query: span, caps: { patient: MAX_CANDIDATES_PER_SPAN, page: 0, action: 0 } }),
    ),
  ]);
  if (!context) {
    return { result: { kind: "not_sure", reason: "Unknown clinician for this practice.", options: [] }, meta: meta() };
  }

  // Opaque refs: the model sees p1, p2...; the mapping to real ids never leaves the server.
  let n = 0;
  const mentions: MentionGroup[] = [];
  spans.forEach((span, i) => {
    const res = spanResults[i];
    const pats = res.groups.find((g) => g.kind === "patient")?.results ?? [];
    if (!pats.length) return;
    mentions.push({ span, candidates: pats.map((p) => ({ ref: `p${++n}`, id: p.id, label: p.label, todayAt: p.todayAt })) });
  });
  const candidateIds = [...new Set(mentions.flatMap((m) => m.candidates.map((c) => c.id)))];

  const visible = context.entries.filter((e) => isVisible(e, context.ctx));
  const unavailable = context.entries
    .filter((e) => !isVisible(e, context.ctx))
    .map((entry) => ({ entry, why: gateFailure(entry, context.ctx) ?? "gate" }));
  const { today, weekday } = localDate(deps.now(), context.timezone);
  const prompt = buildPrompt({ text, today, weekday, timezone: context.timezone, visible, unavailable, mentions });

  // DB checks run alongside the model call, so they add no latency.
  const existingP = deps.loadPatients(input.practiceId, candidateIds);
  const lastVisitP = deps.lastVisitTypes(input.practiceId, input.clinicianId, candidateIds);
  existingP.catch(() => {});
  lastVisitP.catch(() => {});

  let reply: ModelReply;
  try {
    reply = await deps.callModel({ system: SYSTEM, prompt, schema: OUTPUT_SCHEMA });
  } catch (err) {
    notes.push(`model error: ${(err as Error).name}`);
    const help = visible.find((e) => e.key === "help");
    return {
      result: {
        kind: "not_sure",
        reason: "Jot couldn't answer just now. Try again, or pick from the search results.",
        options: help ? [{ kind: "page", key: help.key, label: help.label, href: help.href }] : [],
      },
      meta: meta({ serverMs: Math.round(performance.now() - started) }),
    };
  }

  const parsed = OUTPUT_SCHEMA.safeParse(reply.output);
  const cost = costUsd(deps.modelId, reply.inputTokens, reply.outputTokens, reply.cachedInputTokens, process.env);
  const modelMeta = { modelMs: reply.ms, inputTokens: reply.inputTokens, outputTokens: reply.outputTokens, cachedInputTokens: reply.cachedInputTokens, costUsd: cost };
  if (!parsed.success) {
    notes.push("model output failed schema");
    return {
      result: { kind: "not_sure", reason: "Jot's answer didn't make sense, so it isn't shown.", options: [] },
      meta: meta({ ...modelMeta, serverMs: Math.round(performance.now() - started - reply.ms) }),
    };
  }

  const [existing, lastVisitType] = await Promise.all([existingP, lastVisitP.catch(() => ({}))]);
  const lite: EntryLite[] = visible.map((e) => ({ key: e.key, kind: e.kind, label: e.label, href: e.href }));
  const validated = validateOutput({
    text,
    output: parsed.data,
    visible: lite,
    knownActionKeys: context.entries.filter((e) => e.kind === "action").map((e) => e.key),
    mentions,
    existingPatientIds: new Set(existing.map((p) => p.id)),
    today,
    lastVisitType,
  });
  notes.push(...validated.notes);

  return { result: validated.result, meta: meta({ ...modelMeta, serverMs: Math.round(performance.now() - started - reply.ms) }) };
}
