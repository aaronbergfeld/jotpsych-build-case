import { describe, expect, it } from "vitest";
import {
  cardHref,
  costUsd,
  decideEnter,
  extractNameSpans,
  looksLikeRequestOrQuestion,
  matchType,
  resolveSpan,
  serverShouldSkipModel,
  validateOutput,
  type EntryLite,
  type MentionGroup,
  type ModelOutput,
  type ValidateInput,
} from "@/lib/ask-rules";
import { buildPrompt, resolveAsk, type JotDeps } from "@/lib/jot";
import type { RegistryEntry } from "@/lib/registry";
import type { SearchResponse } from "@/lib/search";

const TODAY_ISO = "2026-12-29T14:00:00Z";
const MAYA = { id: "pt_001", label: "Maya Thompson", todayAt: TODAY_ISO };
const MAIA = { id: "pt_002", label: "Maia Patel", todayAt: null };
const MARCOS = { id: "pt_020", label: "Marcos Williamson", todayAt: null };
const SAM1 = { id: "pt_031", label: "Samuel (Sam) Ortiz", todayAt: TODAY_ISO };
const SAM2 = { id: "pt_032", label: "Samantha (Sam) Ortega", todayAt: null };

describe("looksLikeRequestOrQuestion", () => {
  it.each([
    "send maya a depression questionnaire",
    "schedule liz for next tuesday",
    "how do I add a co-signer",
    "where do I change insurance",
    "record session with bobby",
    "billing?",
    "i need to bill a visit",
    "send form",
  ])("request/question: %s", (t) => expect(looksLikeRequestOrQuestion(t)).toBe(true));

  it.each(["maya thompson", "billing", "schedule", "liz", "payer settings", "4821137", ""])("lookup: %s", (t) =>
    expect(looksLikeRequestOrQuestion(t)).toBe(false),
  );
});

describe("decideEnter (strong-match bypass)", () => {
  const top = { kind: "patient", id: "pt_001" };
  const resp = (query: string, strength: "strong" | "weak", n = 1) => ({
    query,
    strength,
    top: n ? top : null,
    groups: n ? [{ results: Array(n).fill({}) }] : [],
  });

  it("strong match opens, never asks, even if it reads as a request", () => {
    expect(decideEnter({ query: "maya", response: resp("maya", "strong"), selected: top })).toEqual({ do: "open" });
    expect(decideEnter({ query: "schedule appointment", response: resp("schedule appointment", "strong"), selected: top })).toEqual({ do: "open" });
  });
  it("a row the clinician moved to opens", () => {
    expect(decideEnter({ query: "sam", response: resp("sam", "weak", 2), selected: { kind: "patient", id: "pt_032" } })).toEqual({ do: "open" });
  });
  it("weak match asks", () => {
    expect(decideEnter({ query: "sam", response: resp("sam", "weak", 2), selected: top })).toEqual({ do: "ask", via: "weak_match" });
  });
  it("zero results ask", () => {
    expect(decideEnter({ query: "asdkj", response: resp("asdkj", "weak", 0), selected: null })).toEqual({ do: "ask", via: "zero_results" });
  });
  it("requests ask with via=question", () => {
    expect(decideEnter({ query: "send maya a phq9", response: resp("send maya a phq9", "weak", 0), selected: null })).toEqual({ do: "ask", via: "question" });
  });
  it("a stale response (search in flight) is not trusted as strong", () => {
    expect(decideEnter({ query: "maya t", response: resp("maya", "strong"), selected: top }).do).toBe("ask");
  });
  it("empty bar keeps the default", () => {
    expect(decideEnter({ query: "  ", response: null, selected: null })).toEqual({ do: "default" });
  });
  it("server cheap skip only for strong non-requests", () => {
    expect(serverShouldSkipModel("strong", "maya thompson")).toBe(true);
    expect(serverShouldSkipModel("strong", "send maya a phq9")).toBe(false);
    expect(serverShouldSkipModel("weak", "maya")).toBe(false);
  });
});

describe("extractNameSpans", () => {
  it.each([
    ["send maya a depression questionnaire", ["maya"]],
    ["schedule liz for next tuesday at 3pm", ["liz"]],
    ["record session with bobby", ["bobby"]],
    ["send maya thompson the gad7", ["maya thompson"]],
    // Found by the Ask eval: a possessive became "priyas", one edit from "priya", so "not sure".
    ["start recording priya's session", ["priya"]],
    ["open liz’s chart", ["liz"]],
    ["how do I change insurance settings", ["change"].filter(() => false)],
  ])("%s", (t, want) => expect(extractNameSpans(t)).toEqual(want));
});

describe("patient disambiguation", () => {
  it("match types", () => {
    expect(matchType("maya", MAYA.label)).toBe("exact");
    expect(matchType("maya", MAIA.label)).toBe("similar");
    expect(matchType("maya", MARCOS.label)).toBe("partial");
    expect(matchType("sam", SAM1.label)).toBe("exact");
  });
  it("maya with an appointment today resolves to Maya Thompson", () => {
    const r = resolveSpan("maya", [MAYA, MAIA, MARCOS]);
    expect(r.status).toBe("resolved");
    if (r.status === "resolved") expect(r.patient.id).toBe("pt_001");
  });
  it("maya without an appointment today is ambiguous with Maia (partials don't count)", () => {
    const r = resolveSpan("maya", [{ ...MAYA, todayAt: null }, MAIA, MARCOS]);
    expect(r.status).toBe("ambiguous");
    if (r.status === "ambiguous") expect(r.options.map((o) => o.id)).toEqual(["pt_001", "pt_002"]);
  });
  it("two exact matches stay ambiguous even if one is today", () => {
    expect(resolveSpan("sam", [SAM1, SAM2]).status).toBe("ambiguous");
  });
  it("unique exact name resolves", () => {
    expect(resolveSpan("bobby", [{ id: "pt_012", label: "Robert (Bobby) Johnson", todayAt: null }]).status).toBe("resolved");
  });
  it("only a typo-level match asks 'did you mean'", () => {
    expect(resolveSpan("mayah", [{ ...MAYA, todayAt: null }]).status).toBe("ambiguous");
  });
});

// ---------------------------------------------------------------------------------------------
// Post-validation
// ---------------------------------------------------------------------------------------------

const VISIBLE: EntryLite[] = [
  { key: "send_form", kind: "action", label: "Send form", href: "/p/send_form" },
  { key: "schedule_appointment", kind: "action", label: "Schedule appointment", href: "/p/schedule_appointment" },
  { key: "create_patient", kind: "action", label: "Create patient", href: "/p/create_patient" },
  { key: "billing", kind: "page", label: "Billing", href: "/p/billing" },
  { key: "help", kind: "page", label: "Help center", href: "/p/help" },
];
const MENTIONS: MentionGroup[] = [{ span: "maya", candidates: [{ ...MAYA, ref: "p1" }, { ...MAIA, ref: "p2" }] }];
const OUT: ModelOutput = {
  kind: "action",
  confidence: "high",
  action_key: "send_form",
  patient_ref: "p1",
  slots: [{ name: "form", value: "PHQ-9", source: "inferred", quote: null, reason: "depression questionnaire = PHQ-9" }],
  answer: null,
  page_keys: [],
  reason: "send a form",
};
const base = (over: Partial<ValidateInput> = {}, out: Partial<ModelOutput> = {}): ValidateInput => ({
  text: "send maya a depression questionnaire",
  output: { ...OUT, ...out },
  visible: VISIBLE,
  knownActionKeys: ["send_form", "schedule_appointment", "create_patient", "write_prescription"],
  mentions: MENTIONS,
  existingPatientIds: new Set(["pt_001", "pt_002"]),
  today: "2026-12-29",
  ...over,
});

describe("validateOutput", () => {
  it("valid output becomes a card with sources, defaults filled", () => {
    const { result } = validateOutput(base());
    expect(result.kind).toBe("card");
    if (result.kind !== "card") return;
    expect(result.card.patient).toMatchObject({ id: "pt_001", source: "typed", quote: "maya" });
    expect(result.card.values.find((v) => v.slot === "form")).toMatchObject({ value: "PHQ-9", source: "inferred" });
    expect(result.card.values.find((v) => v.slot === "delivery")).toMatchObject({ value: "Patient portal", source: "default" });
  });
  it("a hallucinated patient ref becomes not_sure", () => {
    expect(validateOutput(base({}, { patient_ref: "p9" })).result.kind).toBe("not_sure");
  });
  it("a patient that isn't in the practice becomes not_sure", () => {
    expect(validateOutput(base({ existingPatientIds: new Set(["pt_002"]) })).result.kind).toBe("not_sure");
  });
  it("model picking the similar name over the rule's choice becomes not_sure with a pending card", () => {
    const { result } = validateOutput(base({}, { patient_ref: "p2" }));
    expect(result.kind).toBe("not_sure");
    if (result.kind === "not_sure") {
      expect(result.pendingCard?.actionKey).toBe("send_form");
      expect(result.options.some((o) => o.kind === "patient")).toBe(true);
    }
  });
  it("ambiguous patient (no appointment today) becomes not_sure with both options", () => {
    const mentions = [{ span: "maya", candidates: [{ ...MAYA, todayAt: null, ref: "p1" }, { ...MAIA, ref: "p2" }] }];
    const { result } = validateOutput(base({ mentions }));
    expect(result.kind).toBe("not_sure");
    if (result.kind === "not_sure") expect(result.options.map((o) => (o.kind === "patient" ? o.id : ""))).toEqual(["pt_001", "pt_002"]);
  });
  it("a gated action becomes not_sure", () => {
    const { result, notes } = validateOutput(base({}, { action_key: "write_prescription", slots: [] }));
    expect(result.kind).toBe("not_sure");
    expect(notes).toContain("gated action: write_prescription");
  });
  it("an invented action becomes not_sure", () => {
    expect(validateOutput(base({}, { action_key: "launch_rocket" })).result.kind).toBe("not_sure");
  });
  it("an enum violation is rejected", () => {
    const out = { slots: [{ name: "form", value: "BDI-II", source: "inferred" as const, quote: null, reason: "depression" }] };
    expect(validateOutput(base({}, out)).result.kind).toBe("not_sure");
  });
  it("enum values tolerate spelling (phq9 -> PHQ-9)", () => {
    const out = { slots: [{ name: "form", value: "phq9", source: "typed" as const, quote: "phq9", reason: null }] };
    const { result } = validateOutput(base({ text: "send maya a phq9" }, out));
    expect(result.kind === "card" && result.card.values[0].value).toBe("PHQ-9");
  });
  it("a typed value whose quote isn't in the text is rejected", () => {
    const out = { slots: [{ name: "form", value: "GAD-7", source: "typed" as const, quote: "gad7", reason: null }] };
    expect(validateOutput(base({}, out)).result.kind).toBe("not_sure");
  });
  it("an inferred value without a reason is rejected", () => {
    const out = { slots: [{ name: "form", value: "PHQ-9", source: "inferred" as const, quote: null, reason: null }] };
    expect(validateOutput(base({}, out)).result.kind).toBe("not_sure");
  });
  it("dates must be valid and within the next year", () => {
    const mk = (value: string) => ({
      action_key: "schedule_appointment",
      slots: [{ name: "when", value, source: "typed" as const, quote: "next tuesday", reason: null }],
    });
    const text = "schedule maya for next tuesday";
    expect(validateOutput(base({ text }, mk("2027-01-05"))).result.kind).toBe("card");
    expect(validateOutput(base({ text }, mk("2025-01-05"))).result.kind).toBe("not_sure");
    expect(validateOutput(base({ text }, mk("2027-02-30"))).result.kind).toBe("not_sure");
    expect(validateOutput(base({ text }, mk("next tuesday"))).result.kind).toBe("not_sure");
  });
  it("visit type comes from the patient's record when not typed", () => {
    const { result } = validateOutput(base({ lastVisitType: { pt_001: "Med management" } }, { action_key: "schedule_appointment", slots: [] }));
    expect(result.kind === "card" && result.card.values.find((v) => v.slot === "visit_type")).toMatchObject({ value: "Med management", source: "patient_record" });
  });
  it("low confidence never becomes a card", () => {
    expect(validateOutput(base({}, { confidence: "low" })).result.kind).toBe("not_sure");
  });
  it("unknown slots are dropped, not shown", () => {
    const out = { slots: [...OUT.slots, { name: "urgency", value: "high", source: "inferred" as const, quote: null, reason: "x" }] };
    const v = validateOutput(base({}, out));
    expect(v.result.kind).toBe("card");
    expect(v.notes.some((n) => n.includes("urgency"))).toBe(true);
  });
  it("free-text slots must be typed, never invented", () => {
    const out = {
      action_key: "create_patient",
      patient_ref: null,
      slots: [{ name: "name", value: "Jane Doe", source: "inferred" as const, quote: null, reason: "guess" }],
    };
    const { result } = validateOutput(base({ text: "create a new patient" }, out));
    expect(result.kind === "card" && result.card.values[0].value).toBe(null);
  });
  it("a request naming a found patient but with no patient linked asks which patient", () => {
    expect(validateOutput(base({}, { patient_ref: null })).result.kind).toBe("not_sure");
  });
  it("a request with no patient named returns a card with the patient left to the flow", () => {
    const { result } = validateOutput(base({ text: "send a questionnaire", mentions: [] }, { patient_ref: null, slots: [] }));
    expect(result.kind === "card" && result.card.patient).toBe(null);
  });
  it("answers keep only visible links; fall back to Help", () => {
    const { result } = validateOutput(
      base({}, { kind: "answer", action_key: null, patient_ref: null, answer: "Insurance lives in Payer settings.", page_keys: ["payer_settings"] }),
    );
    expect(result).toEqual({ kind: "answer", text: "Insurance lives in Payer settings.", sources: [{ key: "help", label: "Help center", href: "/p/help" }] });
  });
});

describe("card href and cost", () => {
  it("prefill carries values and sources", () => {
    const { result } = validateOutput(base());
    if (result.kind !== "card") throw new Error("expected card");
    const url = new URL(cardHref(result.card, "pr_lakeside", "cl_rivera"), "http://x");
    expect(url.pathname).toBe("/p/send_form");
    expect(url.searchParams.get("patient")).toBe("pt_001");
    expect(JSON.parse(url.searchParams.get("prefill")!).form).toEqual({ v: "PHQ-9", s: "inferred" });
  });
  it("cost math", () => {
    expect(costUsd("gpt-5.4-mini", 1_000_000, 0)).toBeCloseTo(0.75);
    expect(costUsd("gpt-5.4-mini", 1000, 100, 1000)).toBeCloseTo((1000 * 0.075 + 100 * 4.5) / 1e6);
  });
});

// ---------------------------------------------------------------------------------------------
// resolveAsk with the model and DB mocked: what goes to the model, and end-to-end routing
// ---------------------------------------------------------------------------------------------

function entry(key: string, kind: "page" | "action", label: string, gate: RegistryEntry["gate"] = {}): RegistryEntry {
  return { key, kind, label, description: `${label} description`, href: `/p/${key}`, aliases: [], gate };
}

function searchResponse(results: { id: string; label: string; todayAt: string | null }[]): SearchResponse {
  return {
    query: "",
    groups: results.length
      ? [{ kind: "patient", results: results.map((r) => ({ kind: "patient" as const, ...r, score: 1, coverage: 1, exact: false, matchedField: "name", reasons: [], detail: "MRN 4821137 · DOB 1991-04-12", data: { mrn: "4821137", dob: "1991-04-12" } })) }]
      : [],
    top: null,
    strength: "weak",
    hiddenByGates: 0,
    serverMs: 1,
    dbMs: 1,
  };
}

function deps(output: ModelOutput, seen: { prompt?: string; system?: string } = {}): JotDeps {
  return {
    loadContext: async () => ({
      ctx: { clinicianId: "cl_rivera", practiceId: "pr_lakeside", role: "psychiatrist", permissions: ["send_forms"], flags: [], plan: "pro" },
      timezone: "America/New_York",
      entries: [
        entry("send_form", "action", "Send form", { permission: "send_forms" }),
        entry("payer_settings", "page", "Payer settings", { permission: "billing_edit" }),
        entry("help", "page", "Help center"),
      ],
    }),
    search: async ({ query }) => searchResponse(query === "maya" ? [MAYA, MAIA] : []),
    loadPatients: async (_p, ids) => ids.map((id) => ({ id })),
    lastVisitTypes: async () => ({}),
    callModel: async ({ prompt, system }) => {
      seen.prompt = prompt;
      seen.system = system;
      return { output, inputTokens: 1500, outputTokens: 120, cachedInputTokens: 0, ms: 42 };
    },
    modelId: "gpt-5.4-mini",
    now: () => new Date(TODAY_ISO),
  };
}

describe("resolveAsk (mocked model)", () => {
  it("sends only the text, opaque refs and the registry: no names, MRN or DOB", async () => {
    const seen: { prompt?: string } = {};
    const res = await resolveAsk({ text: "send maya a depression questionnaire", practiceId: "pr_lakeside", clinicianId: "cl_rivera" }, deps(OUT, seen));
    expect(res.result.kind).toBe("card");
    const p = seen.prompt!;
    expect(p).toContain('"maya": p1 (exact name match, appointment with this clinician today); p2 (similar spelling)');
    for (const leak of ["Thompson", "Patel", "Maia", "pt_001", "pt_002", "4821137", "1991-04-12"]) expect(p).not.toContain(leak);
    expect(p).toContain("send_form | Send form");
    expect(p).toContain("Payer settings | Payer settings description | blocked by permission");
    expect(p).toContain("TODAY: Tuesday 2026-12-29");
    expect(res.meta).toMatchObject({ modelMs: 42, inputTokens: 1500, outputTokens: 120 });
    expect(res.meta.costUsd).toBeGreaterThan(0);
  });
  it("a model failure becomes not_sure, not an error", async () => {
    const d = deps(OUT);
    d.callModel = async () => {
      throw new Error("timeout");
    };
    const res = await resolveAsk({ text: "send maya a phq9", practiceId: "pr_lakeside", clinicianId: "cl_rivera" }, d);
    expect(res.result.kind).toBe("not_sure");
  });
  it("malformed model output becomes not_sure", async () => {
    const res = await resolveAsk(
      { text: "send maya a phq9", practiceId: "pr_lakeside", clinicianId: "cl_rivera" },
      deps({ kind: "action" } as unknown as ModelOutput),
    );
    expect(res.result.kind).toBe("not_sure");
  });
  it("buildPrompt lists no mentions when none matched", () => {
    const p = buildPrompt({ text: "how do I change insurance", today: "2026-12-29", weekday: "Tuesday", timezone: "America/New_York", visible: [], unavailable: [], mentions: [] });
    expect(p).toContain("(none: no words in the text matched a patient)");
  });
});

describe("local normalize mirrors blind-index", () => {
  it("matches", async () => {
    const bi = await import("@/lib/blind-index");
    const { normalize } = await import("@/lib/ask-rules");
    for (const t of ["Zoë Martínez", "O'Brien’s", "PHQ-9?", "  Gutiérrez-Ruiz  "]) expect(normalize(t)).toBe(bi.normalize(t));
  });
});

describe("not-sure options", () => {
  it("never offer shared-letters noise as a patient option", () => {
    const mentions = [{ span: "maya", candidates: [{ ...MAYA, ref: "p1" }, { ...MAIA, ref: "p2" }, { ...MARCOS, ref: "p3" }] }];
    const { result } = validateOutput(base({ mentions }, { kind: "unclear", action_key: null }));
    expect(result.kind === "not_sure" && result.options.map((o) => (o.kind === "patient" ? o.id : o.key))).toEqual(["pt_001", "pt_002"]);
  });
});
