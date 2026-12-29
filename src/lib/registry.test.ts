import { describe, expect, it } from "vitest";
import { gateFailure, isVisible, mergeAliases, planAllows, registryQuery, type ClinicianContext } from "@/lib/registry";
import { REGISTRY_SEED } from "@/lib/registry-data";
import { normalize, trigrams } from "@/lib/blind-index";

const ctx = (over: Partial<ClinicianContext> = {}): ClinicianContext => ({
  clinicianId: "cl_x",
  practiceId: "pr_x",
  role: "therapist",
  permissions: ["view_patients", "record_session"],
  flags: [],
  plan: "pro",
  ...over,
});

describe("isVisible (gates)", () => {
  it("shows an ungated entry to everyone", () => {
    expect(isVisible({ gate: {} }, ctx({ permissions: [], plan: "trial" }))).toBe(true);
  });

  it("permission gate: hidden without the permission, shown with it", () => {
    const billing = { gate: { permission: "billing_view" } };
    expect(isVisible(billing, ctx())).toBe(false);
    expect(gateFailure(billing, ctx())).toBe("permission");
    expect(isVisible(billing, ctx({ permissions: ["billing_view"] }))).toBe(true);
  });

  it("plan gate: plans are ordered trial < pro < enterprise", () => {
    const pro = { gate: { plan: "pro" as const } };
    const ent = { gate: { plan: "enterprise" as const } };
    expect(isVisible(pro, ctx({ plan: "trial" }))).toBe(false);
    expect(gateFailure(pro, ctx({ plan: "trial" }))).toBe("plan");
    expect(isVisible(pro, ctx({ plan: "pro" }))).toBe(true);
    expect(isVisible(pro, ctx({ plan: "enterprise" }))).toBe(true);
    expect(isVisible(ent, ctx({ plan: "pro" }))).toBe(false);
    expect(planAllows("enterprise", "enterprise")).toBe(true);
  });

  it("flag gate: needs the flag (practice + clinician flags are merged into ctx.flags)", () => {
    const beta = { gate: { flag: "labs_beta" } };
    expect(isVisible(beta, ctx())).toBe(false);
    expect(gateFailure(beta, ctx())).toBe("flag");
    expect(isVisible(beta, ctx({ flags: ["labs_beta"] }))).toBe(true);
  });

  it("every part of a combined gate must pass", () => {
    const labs = { gate: { permission: "order_labs", flag: "labs_beta" } };
    expect(isVisible(labs, ctx({ permissions: ["order_labs"] }))).toBe(false);
    expect(isVisible(labs, ctx({ flags: ["labs_beta"] }))).toBe(false);
    expect(isVisible(labs, ctx({ permissions: ["order_labs"], flags: ["labs_beta"] }))).toBe(true);
    const integ = { gate: { permission: "manage_practice", plan: "pro" as const } };
    expect(isVisible(integ, ctx({ permissions: ["manage_practice"], plan: "trial" }))).toBe(false);
  });
});

describe("seeded registry under the demo clinicians", () => {
  // Mirrors db/seed.ts clinician permissions/flags and practice plans.
  const clinical = ["view_patients", "edit_patients", "record_session", "send_forms", "schedule"];
  const who: Record<string, ClinicianContext> = {
    rivera: ctx({ permissions: [...clinical, "prescribe", "order_labs", "billing_view"], flags: ["jot_ask", "labs_beta"], plan: "pro" }),
    lee: ctx({ permissions: clinical, flags: ["jot_ask"], plan: "pro" }),
    owens: ctx({ permissions: ["view_patients", "schedule", "billing_view", "billing_edit", "manage_practice"], flags: ["jot_ask"], plan: "pro" }),
    hale: ctx({ permissions: [...clinical, "prescribe", "billing_view", "billing_edit", "manage_practice"], flags: ["jot_ask"], plan: "trial" }),
  };
  const visible = (c: ClinicianContext) => new Set(REGISTRY_SEED.filter((e) => isVisible(e, c)).map((e) => e.key));

  it("payer settings: billing editors only", () => {
    expect(visible(who.owens).has("payer_settings")).toBe(true);
    expect(visible(who.hale).has("payer_settings")).toBe(true);
    expect(visible(who.rivera).has("payer_settings")).toBe(false);
    expect(visible(who.lee).has("payer_settings")).toBe(false);
  });

  it("integrations: needs pro, so the trial practice's admin doesn't see it", () => {
    expect(visible(who.owens).has("integrations")).toBe(true);
    expect(visible(who.hale).has("integrations")).toBe(false);
  });

  it("lab orders: flag-gated beta, only Dr. Rivera", () => {
    expect([...Object.entries(who)].filter(([, c]) => visible(c).has("lab_orders")).map(([k]) => k)).toEqual(["rivera"]);
  });

  it("audit log is enterprise-only: nobody seeded sees it", () => {
    for (const c of Object.values(who)) expect(visible(c).has("audit_log")).toBe(false);
  });
});

describe("mergeAliases", () => {
  it("replaces hand-written aliases and never drops generated ones", () => {
    const existing = [
      { text: "insurance", generated: false },
      { text: "old hand alias", generated: false },
      { text: "who do we bill", generated: true },
    ];
    expect(mergeAliases(existing, ["insurance", "payers"])).toEqual([
      { text: "insurance", generated: false },
      { text: "payers", generated: false },
      { text: "who do we bill", generated: true },
    ]);
  });

  it("drops a generated alias that duplicates a hand-written one", () => {
    expect(mergeAliases([{ text: "Insurance!", generated: true }], ["insurance"])).toEqual([
      { text: "insurance", generated: false },
    ]);
  });
});

describe("registry seed data", () => {
  it("has unique keys", () => {
    const keys = REGISTRY_SEED.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("is ASCII, so SQL bar_normalize matches the TypeScript normalizer", () => {
    for (const e of REGISTRY_SEED) {
      for (const t of [e.label, ...e.aliases]) expect(t).toMatch(/^[\x20-\x7e]+$/);
    }
  });
});

describe("registryQuery", () => {
  it("uses the blind index's normalizer and prefix rule, unhashed", () => {
    const q = registryQuery("Insur");
    expect(q.norm).toBe("insur");
    expect(q.tris).toEqual(trigrams(normalize("insur"), { prefixLast: true }));
    expect(q.tris).toContain("  i");
    expect(q.tris).not.toContain("ur ");
  });
});
