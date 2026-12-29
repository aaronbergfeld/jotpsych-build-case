import { describe, expect, it } from "vitest";
import {
  BLANK_PROMPT,
  classifyPractice,
  emptyBarSections,
  flattenSections,
  SETUP_LADDER,
  type EmptyBarInput,
  type VisibleAction,
} from "@/lib/empty-bar";
import { isVisible, stubHref, type ClinicianContext } from "@/lib/registry";
import { REGISTRY_SEED } from "@/lib/registry-data";

// Visible actions computed the way the loader does: seeded registry + the real gate check.
function visibleFor(ctx: Partial<ClinicianContext>): VisibleAction[] {
  const full: ClinicianContext = { clinicianId: "cl_x", practiceId: "pr_x", role: "therapist", permissions: [], flags: [], plan: "pro", ...ctx };
  return REGISTRY_SEED.filter((e) => e.kind === "action" && isVisible(e, full)).map((e) => ({
    key: e.key,
    label: e.label,
    description: e.description,
    href: e.href ?? stubHref(e.key),
  }));
}

const CLINICAL = ["view_patients", "edit_patients", "record_session", "send_forms", "schedule"];
// Mirrors db/seed.ts.
const HALE = visibleFor({ permissions: [...CLINICAL, "prescribe", "billing_view", "billing_edit", "manage_practice"], plan: "trial" });
const RIVERA = visibleFor({ permissions: [...CLINICAL, "prescribe", "order_labs", "billing_view"], flags: ["labs_beta"] });
const OWENS = visibleFor({ permissions: ["view_patients", "schedule", "billing_view", "billing_edit", "manage_practice"] });

const TRIALER = classifyPractice({ patientCount: 0, appointmentCount: 0, actionsRun: 0 });
const ESTABLISHED = classifyPractice({ patientCount: 40, appointmentCount: 900, actionsRun: 0 });

function input(over: Partial<EmptyBarInput>): EmptyBarInput {
  return { practiceState: TRIALER, todayAppointments: [], recents: [], actionHistory: [], visibleActions: HALE, variant: "suggest", ...over };
}
const ids = (bar: ReturnType<typeof emptyBarSections>, section: string) =>
  bar.sections.find((s) => s.id === section)?.items.map((i) => i.id) ?? [];

describe("classifyPractice", () => {
  it("no patients is a Trialer, a real caseload and schedule is Established", () => {
    expect(TRIALER.name).toBe("trialer");
    expect(ESTABLISHED.name).toBe("established");
  });
  it("a few patients but no schedule is still a Trialer", () => {
    expect(classifyPractice({ patientCount: 3, appointmentCount: 0, actionsRun: 4 }).name).toBe("trialer");
  });
});

describe("setup ladder", () => {
  it("is the fixed order and every step is a seeded action", () => {
    expect(SETUP_LADDER.map((s) => s.key)).toEqual([
      "create_patient",
      "record_session",
      "send_form",
      "schedule_appointment",
      "upload_prior_notes",
      "create_template",
      "invite_team_member",
      "connect_ehr",
    ]);
    const actions = new Set(REGISTRY_SEED.filter((e) => e.kind === "action").map((e) => e.key));
    for (const s of SETUP_LADDER) expect(actions.has(s.key)).toBe(true);
  });
});

describe("emptyBarSections: Trialer", () => {
  it("with no patients gets Create patient first, Try next capped at 3, and nothing else", () => {
    const bar = emptyBarSections(input({}));
    expect(bar.sections.map((s) => s.id)).toEqual(["try_next"]);
    expect(ids(bar, "try_next")).toEqual(["create_patient", "record_session", "send_form"]);
    expect(bar.sections[0].items[0]).toMatchObject({ kind: "action", label: "Create patient", data: { href: "/p/create_patient" } });
  });

  it("an action leaves Try next after one run, and the next rung moves up", () => {
    const bar = emptyBarSections(input({ actionHistory: [{ actionKey: "create_patient", runCount: 1 }] }));
    expect(ids(bar, "try_next")).toEqual(["record_session", "send_form", "schedule_appointment"]);
  });

  it("gated actions never show: connect_ehr is pro-only, so a trial practice that ran everything else sees nothing", () => {
    const ranAllButEhr = SETUP_LADDER.filter((s) => s.key !== "connect_ehr").map((s) => ({ actionKey: s.key, runCount: 1 }));
    const bar = emptyBarSections(input({ actionHistory: ranAllButEhr }));
    expect(HALE.some((a) => a.key === "connect_ehr")).toBe(false);
    expect(bar.sections).toEqual([]);
  });

  it("Try next comes first, then Recent", () => {
    const bar = emptyBarSections(
      input({ recents: [{ kind: "page", id: "forms", label: "Forms", href: "/p/forms", lastOpenedAt: "2026-12-29T15:00:00Z" }] }),
    );
    expect(bar.sections.map((s) => s.id)).toEqual(["try_next", "recent"]);
  });
});

describe("emptyBarSections: Established practice", () => {
  const today = [
    { patientId: "pt_liz", label: "Liz Chen", startsAt: "2026-12-29T19:00:00Z", visitType: "Follow-up" },
    { patientId: "pt_maya", label: "Maya Thompson", startsAt: "2026-12-29T14:00:00Z", visitType: "Med management" },
  ];
  const recents = [
    { kind: "patient" as const, id: "pt_005", label: "A Patient", lastOpenedAt: "2026-12-28T10:00:00Z" },
    { kind: "patient" as const, id: "pt_maya", label: "Maya Thompson", lastOpenedAt: "2026-12-29T13:00:00Z" },
    { kind: "page" as const, id: "billing", label: "Billing", href: "/p/billing", lastOpenedAt: "2026-12-29T12:00:00Z" },
  ];

  it("shows today's patients in visit order, then Recent (most recent first, no duplicates), then a short Try next", () => {
    const bar = emptyBarSections(input({ practiceState: ESTABLISHED, todayAppointments: today, recents, visibleActions: RIVERA }));
    expect(bar.sections.map((s) => s.id)).toEqual(["today", "recent", "try_next"]);
    expect(ids(bar, "today")).toEqual(["pt_maya", "pt_liz"]);
    expect(ids(bar, "recent")).toEqual(["billing", "pt_005"]);
    // create_patient and schedule_appointment are satisfied by the practice's data.
    expect(ids(bar, "try_next")).toEqual(["record_session", "send_form"]);
    expect(flattenSections(bar.sections).map((i) => i.id)).toEqual(["pt_maya", "pt_liz", "billing", "pt_005", "record_session", "send_form"]);
  });

  it("an admin without clinical rights gets only the rungs they may run", () => {
    const bar = emptyBarSections(input({ practiceState: ESTABLISHED, visibleActions: OWENS }));
    expect(ids(bar, "try_next")).toEqual(["invite_team_member", "connect_ehr"]);
  });

  it("no appointments today means no Today section", () => {
    const bar = emptyBarSections(input({ practiceState: ESTABLISHED, recents, visibleActions: RIVERA }));
    expect(bar.sections.map((s) => s.id)).toEqual(["recent", "try_next"]);
  });
});

describe("variant", () => {
  it("Blank shows only the prompt; Suggest shows sections for the same data", () => {
    const data = input({ practiceState: ESTABLISHED, visibleActions: RIVERA });
    const blank = emptyBarSections({ ...data, variant: "blank" });
    expect(blank.sections).toEqual([]);
    expect(blank.prompt).toBe(BLANK_PROMPT);
    expect(emptyBarSections({ ...data, variant: "suggest" }).sections.length).toBeGreaterThan(0);
  });
});
