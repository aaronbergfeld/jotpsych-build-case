import type { Variant } from "@/lib/variant";

/**
 * Empty bar (CONTEXT.md): what the bar shows when it is focused and nothing has been typed.
 * Pure core, no I/O: practice state + today's schedule + recents + action history + the actions
 * this clinician may see + the variant in, sections out. The loader (empty-bar-data.ts) does the
 * one database round trip and the gate checks; this module decides what to show and in what order.
 */

export type PracticeStateName = "trialer" | "established";

/** Facts the practice state is derived from. Counts are practice-wide. */
export interface PracticeFacts {
  patientCount: number;
  appointmentCount: number;
  /** Distinct (clinician, action) pairs ever run in the practice. */
  actionsRun: number;
}

export interface PracticeState extends PracticeFacts {
  name: PracticeStateName;
}

/**
 * Established = real patients and a real schedule. Derived from data, not the plan: a paying
 * practice that hasn't imported anyone still needs the setup ladder, and a trial practice that
 * has loaded its caseload doesn't.
 */
export const ESTABLISHED_MIN = { patients: 5, appointments: 5 } as const;

export function classifyPractice(f: PracticeFacts): PracticeState {
  const established = f.patientCount >= ESTABLISHED_MIN.patients && f.appointmentCount >= ESTABLISHED_MIN.appointments;
  return { ...f, name: established ? "established" : "trialer" };
}

export interface LadderStep {
  key: string;
  /** Shown under the label: why this is the next thing to try. */
  why: string;
  /** Already done at practice level, even if this clinician never ran it (e.g. patients exist). */
  satisfiedBy?: (s: PracticeState) => boolean;
}

/**
 * The Setup ladder: a fixed, ordered list that takes a practice from empty to established.
 * Order follows dependency and value: a patient before a session, a session before forms, and
 * plumbing (team, EHR) last. Fixed data on purpose: it is reviewable and testable, and the A/B
 * test measures the empty bar, not a model's ranking.
 */
export const SETUP_LADDER: readonly LadderStep[] = [
  { key: "create_patient", why: "Add your first patient to start a chart", satisfiedBy: (s) => s.patientCount > 0 },
  { key: "record_session", why: "Record a visit and let Jot draft the note" },
  { key: "send_form", why: "Send an intake form or a PHQ-9 before the next visit" },
  { key: "schedule_appointment", why: "Put visits on the calendar", satisfiedBy: (s) => s.appointmentCount > 0 },
  { key: "upload_prior_notes", why: "Import past notes so Jot knows the history" },
  { key: "create_template", why: "Make notes match how you write" },
  { key: "invite_team_member", why: "Bring a colleague or your front desk in" },
  { key: "connect_ehr", why: "Sync finished notes to your EHR" },
];

export const CAPS = {
  /** Try next for a Trialer: the PRD's "three things I can do right now". */
  tryNextTrialer: 3,
  /** An established practice uses the bar for speed: Try next shrinks and goes last. */
  tryNextEstablished: 2,
  today: 8,
  recent: 5,
} as const;

export const BLANK_PROMPT = "Search patients, pages and actions, or ask Jot";

export interface TodayAppointment {
  patientId: string;
  label: string;
  startsAt: string;
  visitType?: string | null;
}

export interface RecentItem {
  kind: "patient" | "page" | "action";
  id: string;
  label: string;
  detail?: string | null;
  href?: string | null;
  lastOpenedAt: string;
}

export interface ActionRun {
  actionKey: string;
  runCount: number;
  lastRunAt?: string;
}

/** An action that already passed this clinician's gates. */
export interface VisibleAction {
  key: string;
  label: string;
  description?: string | null;
  href: string;
}

/** Same core fields as a Search result, so the bar opens it the same way. */
export interface EmptyBarItem {
  kind: "patient" | "page" | "action";
  id: string;
  label: string;
  detail?: string;
  todayAt?: string | null;
  data?: { key?: string; href?: string };
}

export type SectionId = "today" | "recent" | "try_next";

export interface EmptyBarSection {
  id: SectionId;
  title: string;
  items: EmptyBarItem[];
}

export interface EmptyBarInput {
  practiceState: PracticeState;
  todayAppointments: TodayAppointment[];
  recents: RecentItem[];
  actionHistory: ActionRun[];
  visibleActions: VisibleAction[];
  variant: Variant;
}

export interface EmptyBar {
  variant: Variant;
  practiceState: PracticeState;
  /** Blank variant: always empty. */
  sections: EmptyBarSection[];
  prompt: string;
}

/** Try next: ladder actions this clinician has never run, that they may see, in ladder order. */
export function tryNext(
  practiceState: PracticeState,
  actionHistory: ActionRun[],
  visibleActions: VisibleAction[],
  cap: number,
): EmptyBarItem[] {
  const ran = new Set(actionHistory.filter((r) => r.runCount > 0).map((r) => r.actionKey));
  const visible = new Map(visibleActions.map((a) => [a.key, a]));
  const out: EmptyBarItem[] = [];
  for (const step of SETUP_LADDER) {
    if (out.length >= cap) break;
    const action = visible.get(step.key);
    if (!action || ran.has(step.key) || step.satisfiedBy?.(practiceState)) continue;
    out.push({ kind: "action", id: action.key, label: action.label, detail: step.why, data: { key: action.key, href: action.href } });
  }
  return out;
}

export function emptyBarSections(input: EmptyBarInput): EmptyBar {
  const { practiceState, variant } = input;
  if (variant === "blank") return { variant, practiceState, sections: [], prompt: BLANK_PROMPT };

  const todayItems: EmptyBarItem[] = [...input.todayAppointments]
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
    .slice(0, CAPS.today)
    .map((a) => ({
      kind: "patient",
      id: a.patientId,
      label: a.label,
      detail: a.visitType ?? undefined,
      todayAt: a.startsAt,
    }));
  // Dedupe: a patient on today's schedule is listed once, under Today; same patient twice in
  // a day collapses to the first visit.
  const seenToday = new Set<string>();
  const today = todayItems.filter((i) => !seenToday.has(i.id) && seenToday.add(i.id));

  const recent: EmptyBarItem[] = [...input.recents]
    .filter((r) => !(r.kind === "patient" && seenToday.has(r.id)))
    .sort((a, b) => Date.parse(b.lastOpenedAt) - Date.parse(a.lastOpenedAt))
    .slice(0, CAPS.recent)
    .map((r) => ({
      kind: r.kind,
      id: r.id,
      label: r.label,
      detail: r.detail ?? undefined,
      data: r.kind === "patient" ? undefined : { key: r.id, href: r.href ?? undefined },
    }));

  const established = practiceState.name === "established";
  const next = tryNext(
    practiceState,
    input.actionHistory,
    input.visibleActions,
    established ? CAPS.tryNextEstablished : CAPS.tryNextTrialer,
  );

  const s = {
    today: { id: "today", title: "Today", items: today },
    recent: { id: "recent", title: "Recent", items: recent },
    try_next: { id: "try_next", title: "Try next", items: next },
  } satisfies Record<SectionId, EmptyBarSection>;
  // Established: speed first (next visit, then where you were). Trialer: discovery first.
  const order: SectionId[] = established ? ["today", "recent", "try_next"] : ["try_next", "today", "recent"];
  const sections = order.map((id) => s[id] as EmptyBarSection).filter((sec) => sec.items.length > 0);
  return { variant, practiceState, sections, prompt: BLANK_PROMPT };
}

/** Items in display order: the keyboard walks this list. */
export function flattenSections(sections: EmptyBarSection[]): EmptyBarItem[] {
  return sections.flatMap((s) => s.items);
}
