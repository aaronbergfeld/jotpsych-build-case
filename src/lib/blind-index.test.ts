import { describe, expect, it } from "vitest";
import { afterEach, vi } from "vitest";
import {
  INDEX_FORMATS,
  activeIndexConfig,
  gramCounts,
  hashGram,
  indexRows,
  normalize,
  queryGrams,
  trigrams,
  truncateDigest,
  verifyMatches,
  type IndexConfig,
  type PatientIdentity,
} from "./blind-index";
import { rng } from "../../evals/attack/names";

const V1 = INDEX_FORMATS.v1;
const V2 = INDEX_FORMATS.v2;

const maya: PatientIdentity = { firstName: "Maya", lastName: "Thompson", preferredName: null, mrn: "4821307" };
const kate: PatientIdentity = { firstName: "Katherine", lastName: "O'Brien", preferredName: "Kate", mrn: "4821388" };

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
    for (const cfg of [V1, V2]) {
      const stored = new Set(indexRows("practice-a", maya, cfg).map((r) => r.gram));
      const q = queryGrams("practice-a", "Maya Thompsn", cfg);
      expect(q.grams.filter((g) => stored.has(g)).length).toBeGreaterThan(q.triCount * 0.75);
    }
    const mrn = queryGrams("practice-a", "4821307", V1);
    const fullMrn = indexRows("practice-a", maya, V1).find((r) => r.field === "mrn" && r.kind === "full")!;
    expect(mrn.grams).toContain(fullMrn.gram);
  });

  it("empty query yields no grams", () => {
    expect(queryGrams("practice-a", "  ,, ")).toEqual({ grams: [], triCount: 0, tokenCount: 0 });
  });
});

describe("index formats", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("defaults to v2 and BLIND_INDEX_FORMAT=v1 selects v1", () => {
    vi.stubEnv("BLIND_INDEX_FORMAT", "");
    expect(activeIndexConfig()).toEqual(V2);
    vi.stubEnv("BLIND_INDEX_FORMAT", "v1");
    expect(activeIndexConfig()).toEqual(V1);
    vi.stubEnv("BLIND_INDEX_FORMAT", "nonsense");
    expect(activeIndexConfig()).toEqual(V2);
  });

  it("v1 rows are unchanged: tri + word + full, 96-bit, with gram counts", () => {
    const rows = indexRows("practice-a", kate, V1);
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(["tri", "word", "full"]));
    expect(rows.find((r) => r.field === "name" && r.kind === "full")!.gram).toBe(
      hashGram("practice-a", "full", "katherine obrien"),
    );
    expect(gramCounts(rows)).toEqual({ name: trigrams("katherine obrien").length, preferred: trigrams("kate obrien").length, mrn: 8 });
  });

  it("v2 writes and queries trigram hashes only (no exact-token or exact-name hashes)", () => {
    const rows = indexRows("practice-a", kate, V2);
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(["tri"]));
    const v1Tri = indexRows("practice-a", kate, V1).filter((r) => r.kind === "tri");
    expect(rows).toEqual(v1Tri);
    const q = queryGrams("practice-a", "kate obrien", V2);
    expect(q.grams).not.toContain(hashGram("practice-a", "full", "kate obrien"));
    expect(q.grams).not.toContain(hashGram("practice-a", "word", "kate"));
    expect(q.grams.length).toBe(q.triCount);
  });

  it("truncates hashes to the requested bits", () => {
    const d = Buffer.from("ffffffffffffffffffffffffffffffff", "hex");
    expect(Buffer.from(truncateDigest(d, 12), "base64url")).toEqual(Buffer.from([0xff, 0xf0]));
    expect(Buffer.from(truncateDigest(d, 8), "base64url")).toEqual(Buffer.from([0xff]));
    expect(truncateDigest(d, 96)).toHaveLength(16);
    expect(hashGram("practice-a", "tri", "may", 96)).toBe(hashGram("practice-a", "tri", "may"));
    expect(hashGram("practice-a", "tri", "may", 12)).toHaveLength(3); // 2 bytes, base64url
  });

  it("keeps rows unique per (field, gram) when truncated grams collide", () => {
    const cfg: IndexConfig = { ...V2, bits: 4 };
    const rows = indexRows("practice-a", kate, cfg);
    const keys = rows.map((r) => `${r.field}|${r.gram}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(rows.filter((r) => r.field === "name").length).toBeLessThanOrEqual(16);
  });

  it("pads each field's trigram rows to a multiple of padTo with dummies", () => {
    const cfg: IndexConfig = { ...V2, padTo: 8 };
    const rows = indexRows("practice-a", kate, cfg, { random: rng(1) });
    for (const field of ["name", "preferred", "mrn"] as const) {
      const n = rows.filter((r) => r.field === field).length;
      expect(n % 8).toBe(0);
      expect(n).toBeGreaterThanOrEqual(indexRows("practice-a", kate, V2).filter((r) => r.field === field).length);
    }
    // Deterministic with a seeded source, random without one.
    expect(indexRows("practice-a", kate, cfg, { random: rng(1) })).toEqual(rows);
  });
});

describe("verifyMatches", () => {
  /** What the v1 SQL computes from 96-bit hashes, per field. */
  function v1Counts(p: PatientIdentity, query: string) {
    const rows = indexRows("practice-a", p, V1);
    const q = new Set(queryGrams("practice-a", query, V1).grams);
    const counts = gramCounts(rows);
    const out = new Map<string, { shared: number; words: number; full: boolean; total: number }>();
    for (const r of rows) {
      if (!q.has(r.gram)) continue;
      const m = out.get(r.field) ?? { shared: 0, words: 0, full: false, total: counts[r.field] ?? 0 };
      if (r.kind === "tri") m.shared++;
      else if (r.kind === "word") m.words++;
      else m.full = true;
      out.set(r.field, m);
    }
    return Object.fromEntries(out);
  }

  it("re-scores from plaintext exactly as the v1 index counts did", () => {
    const people = [maya, kate, { firstName: "Alejandro", lastName: "Gutiérrez", preferredName: "Alex", mrn: "4821959" }];
    const queries = ["maya", "maya thompsn", "kate obrien", "katherine obrian", "obrien", "alex gutierrez", "4821307", "48213", "thom", "zzz"];
    for (const p of people) {
      for (const query of queries) {
        const got = Object.fromEntries(verifyMatches(p, query).map(({ field, ...m }) => [field, m]));
        expect(got, `${p.firstName} / ${query}`).toEqual(v1Counts(p, query));
      }
    }
  });

  it("drops a candidate with no real overlap (a truncated-hash false positive)", () => {
    expect(verifyMatches(maya, "zzqx")).toEqual([]);
    expect(verifyMatches(maya, "")).toEqual([]);
  });
});
