import { describe, expect, it } from "vitest";
import { rank, RANKER, strengthOf, type Candidate } from "./ranker";

const now = new Date("2026-12-29T15:00:00Z");

function patient(id: string, matches: Candidate["matches"], extra: Partial<Candidate> = {}): Candidate {
  return { kind: "patient", id, label: id, matches, ...extra };
}

describe("ranker order rules", () => {
  it("puts an exact match first even over a boosted, higher-overlap candidate", () => {
    const out = rank({
      queryTriCount: 8,
      queryTokenCount: 1,
      now,
      candidates: [
        patient("johnson-today", [{ field: "name", shared: 8, total: 9, words: 0 }], { todayAt: now.toISOString() }),
        patient("john-exact", [{ field: "name", shared: 5, total: 12, words: 1, full: true }]),
      ],
    });
    expect(out.top?.id).toBe("john-exact");
    expect(out.top?.exact).toBe(true);
  });

  it("exact MRN match ranks first", () => {
    const out = rank({
      queryTriCount: 9,
      queryTokenCount: 1,
      now,
      candidates: [
        patient("similar-mrn", [{ field: "mrn", shared: 7, total: 9 }], { todayAt: now.toISOString() }),
        patient("exact-mrn", [{ field: "mrn", shared: 9, total: 9, words: 1, full: true }]),
      ],
    });
    expect(out.groups[0].results.map((r) => r.id)).toEqual(["exact-mrn", "similar-mrn"]);
  });

  it("today's patient wins a tie", () => {
    const m = [{ field: "name", shared: 4, total: 10, words: 1 }];
    const out = rank({
      queryTriCount: 4,
      queryTokenCount: 1,
      now,
      candidates: [patient("a-other", m), patient("b-today", m, { todayAt: now.toISOString() })],
    });
    expect(out.groups[0].results.map((r) => r.id)).toEqual(["b-today", "a-other"]);
  });

  it("today, then recent, then the rest on equal text match", () => {
    const m = [{ field: "name", shared: 4, total: 10 }];
    const out = rank({
      queryTriCount: 4,
      queryTokenCount: 1,
      now,
      candidates: [
        patient("rest", m),
        patient("recent", m, { lastOpenedAt: new Date(now.getTime() - 3_600_000).toISOString() }),
        patient("today", m, { todayAt: now.toISOString() }),
      ],
    });
    expect(out.groups[0].results.map((r) => r.id)).toEqual(["today", "recent", "rest"]);
  });

  it("boosts do not beat a clearly better text match", () => {
    const out = rank({
      queryTriCount: 10,
      queryTokenCount: 2,
      now,
      candidates: [
        patient("weak-today", [{ field: "name", shared: 4, total: 12 }], { todayAt: now.toISOString() }),
        patient("strong-other", [{ field: "name", shared: 10, total: 12, words: 2 }]),
      ],
    });
    expect(out.top?.id).toBe("strong-other");
  });

  it("drops noise below the minimum coverage", () => {
    const out = rank({
      queryTriCount: 10,
      queryTokenCount: 2,
      now,
      candidates: [patient("noise", [{ field: "name", shared: 2, total: 10 }])],
    });
    expect(out.top).toBeNull();
    expect(out.groups).toEqual([]);
  });

  it("caps each group and groups by kind", () => {
    const cands: Candidate[] = Array.from({ length: 8 }, (_, i) =>
      patient(`p${i}`, [{ field: "name", shared: 4, total: 6 + i }]),
    );
    cands.push({ kind: "page", id: "pg", label: "Payer settings", matches: [{ field: "alias", shared: 4, total: 5 }] });
    const out = rank({ queryTriCount: 4, queryTokenCount: 1, now, candidates: cands, caps: { patient: 3 } });
    expect(out.groups.map((g) => [g.kind, g.results.length])).toEqual([
      ["page", 1],
      ["patient", 3],
    ]);
  });
});

describe("strength threshold", () => {
  it("a query under 3 letters/digits is never strong, even a lone full-coverage match (#13)", () => {
    const input = {
      queryTriCount: 3,
      queryTokenCount: 1,
      now,
      candidates: [patient("maya", [{ field: "name", shared: 3, total: 13 }])],
    };
    expect(rank({ ...input, queryChars: 2 }).strength).toBe("weak");
    expect(rank({ ...input, queryChars: RANKER.STRONG_MIN_QUERY_CHARS }).strength).toBe("strong");
    // Callers that don't pass queryChars keep the plain coverage/margin rule.
    expect(rank(input).strength).toBe("strong");
  });

  it("the rule's parameters can be overridden per call (threshold sweep)", () => {
    const top = { kind: "patient" as const, coverage: 0.7, exact: false, score: 0.8 };
    expect(strengthOf(top, null)).toBe("weak");
    expect(strengthOf(top, null, { minCoverage: 0.65 })).toBe("strong");
    expect(strengthOf(top, null, { minCoverage: 0.9, minCoverageByKind: { patient: 0.65 } })).toBe("strong");
    const runner = { kind: "patient" as const, coverage: 0.7, exact: false, score: 0.75 };
    expect(strengthOf(top, runner, { minCoverage: 0.65 })).toBe("weak");
    expect(strengthOf(top, runner, { minCoverage: 0.65, minMargin: 0.05 })).toBe("strong");
    const exactTop = { ...top, coverage: 1, exact: true };
    expect(strengthOf(exactTop, runner)).toBe("strong");
    expect(strengthOf(exactTop, { ...runner, score: 0.8 }, { exactRule: false })).toBe("weak");
  });

  it("a lone full-coverage match is strong", () => {
    const out = rank({
      queryTriCount: 11,
      queryTokenCount: 2,
      now,
      candidates: [patient("maya", [{ field: "name", shared: 11, total: 13, words: 1 }])],
    });
    expect(out.strength).toBe("strong");
  });

  it("partial coverage is weak", () => {
    const shared = Math.floor(10 * RANKER.STRONG_COVERAGE) - 1;
    const out = rank({
      queryTriCount: 10,
      queryTokenCount: 2,
      now,
      candidates: [patient("x", [{ field: "name", shared, total: 12 }])],
    });
    expect(out.strength).toBe("weak");
  });

  it("two equally good matches are weak (ambiguous)", () => {
    const m = [{ field: "name", shared: 4, total: 8, words: 1 }];
    const out = rank({ queryTriCount: 4, queryTokenCount: 1, now, candidates: [patient("a", m), patient("b", m)] });
    expect(out.strength).toBe("weak");
  });

  it("the only exact match is strong even with close runners-up", () => {
    const out = rank({
      queryTriCount: 5,
      queryTokenCount: 1,
      now,
      candidates: [
        patient("exact", [{ field: "name", shared: 5, total: 5, words: 1, full: true }]),
        patient("close", [{ field: "name", shared: 5, total: 6 }]),
      ],
    });
    expect(out.strength).toBe("strong");
  });

  it("no results is weak", () => {
    expect(rank({ queryTriCount: 3, queryTokenCount: 1, now, candidates: [] }).strength).toBe("weak");
  });
});

describe("per-kind coverage floor", () => {
  it("drops a page sharing only a word's first letters, but keeps a patient at the same coverage", () => {
    const m = [{ field: "alias", shared: 2, total: 8, words: 0 }];
    const out = rank({
      queryTriCount: 5,
      queryTokenCount: 1,
      now,
      candidates: [
        { kind: "page", id: "noise-page", label: "Noise", matches: m },
        { kind: "patient", id: "fuzzy-patient", label: "Fuzzy", matches: [{ ...m[0], field: "name" }] },
      ],
    });
    expect(out.groups.map((g) => g.kind)).toEqual(["patient"]);
  });

  it("keeps an exact alias match regardless of the floor", () => {
    const out = rank({
      queryTriCount: 4,
      queryTokenCount: 1,
      now,
      candidates: [{ kind: "page", id: "payer_settings", label: "Payer settings", matches: [{ field: "alias", shared: 4, total: 10, words: 1, full: true }] }],
    });
    expect(out.top?.id).toBe("payer_settings");
    expect(out.strength).toBe("strong");
  });
});
