import { afterEach, describe, expect, it, vi } from "vitest";
import { decideNorm, mayStoreNorm, queryHash, NORM_MAX } from "@/lib/event-privacy";
import { hashGram, normalize } from "@/lib/blind-index";
import { ClientEventSchema, EventBatchSchema, EVENT_NAMES } from "@/lib/events";
import { parseVariant } from "@/lib/variant";

afterEach(() => vi.unstubAllEnvs());

describe("queryHash", () => {
  it("is deterministic and ignores case, accents, and punctuation", () => {
    expect(queryHash("Insurance settings")).toBe(queryHash("  insurance, SETTINGS "));
    expect(queryHash("José")).toBe(queryHash("jose"));
    expect(queryHash("insurance")).not.toBe(queryHash("insurances"));
  });

  it("is keyed: a different secret gives a different hash", () => {
    vi.stubEnv("BLIND_INDEX_KEY", "key-one");
    const a = queryHash("maya thompson");
    vi.stubEnv("BLIND_INDEX_KEY", "key-two");
    const b = queryHash("maya thompson");
    expect(a).not.toBe(b);
    vi.stubEnv("BLIND_INDEX_KEY", "key-one");
    expect(queryHash("maya thompson")).toBe(a);
  });

  it("never contains the query and can't be joined against the blind index", () => {
    vi.stubEnv("BLIND_INDEX_KEY", "key-one");
    const h = queryHash("maya thompson")!;
    expect(h).not.toContain("maya");
    expect(h).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(h).not.toBe(hashGram("pr_lakeside", "full", normalize("maya thompson")));
  });

  it("returns null for input that normalizes to nothing", () => {
    expect(queryHash("  ?! ")).toBeNull();
  });
});

describe("decideNorm (may a zero-result query's text be stored?)", () => {
  it("stores product phrasing made only of known words", () => {
    expect(decideNorm("Change my payment card")).toEqual({ store: true, norm: "change my payment card" });
    expect(mayStoreNorm("how do I send a questionnaire")).toBe(true);
  });

  it("rejects anything with digits (MRN, DOB, phone)", () => {
    expect(decideNorm("MRN 10423")).toMatchObject({ store: false, reason: "digits" });
    expect(mayStoreNorm("phq 9")).toBe(false);
  });

  it("rejects unknown words, which may be names", () => {
    expect(decideNorm("okonkwo")).toMatchObject({ store: false, reason: "unknown_word" });
    expect(mayStoreNorm("send intake form to okonkwo")).toBe(false);
    expect(mayStoreNorm("maya thompson")).toBe(false);
  });

  it("rejects common names even when they are English words", () => {
    expect(decideNorm("send form to grace")).toMatchObject({ store: false });
    expect(decideNorm("schedule june")).toMatchObject({ store: false, reason: "name_word" });
  });

  it("rejects a capitalized word after the first (a proper noun)", () => {
    expect(decideNorm("open Chart")).toMatchObject({ store: false, reason: "capitalized" });
    expect(mayStoreNorm("Open chart")).toBe(true);
  });

  it("rejects a query that matches a patient name in the blind index", () => {
    expect(decideNorm("billing", { matchesPatientName: true })).toMatchObject({ store: false, reason: "patient_name" });
  });

  it("rejects long queries instead of truncating them", () => {
    const long = "how do i change the payment card for my practice account settings";
    expect(normalize(long).length).toBeGreaterThan(NORM_MAX);
    expect(decideNorm(long)).toMatchObject({ store: false, reason: "too_long" });
  });

  it("rejects empty input", () => {
    expect(mayStoreNorm("   ")).toBe(false);
  });
});

describe("event schema", () => {
  const base = { name: "bar_opened", variant: "suggest", practiceId: "pr_lakeside", clinicianId: "cl_rivera" };

  it("accepts each listed event name", () => {
    for (const name of EVENT_NAMES) expect(ClientEventSchema.safeParse({ ...base, name }).success).toBe(true);
  });

  it("rejects unknown event names and variants", () => {
    expect(ClientEventSchema.safeParse({ ...base, name: "page_view" }).success).toBe(false);
    expect(ClientEventSchema.safeParse({ ...base, variant: "fancy" }).success).toBe(false);
  });

  it("rejects result labels and other extra fields", () => {
    expect(ClientEventSchema.safeParse({ ...base, label: "Maya Thompson" }).success).toBe(false);
    expect(ClientEventSchema.safeParse({ ...base, props: { label: "Maya Thompson" } }).success).toBe(false);
  });

  it("accepts a selection with kind, id, and closed props", () => {
    const ev = { ...base, name: "result_selected", query: "maya", resultKind: "patient", resultId: "pt_001", props: { position: 0, via: "enter" } };
    expect(ClientEventSchema.safeParse(ev).success).toBe(true);
    expect(ClientEventSchema.safeParse({ ...ev, resultId: "Maya Thompson" }).success).toBe(false);
  });

  it("caps batch size", () => {
    expect(EventBatchSchema.safeParse({ events: [] }).success).toBe(false);
    expect(EventBatchSchema.safeParse({ events: Array(51).fill(base) }).success).toBe(false);
    expect(EventBatchSchema.safeParse({ events: [base] }).success).toBe(true);
  });
});

describe("parseVariant", () => {
  it("accepts only known variants", () => {
    expect(parseVariant("blank")).toBe("blank");
    expect(parseVariant("suggest")).toBe("suggest");
    expect(parseVariant("other")).toBeNull();
    expect(parseVariant(null)).toBeNull();
  });
});
