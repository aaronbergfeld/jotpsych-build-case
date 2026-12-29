import { describe, expect, it } from "vitest";
import { hashGram, indexRows, normalize, queryGrams, trigrams } from "./blind-index";

const maya = { firstName: "Maya", lastName: "Thompson", preferredName: null, mrn: "4821307" };
const kate = { firstName: "Katherine", lastName: "O'Brien", preferredName: "Kate", mrn: "4821388" };

/** Share of the query's trigrams found in the target (what the ranker calls coverage). */
function coverage(query: string, target: string) {
  const q = trigrams(normalize(query), { prefixLast: true });
  const t = new Set(trigrams(normalize(target)));
  return q.filter((g) => t.has(g)).length / q.length;
}

describe("normalize", () => {
  it("folds case, accents, apostrophes, and punctuation", () => {
    expect(normalize("  José  O'Brien-Núñez ")).toBe("jose obrien nunez");
    expect(normalize("MRN: 48-21307")).toBe("mrn 48 21307");
    expect(normalize("")).toBe("");
  });
});

describe("trigrams", () => {
  it("pads tokens pg_trgm style", () => {
    expect(trigrams("ann")).toEqual(["  a", " an", "ann", "nn "]);
  });
  it("drops the trailing pad on a half-typed last token", () => {
    expect(trigrams("ann", { prefixLast: true })).toEqual(["  a", " an", "ann"]);
  });
});

describe("typo overlap", () => {
  it("one wrong letter keeps most of the overlap", () => {
    expect(coverage("maya thompsen", "maya thompson")).toBeGreaterThan(0.75);
  });
  it("one missing letter keeps most of the overlap", () => {
    expect(coverage("maya thompsn", "maya thompson")).toBeGreaterThan(0.75);
  });
  it("a misspelling overlaps the right name more than a different name", () => {
    expect(coverage("katherin obrien", "katherine obrien")).toBeGreaterThan(coverage("katherin obrien", "kathy brennan"));
  });
  it("a prefix fully overlaps the word it starts", () => {
    expect(coverage("thom", "maya thompson")).toBe(1);
  });
});

describe("keyed output", () => {
  it("stores no plaintext name, preferred name, or MRN", () => {
    const rows = indexRows("practice-a", kate);
    const blob = JSON.stringify(rows).toLowerCase();
    for (const s of ["kat", "kate", "obrien", "brien", "4821388", "821"]) expect(blob).not.toContain(s);
    expect(rows.every((r) => /^[A-Za-z0-9_-]{16}$/.test(r.gram))).toBe(true);
  });

  it("indexes name, preferred name (with last name), and MRN", () => {
    const fields = new Set(indexRows("practice-a", kate).map((r) => r.field));
    expect(fields).toEqual(new Set(["name", "preferred", "mrn"]));
    expect(new Set(indexRows("practice-a", maya).map((r) => r.field))).toEqual(new Set(["name", "mrn"]));
  });

  it("is deterministic within a practice and differs across practices", () => {
    expect(hashGram("practice-a", "tri", "may")).toBe(hashGram("practice-a", "tri", "may"));
    expect(hashGram("practice-a", "tri", "may")).not.toBe(hashGram("practice-b", "tri", "may"));
    expect(hashGram("practice-a", "tri", "may")).not.toBe(hashGram("practice-a", "word", "may"));
  });

  it("query grams hit the patient's stored grams", () => {
    const stored = new Set(indexRows("practice-a", maya).map((r) => r.gram));
    const q = queryGrams("practice-a", "Maya Thompsn");
    expect(q.grams.filter((g) => stored.has(g)).length).toBeGreaterThan(q.triCount * 0.75);
    const mrn = queryGrams("practice-a", "4821307");
    const fullMrn = indexRows("practice-a", maya).find((r) => r.field === "mrn" && r.kind === "full")!;
    expect(mrn.grams).toContain(fullMrn.gram);
  });

  it("empty query yields no grams", () => {
    expect(queryGrams("practice-a", "  ,, ")).toEqual({ grams: [], triCount: 0, tokenCount: 0 });
  });
});
