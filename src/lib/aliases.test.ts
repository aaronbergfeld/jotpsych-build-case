import { describe, expect, it } from "vitest";
import { filterProposals, replaceGenerated, ALIAS_RULES, type EntryAliases } from "@/lib/aliases";

const entries: EntryAliases[] = [
  { key: "billing", label: "Billing", aliases: [{ text: "superbills", generated: false }, { text: "old gen", generated: true }] },
  { key: "payer_settings", label: "Payer settings", aliases: [{ text: "insurance", generated: false }] },
  { key: "create_claim", label: "Create claim", aliases: [] },
];

const run = (p: Record<string, string[]>) => filterProposals(entries, new Map(Object.entries(p)));
const reasonOf = (r: ReturnType<typeof run>, text: string) => r.rejected.find((x) => x.text === text)?.reason;

describe("filterProposals", () => {
  it("normalizes to ASCII lowercase and keeps good aliases", () => {
    const r = run({ billing: ["Copay", "Patient Balance", "Cobro Médico"] });
    expect(r.accepted.get("billing")).toEqual(["copay", "patient balance", "cobro medico"]);
  });

  it("rejects short, long and generic texts", () => {
    const r = run({ billing: ["rx", "a b c d e", "settings", "new"] });
    expect(r.accepted.get("billing")).toEqual([]);
    expect(reasonOf(r, "rx")).toBe("too_short");
    expect(reasonOf(r, "a b c d e")).toBe("too_long");
    expect(reasonOf(r, "settings")).toBe("generic");
  });

  it("dedupes against own label and hand-written aliases, including plural twins", () => {
    const r = run({ billing: ["billing", "superbill", "Superbills"] });
    expect(r.accepted.get("billing")).toEqual([]);
    expect(reasonOf(r, "billing")).toBe("duplicate_own");
    expect(reasonOf(r, "superbill")).toBe("plural_twin");
  });

  it("rejects another entry's label or alias", () => {
    const r = run({ billing: ["insurance", "payer setting"] });
    expect(r.rejected.map((x) => [x.reason, x.other])).toEqual([
      ["collides_other_entry", "payer_settings"],
      ["collides_other_entry", "payer_settings"],
    ]);
  });

  it("rejects phrases containing another entry's one-word label or alias", () => {
    const r = run({ create_claim: ["insurance claim", "billing claim", "file claim"], billing: ["superbill export"] });
    expect(r.accepted.get("create_claim")).toEqual(["file claim"]);
    expect(reasonOf(r, "insurance claim")).toBe("contains_other_entry_word");
    expect(reasonOf(r, "billing claim")).toBe("contains_other_entry_word");
    // Words the entry already uses are fine, even if another entry owns them as one word.
    expect(r.accepted.get("billing")).toEqual(["superbill export"]);
    const r2 = run({ payer_settings: ["billing insurance"] });
    expect(reasonOf(r2, "billing insurance")).toBe("contains_other_entry_word");
  });

  it("drops a text proposed for two entries from both", () => {
    const r = run({ billing: ["cms 1500", "copay"], create_claim: ["cms 1500", "file claim"] });
    expect(r.accepted.get("billing")).toEqual(["copay"]);
    expect(r.accepted.get("create_claim")).toEqual(["file claim"]);
    expect(r.rejected.filter((x) => x.reason === "proposed_for_multiple")).toHaveLength(2);
  });

  it("ignores the entry's previous generated set (re-run safe) and caps per entry", () => {
    const many = ["old gen", ...Array.from({ length: 12 }, (_, i) => `term${i}x`)];
    const r = run({ billing: many });
    expect(r.accepted.get("billing")![0]).toBe("old gen");
    expect(r.accepted.get("billing")).toHaveLength(ALIAS_RULES.MAX_PER_ENTRY);
  });
});

describe("replaceGenerated", () => {
  it("keeps hand-written aliases and replaces the generated set", () => {
    expect(replaceGenerated(entries[0].aliases, ["copay"])).toEqual([
      { text: "superbills", generated: false },
      { text: "copay", generated: true },
    ]);
  });
});
