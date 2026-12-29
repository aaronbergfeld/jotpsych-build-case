import { beforeAll, describe, expect, it } from "vitest";

// search.ts imports the Neon client, which needs a URL at import time (never contacted here).
let mod: typeof import("./search");
let bi: typeof import("./blind-index");
let reg: typeof import("./registry");
beforeAll(async () => {
  process.env.DATABASE_URL ??= "postgres://test@127.0.0.1:1/none";
  mod = await import("./search");
  bi = await import("./blind-index");
  reg = await import("./registry");
});

function statement(query: string, tuning?: import("./search").SearchTuning) {
  return mod.searchStatement(
    { practiceId: "pr_x", clinicianId: "cl_x" },
    bi.queryGrams("pr_x", query),
    reg.registryQuery(query),
    tuning,
  );
}

describe("searchStatement", () => {
  it("references every parameter it sends, and no others (Postgres rejects untyped unused params)", () => {
    const st = statement("maya thompson");
    const used = new Set([...st.text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    expect([...used].sort((a, b) => a - b)).toEqual(st.values.map((_, i) => i + 1));
  });

  it("passes the tuning knobs as parameters, defaulting to SEARCH_TUNING", () => {
    const st = statement("maya");
    for (const v of Object.values(mod.SEARCH_TUNING)) expect(st.values).toContain(v);
    const custom = statement("maya", { probeDfCap: 7, probeMinGrams: 3, preLimit: 11 });
    expect(custom.values).toEqual(expect.arrayContaining([7, 3, 11]));
  });
});
