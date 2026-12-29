import { REGISTRY_SEED } from "@/lib/registry-data";

/**
 * Pure rules for Ask (Slice 5). No I/O here, so every rule is unit-tested:
 *  - when Enter asks Jot at all (strong-match bypass, request/question heuristic),
 *  - which typed spans might name a patient (searched server-side, never sent as names),
 *  - patient disambiguation (deterministic; the model must agree with it),
 *  - per-action slots and post-validation of the model's output into a card / answer / not sure.
 */

/** Same normalizer as blind-index.ts, kept local so this module stays client-safe (no node:crypto). */
export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['\u2019`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokens(normalized: string): string[] {
  return normalized ? normalized.split(" ") : [];
}

// ---------------------------------------------------------------------------------------------
// Types shared by the resolver, the route and the UI
// ---------------------------------------------------------------------------------------------

export type ValueSource = "typed" | "patient_record" | "default" | "inferred";

export interface CardValue {
  slot: string;
  label: string;
  /** Canonical value (enum member, ISO date, text). null = not filled; chosen in the flow. */
  value: string | null;
  /** Human-readable value. */
  display: string;
  source: ValueSource | null;
  /** The span of the typed text it came from (source typed). */
  quote?: string;
  /** Why (source inferred / patient_record / default). */
  reason?: string;
}

export interface CardPatient {
  id: string;
  label: string;
  source: ValueSource;
  quote?: string;
  reason: string;
}

export interface ActionCard {
  actionKey: string;
  actionLabel: string;
  href: string;
  /** null = no patient named; the flow asks for one. */
  patient: CardPatient | null;
  patientRule: PatientRule;
  values: CardValue[];
}

export type AskOption =
  | { kind: "patient"; id: string; label: string; detail?: string }
  | { kind: "action" | "page"; key: string; label: string; href: string };

export interface AnswerSource {
  key: string;
  label: string;
  href: string;
}

export type AskResult =
  | { kind: "answer"; text: string; sources: AnswerSource[] }
  | { kind: "card"; card: ActionCard }
  | {
      kind: "not_sure";
      reason: string;
      options: AskOption[];
      /** When only the patient was ambiguous: the validated card minus its patient. Picking a
       * patient option completes it client-side, with no second model call. */
      pendingCard?: ActionCard;
    };

export interface AskMeta {
  model: string;
  modelMs: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  costUsd: number;
  /** Server time outside the model call (search, DB, validation). */
  serverMs: number;
  /** Validation notes (dropped slots, rule disagreements). Never contains PHI. */
  notes: string[];
}

// ---------------------------------------------------------------------------------------------
// Enter routing
// ---------------------------------------------------------------------------------------------

const REQUEST_VERBS = new Set([
  "send", "schedule", "book", "reschedule", "cancel", "create", "add", "record", "start", "invite", "order",
  "write", "prescribe", "refill", "upload", "import", "bill", "connect", "make", "set", "change", "update",
  "give", "assign", "email", "text", "remind", "move", "delete", "remove", "share", "draft", "fill", "open",
]);
const QUESTION_WORDS = new Set(["how", "where", "what", "why", "when", "which", "who", "can", "could", "is", "does", "do", "should", "help"]);

/**
 * Does the text read as a request ("send maya a phq9") or a question ("how do I add a co-signer")
 * rather than a lookup ("maya thompson", "billing")? Cheap heuristic; the router only uses it to
 * decide whether a strong Search match may skip the model.
 */
export function looksLikeRequestOrQuestion(text: string): boolean {
  if (text.trim().endsWith("?")) return true;
  const toks = tokens(normalize(text));
  if (toks.length < 2) return false;
  if (QUESTION_WORDS.has(toks[0])) return true;
  if (toks[0] === "i" && ["want", "need", "would", "have"].includes(toks[1])) return true;
  // A verb plus something to act on. "send form" counts; a lone "schedule" doesn't.
  return toks.some((t) => REQUEST_VERBS.has(t));
}

export interface EnterInput {
  query: string;
  /** Search's latest response, possibly for an older query. */
  response: { query: string; strength: "strong" | "weak"; top: { kind: string; id: string } | null; groups: { results: unknown[] }[] } | null;
  selected: { kind: string; id: string } | null;
}

export type EnterDecision =
  | { do: "default" }
  | { do: "open" }
  | { do: "ask"; via: "weak_match" | "zero_results" | "question" };

/**
 * The strong-match bypass, enforced client-side: Enter on a strong match (or on a row the
 * clinician moved to) opens it and never calls the model. Everything else asks Jot. A stale
 * response (search still in flight) asks too; the server re-checks strength and can answer
 * "use_search" without a model call.
 */
export function decideEnter({ query, response, selected }: EnterInput): EnterDecision {
  if (!query.trim()) return { do: "default" };
  const fresh = response && response.query === query ? response : null;
  if (fresh?.top && fresh.strength === "strong") return { do: "open" };
  if (fresh?.top && selected && (selected.id !== fresh.top.id || selected.kind !== fresh.top.kind)) return { do: "open" };
  const total = fresh ? fresh.groups.reduce((n, g) => n + g.results.length, 0) : -1;
  if (looksLikeRequestOrQuestion(query)) return { do: "ask", via: "question" };
  return { do: "ask", via: total === 0 ? "zero_results" : "weak_match" };
}

/** Server-side cheap skip: a strong match that doesn't read as a request needs no model. */
export function serverShouldSkipModel(strength: "strong" | "weak", text: string): boolean {
  return strength === "strong" && !looksLikeRequestOrQuestion(text);
}

// ---------------------------------------------------------------------------------------------
// Patient mentions: which spans of the text might be a patient's name
// ---------------------------------------------------------------------------------------------

const STOP = new Set([
  "a", "an", "the", "to", "for", "with", "and", "or", "of", "on", "at", "in", "into", "by", "my", "me", "i", "im",
  "please", "pls", "you", "your", "new", "next", "this", "that", "these", "those", "about", "from", "up", "out", "it",
  "is", "are", "be", "was", "get", "go", "show", "find", "need", "want", "would", "like", "her", "his", "him", "she",
  "he", "them", "their", "they", "we", "our", "us", "some", "any", "all", "one", "again", "now", "asap", "quick",
  "today", "tomorrow", "tonight", "morning", "afternoon", "evening", "week", "weeks", "month", "months", "day", "days",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "mon", "tue", "tues", "wed", "thu",
  "thur", "thurs", "fri", "sat", "sun", "am", "pm", "noon", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep",
  "sept", "oct", "nov", "dec", "minute", "minutes", "min", "hour", "hours", "hr", "visit", "session", "appointment",
  "appt", "form", "forms", "questionnaire", "questionnaires", "survey", "screener", "screening", "assessment",
  "depression", "anxiety", "ptsd", "trauma", "alcohol", "intake", "packet", "phq", "phq9", "gad", "gad7", "pcl",
  "pcl5", "audit", "auditc", "followup", "follow", "med", "meds", "medication", "management", "therapy", "patient",
  "client", "chart", "note", "notes", "prescription", "rx", "lab", "labs", "claim", "template", "team", "member",
  "ehr", "insurance", "settings", "portal", "how", "where", "what", "why", "when", "which", "who", "can", "could",
  "does", "do", "should", "help", "there", "here", "via", "per", "as", "so", "if", "not", "no", "yes", "first",
  "last", "booked", "booking", "sent", "sending", "recording", "scheduling", "called", "named",
]);
for (const v of REQUEST_VERBS) STOP.add(v);
// Words of every page and action label, alias and description ("audio", "billing", ...).
for (const e of REGISTRY_SEED) {
  for (const text of [e.label, e.description ?? "", ...e.aliases]) for (const t of tokens(normalize(text))) STOP.add(t);
}

/**
 * Runs of words that might name a patient: what's left after removing request words, product
 * vocabulary, dates and numbers. "send maya a depression questionnaire" -> ["maya"].
 * Each span is searched through the blind index server-side. Names are never sent to the model.
 * Known limit: a patient whose name is also product vocabulary ("Grace" is fine, "Notes" isn't)
 * is only found when typed with a surname.
 */
export function extractNameSpans(text: string, maxSpans = 3, maxTokens = 3): string[] {
  const spans: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) spans.push(run.slice(0, maxTokens).join(" "));
    run = [];
  };
  // Possessives: "priya's session" -> "priya" (normalize would make it "priyas", a near-miss).
  const unpossessed = text.replace(/([a-z])['\u2019]s\b/gi, "$1");
  for (const t of tokens(normalize(unpossessed))) {
    const isName = t.length >= 2 && !STOP.has(t) && !/\d/.test(t);
    if (isName) run.push(t);
    else flush();
  }
  flush();
  return [...new Set(spans)].slice(0, maxSpans);
}

// ---------------------------------------------------------------------------------------------
// Patient disambiguation
// ---------------------------------------------------------------------------------------------

export interface PatientCandidate {
  id: string;
  /** Display label, server-side only ("Elizabeth (Liz) Chen"). */
  label: string;
  /** ISO time of today's appointment with this clinician. */
  todayAt: string | null;
}

export type MatchType = "exact" | "similar" | "partial";

/** Damerau-Levenshtein distance, capped (we only care about 0, 1, more). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 1) return 2;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/**
 * How a candidate relates to a typed span, judged on whole name words (first, preferred, last):
 *  exact   every typed word is one of the patient's name words ("liz" -> Elizabeth (Liz) Chen)
 *  similar every typed word is one edit from a name word ("maya" -> Maia Patel, "jon" -> John)
 *  partial anything else Search let through (shared letters: "maya" -> Marcos Williamson)
 */
export function matchType(span: string, label: string): MatchType {
  const words = tokens(normalize(label));
  const typed = tokens(normalize(span));
  if (!typed.length) return "partial";
  if (typed.every((t) => words.includes(t))) return "exact";
  if (typed.every((t) => t.length >= 3 && words.some((w) => editDistance(t, w) <= 1))) return "similar";
  return "partial";
}

export type SpanResolution =
  | { status: "resolved"; patient: PatientCandidate; reason: string }
  | { status: "ambiguous"; options: PatientCandidate[]; reason: string }
  | { status: "none"; reason: string };

/**
 * Who does this span name? Deterministic, and deliberately conservative ("never guess"):
 *  - exactly one exact match and no similar-sounding name    -> that patient
 *  - exactly one exact match, similar names, but the exact
 *    one has an appointment with this clinician today       -> that patient (today is evidence)
 *  - two or more exact matches (two people go by "Sam")      -> ambiguous, even if one is today
 *  - only similar / partial matches (a typo?)                -> ambiguous: "did you mean"
 * Partial matches (shared letters only) are never competitors.
 */
export function resolveSpan(span: string, candidates: PatientCandidate[]): SpanResolution {
  const typed = `"${span}"`;
  const typedMatch = candidates.map((c) => ({ c, m: matchType(span, c.label) }));
  const exact = typedMatch.filter((x) => x.m === "exact").map((x) => x.c);
  const similar = typedMatch.filter((x) => x.m === "similar").map((x) => x.c);
  if (exact.length === 1) {
    const p = exact[0];
    if (!similar.length) return { status: "resolved", patient: p, reason: `Only patient named ${typed}` };
    if (p.todayAt) {
      return {
        status: "resolved",
        patient: p,
        reason: `Exact name match with an appointment with you today; ${similar.length} similar name${similar.length > 1 ? "s" : ""} without one`,
      };
    }
    return { status: "ambiguous", options: [p, ...similar], reason: `${typed} matches one patient exactly and ${similar.length} with a similar name. Which one?` };
  }
  if (exact.length > 1) {
    return { status: "ambiguous", options: [...exact, ...similar], reason: `${exact.length} patients go by ${typed}. Which one?` };
  }
  const near = similar.length ? similar : candidates;
  if (near.length) return { status: "ambiguous", options: near.slice(0, 5), reason: `No patient is named exactly ${typed}. Did you mean one of these?` };
  return { status: "none", reason: `No patient matches ${typed}.` };
}

// ---------------------------------------------------------------------------------------------
// Actions and their slots
// ---------------------------------------------------------------------------------------------

export type PatientRule = "required" | "optional" | "none";

export type SlotSpec =
  | { kind: "enum"; label: string; values: { value: string; hint?: string }[]; default?: string; fromRecord?: "visit_type" }
  | { kind: "date"; label: string }
  | { kind: "text"; label: string };

export interface ActionSpec {
  patient: PatientRule;
  slots: Record<string, SlotSpec>;
}

export const FORMS = [
  { value: "PHQ-9", hint: "depression screener" },
  { value: "GAD-7", hint: "anxiety screener" },
  { value: "PCL-5", hint: "PTSD / trauma checklist" },
  { value: "AUDIT-C", hint: "alcohol use screener" },
  { value: "Intake packet", hint: "new-patient intake forms" },
];

export const VISIT_TYPES = [{ value: "Med management" }, { value: "Therapy" }, { value: "Intake" }, { value: "Follow-up" }];

/**
 * What each action's existing flow can be pre-filled with. Text slots must be typed verbatim;
 * enum slots must be a listed value; dates must be ISO and within the next year.
 * Actions not listed take no pre-fill (they still produce a card that opens the flow).
 */
export const ACTION_SLOTS: Record<string, ActionSpec> = {
  send_form: {
    patient: "required",
    slots: {
      form: { kind: "enum", label: "Form", values: FORMS },
      delivery: { kind: "enum", label: "Delivery", values: [{ value: "Patient portal" }, { value: "Email" }, { value: "Text message" }], default: "Patient portal" },
    },
  },
  schedule_appointment: {
    patient: "required",
    slots: {
      when: { kind: "date", label: "When" },
      visit_type: { kind: "enum", label: "Visit type", values: VISIT_TYPES, fromRecord: "visit_type" },
    },
  },
  record_session: {
    patient: "optional",
    slots: { visit_type: { kind: "enum", label: "Visit type", values: VISIT_TYPES, fromRecord: "visit_type" } },
  },
  create_patient: { patient: "none", slots: { name: { kind: "text", label: "Name" } } },
  write_prescription: { patient: "required", slots: { medication: { kind: "text", label: "Medication" } } },
  order_lab: { patient: "required", slots: { test: { kind: "text", label: "Test" } } },
  create_claim: { patient: "required", slots: {} },
  upload_prior_notes: { patient: "optional", slots: {} },
  invite_team_member: { patient: "none", slots: { email: { kind: "text", label: "Email" } } },
  create_template: { patient: "none", slots: { name: { kind: "text", label: "Template name" } } },
  connect_ehr: { patient: "none", slots: {} },
};

export function actionSpec(key: string): ActionSpec {
  return ACTION_SLOTS[key] ?? { patient: "none", slots: {} };
}

// ---------------------------------------------------------------------------------------------
// Model output and post-validation
// ---------------------------------------------------------------------------------------------

/** What the model returns (mirrors the zod schema in jot.ts). */
export interface ModelOutput {
  kind: "action" | "answer" | "unclear";
  confidence: "high" | "medium" | "low";
  action_key: string | null;
  patient_ref: string | null;
  slots: { name: string; value: string; source: "typed" | "default" | "inferred"; quote: string | null; reason: string | null }[];
  answer: string | null;
  page_keys: string[];
  reason: string;
}

export interface EntryLite {
  key: string;
  kind: "page" | "action";
  label: string;
  href: string;
}

/** A patient mention as the resolver knows it (ref is the opaque id the model saw). */
export interface MentionGroup {
  span: string;
  candidates: (PatientCandidate & { ref: string })[];
}

export interface ValidateInput {
  text: string;
  output: ModelOutput;
  /** Pages and actions this clinician may see (already gate-checked). */
  visible: EntryLite[];
  /** Every action key that exists (to tell "gated" from "made up"). */
  knownActionKeys: string[];
  mentions: MentionGroup[];
  /** Patient ids that exist in this practice (from loadPatients). */
  existingPatientIds: Set<string>;
  /** YYYY-MM-DD in the practice's time zone. */
  today: string;
  /** Last visit type with this clinician, per patient id (source patient_record). */
  lastVisitType?: Record<string, string>;
}

export interface Validated {
  result: AskResult;
  notes: string[];
}

const compact = (s: string) => normalize(s).replace(/ /g, "");

export function quoteInText(quote: string | null | undefined, text: string): boolean {
  if (!quote) return false;
  const q = compact(quote);
  return q.length > 0 && compact(text).includes(q);
}

function isoDateOk(value: string, today: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const d = new Date(`${m[1]}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== m[1]) return null;
  const t = new Date(`${today}T00:00:00Z`);
  const days = (d.getTime() - t.getTime()) / 86_400_000;
  if (days < 0 || days > 366) return null;
  if (m[2] && (Number(m[2]) > 23 || Number(m[3]) > 59)) return null;
  return m[2] ? `${m[1]}T${m[2]}:${m[3]}` : m[1];
}

export function displayDate(iso: string): string {
  const [date, time] = iso.split("T");
  const d = new Date(`${date}T12:00:00Z`);
  const day = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  if (!time) return day;
  const [h, mi] = time.split(":").map(Number);
  const hh = ((h + 11) % 12) + 1;
  return `${day}, ${hh}:${String(mi).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

function patientOption(c: PatientCandidate): AskOption {
  return { kind: "patient", id: c.id, label: c.label, detail: c.todayAt ? "Appointment with you today" : undefined };
}

function actionOption(e: EntryLite): AskOption {
  return { kind: e.kind, key: e.key, label: e.label, href: e.href };
}

/**
 * Turn the model's raw output into what the clinician sees. Every check here is a reason to
 * say "not sure" rather than show a wrong card:
 *  - the action exists and is visible to this clinician (gates),
 *  - the patient ref is one we sent, the patient exists in this practice, and the deterministic
 *    disambiguation of that span picks the same patient (the model can't break a tie we can't),
 *  - slot values are in their enum / a valid date in range / typed verbatim,
 *  - every "typed" value quotes the text; every "inferred" value says why,
 *  - low confidence never becomes a card.
 */
export function validateOutput(input: ValidateInput): Validated {
  const { text, output, visible, mentions } = input;
  const notes: string[] = [];
  const visibleActions = visible.filter((e) => e.kind === "action");
  const visiblePages = visible.filter((e) => e.kind === "page");
  const byKey = new Map(visible.map((e) => [e.key, e]));
  const notSure = (reason: string, options: AskOption[] = [], pendingCard?: ActionCard): Validated => ({
    result: { kind: "not_sure", reason, options, ...(pendingCard ? { pendingCard } : {}) },
    notes,
  });
  // Patients worth offering: exact or similar-spelling matches only (never shared-letters noise).
  const mentionOptions = () =>
    mentions
      .flatMap((m) => m.candidates.filter((c) => matchType(m.span, c.label) !== "partial"))
      .slice(0, 5)
      .map(patientOption);

  // ---- How-to answers: only link pages/actions the clinician can open. ----
  if (output.kind === "answer") {
    const answer = (output.answer ?? "").trim();
    const sources: AnswerSource[] = [];
    for (const k of output.page_keys) {
      const e = byKey.get(k);
      if (e && !sources.some((s) => s.key === k)) sources.push({ key: e.key, label: e.label, href: e.href });
      else if (!e) notes.push(`dropped unknown or hidden link: ${k.slice(0, 40)}`);
    }
    if (!answer) return notSure("Jot didn't produce an answer.", visiblePages.filter((p) => p.key === "help").map(actionOption));
    if (!sources.length) {
      const help = byKey.get("help");
      if (help) sources.push({ key: help.key, label: help.label, href: help.href });
    }
    return { result: { kind: "answer", text: answer.slice(0, 600), sources }, notes };
  }

  if (output.kind === "unclear" || !output.action_key) {
    // Suggest the pages/actions the model leaned toward (if visible), else patients we found, else Help.
    const leaned = output.page_keys.map((k) => byKey.get(k)).filter((e): e is EntryLite => !!e).map(actionOption);
    const help = visiblePages.filter((p) => p.key === "help").map(actionOption);
    const opts = [...leaned, ...mentionOptions()];
    return notSure(output.reason?.trim() || "Jot isn't sure what you want to do.", opts.length ? opts.slice(0, 5) : help);
  }

  // ---- Action ----
  const key = output.action_key;
  const entry = byKey.get(key);
  if (!entry || entry.kind !== "action") {
    if (input.knownActionKeys.includes(key)) {
      notes.push(`gated action: ${key}`);
      return notSure("That action isn't available for your role or plan.", visiblePages.filter((p) => p.key === "help").map(actionOption));
    }
    notes.push(`unknown action: ${key.slice(0, 40)}`);
    return notSure("Jot suggested an action that doesn't exist.", visibleActions.slice(0, 5).map(actionOption));
  }
  if (output.confidence === "low") {
    return notSure(output.reason?.trim() || "Jot isn't confident about this request.", [actionOption(entry), ...mentionOptions()]);
  }

  const spec = actionSpec(key);
  const values: CardValue[] = [];
  const seen = new Set<string>();
  for (const s of output.slots) {
    if (s.name === "patient") continue;
    const slot = spec.slots[s.name];
    if (!slot) {
      notes.push(`dropped unknown slot: ${s.name.slice(0, 30)}`);
      continue;
    }
    if (seen.has(s.name)) continue;
    seen.add(s.name);
    if (s.source === "typed" && !quoteInText(s.quote, text)) {
      notes.push(`slot ${s.name}: quote not in text`);
      return notSure(`Jot claimed you typed something you didn't (${slot.label.toLowerCase()}).`, [actionOption(entry)]);
    }
    if (s.source === "inferred" && !s.reason?.trim()) {
      notes.push(`slot ${s.name}: inferred without reason`);
      return notSure(`Jot guessed the ${slot.label.toLowerCase()} without saying why.`, [actionOption(entry)]);
    }
    let value: string;
    let display: string;
    if (slot.kind === "enum") {
      const hit = slot.values.find((v) => compact(v.value) === compact(s.value));
      if (!hit) {
        notes.push(`slot ${s.name}: value not allowed`);
        return notSure(`“${s.value.slice(0, 40)}” isn't a ${slot.label.toLowerCase()} this flow offers.`, [actionOption(entry)]);
      }
      value = display = hit.value;
    } else if (slot.kind === "date") {
      const iso = isoDateOk(s.value, input.today);
      if (!iso) {
        notes.push(`slot ${s.name}: bad date`);
        return notSure(`Jot couldn't work out a valid date for “${(s.quote ?? s.value).slice(0, 40)}”.`, [actionOption(entry)]);
      }
      value = iso;
      display = displayDate(iso);
    } else {
      // Free text (names, medications, tests) must be typed: never invented.
      if (s.source !== "typed") {
        notes.push(`slot ${s.name}: free text not typed`);
        continue;
      }
      value = display = s.value.trim().slice(0, 120);
    }
    values.push({
      slot: s.name,
      label: slot.label,
      value,
      display,
      source: s.source,
      ...(s.quote ? { quote: s.quote } : {}),
      ...(s.reason ? { reason: s.reason } : {}),
    });
  }

  const card: ActionCard = { actionKey: key, actionLabel: entry.label, href: entry.href, patient: null, patientRule: spec.patient, values };

  // ---- Patient ----
  let patientId: string | null = null;
  if (output.patient_ref !== null && spec.patient !== "none") {
    const group = mentions.find((m) => m.candidates.some((c) => c.ref === output.patient_ref));
    const cand = group?.candidates.find((c) => c.ref === output.patient_ref);
    if (!group || !cand) {
      notes.push("patient ref not among candidates");
      return notSure("Jot pointed at a patient Search didn't find.", mentionOptions(), withDefaults(card, spec, null, input));
    }
    if (!input.existingPatientIds.has(cand.id)) {
      notes.push("patient id not in practice");
      return notSure("That patient isn't in this practice.", mentionOptions(), withDefaults(card, spec, null, input));
    }
    const res = resolveSpan(group.span, group.candidates);
    if (res.status !== "resolved") {
      return notSure(res.reason, res.status === "ambiguous" ? res.options.map(patientOption) : [], withDefaults(card, spec, null, input));
    }
    if (res.patient.id !== cand.id) {
      notes.push("model and disambiguation rule disagree");
      return notSure(`Not sure which patient “${group.span}” means.`, group.candidates.slice(0, 5).map(patientOption), withDefaults(card, spec, null, input));
    }
    card.patient = { id: cand.id, label: cand.label, source: "typed", quote: group.span, reason: res.reason };
    patientId = cand.id;
  } else if (spec.patient !== "none") {
    // The model saw no patient reference. If the text did name someone we found, ask instead of
    // silently dropping them.
    const named = mentions.filter((m) => m.candidates.some((c) => matchType(m.span, c.label) !== "partial"));
    if (named.length && spec.patient === "required") {
      notes.push("patient mentioned but not linked");
      return notSure("Which patient is this for?", named.flatMap((m) => m.candidates).slice(0, 5).map(patientOption), withDefaults(card, spec, null, input));
    }
  }

  return { result: { kind: "card", card: withDefaults(card, spec, patientId, input) }, notes };
}

/** Fill unset enum slots from the patient's record, then from defaults; list the rest as unfilled. */
function withDefaults(card: ActionCard, spec: ActionSpec, patientId: string | null, input: ValidateInput): ActionCard {
  const values = [...card.values];
  for (const [name, slot] of Object.entries(spec.slots)) {
    if (values.some((v) => v.slot === name)) continue;
    if (slot.kind === "enum" && slot.fromRecord && patientId) {
      const last = input.lastVisitType?.[patientId];
      const hit = last ? slot.values.find((v) => compact(v.value) === compact(last)) : undefined;
      if (hit) {
        values.push({ slot: name, label: slot.label, value: hit.value, display: hit.value, source: "patient_record", reason: "Their last visit with you" });
        continue;
      }
    }
    if (slot.kind === "enum" && slot.default) {
      values.push({ slot: name, label: slot.label, value: slot.default, display: slot.default, source: "default", reason: "Practice default" });
      continue;
    }
    values.push({ slot: name, label: slot.label, value: null, display: "Not filled: you'll choose in the flow", source: null });
  }
  const order = Object.keys(spec.slots);
  values.sort((a, b) => order.indexOf(a.slot) - order.indexOf(b.slot));
  return { ...card, values };
}

/** Complete a pending card with a patient the clinician picked from the options. */
export function completeCard(card: ActionCard, patient: { id: string; label: string }): ActionCard {
  return { ...card, patient: { id: patient.id, label: patient.label, source: "typed", reason: "You picked this patient" } };
}

/** Query string for the stub flow: /p/[key]?practice=&clinician=&patient=&prefill=<json> */
export function cardHref(card: ActionCard, practiceId: string, clinicianId: string): string {
  const prefill: Record<string, { v: string; s: string }> = {};
  for (const v of card.values) if (v.value !== null && v.source) prefill[v.slot] = { v: v.value, s: v.source };
  const qs = new URLSearchParams({ practice: practiceId, clinician: clinicianId });
  if (card.patient) qs.set("patient", card.patient.id);
  if (Object.keys(prefill).length) qs.set("prefill", JSON.stringify(prefill));
  return `${card.href}?${qs}`;
}

// ---------------------------------------------------------------------------------------------
// Cost
// ---------------------------------------------------------------------------------------------

/**
 * USD per 1M tokens. Assumed list prices; override with OPENAI_PRICE_IN / OPENAI_PRICE_OUT
 * (per 1M) if the model or price changes. Cached input is billed at 10% of input.
 */
export const PRICES: Record<string, { input: number; output: number }> = {
  "gpt-5.4-mini": { input: 0.75, output: 4.5 },
  "gpt-5.4-nano": { input: 0.2, output: 1.25 },
  "gpt-5.4": { input: 2.5, output: 15 },
};

export function costUsd(model: string, inputTokens: number, outputTokens: number, cachedInputTokens = 0, env: Record<string, string | undefined> = {}): number {
  const p = PRICES[model] ?? PRICES["gpt-5.4-mini"];
  const pin = Number(env.OPENAI_PRICE_IN) || p.input;
  const pout = Number(env.OPENAI_PRICE_OUT) || p.output;
  const uncached = Math.max(0, inputTokens - cachedInputTokens);
  const usd = (uncached * pin + cachedInputTokens * pin * 0.1 + outputTokens * pout) / 1_000_000;
  return Math.round(usd * 1e7) / 1e7;
}
