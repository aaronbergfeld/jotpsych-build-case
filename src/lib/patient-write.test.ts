import { beforeAll, describe, expect, it } from "vitest";
import type { SqlStatement } from "./search";

// Statement shape of patient writes, through the injectable query/tx functions (no DB).
let pw: typeof import("./patient-write");
let bi: typeof import("./blind-index");
let im: typeof import("./index-keys");
beforeAll(async () => {
  process.env.DATABASE_URL ??= "postgres://test@127.0.0.1:1/none";
  pw = await import("./patient-write");
  bi = await import("./blind-index");
  im = await import("./index-keys");
});

function fakes(pre: Record<string, unknown>, failFirst = false) {
  const txs: SqlStatement[][] = [];
  let calls = 0;
  return {
    txs,
    deps: {
      query: async () => [pre],
      tx: async (s: SqlStatement[]) => {
        calls++;
        if (failFirst && calls === 1) throw new Error("index_key_version_changed");
        txs.push(s);
        return s.map(() => []);
      },
    },
  };
}

describe("patient writes", () => {
  it("create: lock first, then the encrypted row, then index rows for current and current+1 in one transaction", async () => {
    const f = fakes({ cur: 3, nxt: null, mrn: "7300042" });
    const input = pw.PatientInput.parse({ firstName: "Ada", lastName: "Lovelace", dob: "1815-12-10" });
    const { mrn } = await pw.createPatient("pr_x", input, f.deps);
    expect(mrn).toBe("7300042");
    expect(f.txs).toHaveLength(1);
    const [lock, insert, grams] = f.txs[0];
    expect(lock.text).toContain("lock_index_versions");
    expect(lock.values[1]).toEqual([3, 4]);
    expect(insert.text).toContain("insert into patients");
    expect(JSON.stringify(insert.values)).not.toContain("Lovelace"); // encrypted
    const vs = grams.values[5] as number[];
    expect(new Set(vs)).toEqual(new Set([3, 4]));
    const g3 = (grams.values[4] as string[]).filter((_, i) => vs[i] === 3);
    const g4 = (grams.values[4] as string[]).filter((_, i) => vs[i] === 4);
    expect(g3.length).toBe(g4.length);
    expect(g3.some((g) => g4.includes(g))).toBe(false); // different keys, different hashes
  });

  it("rename: deletes every version's rows before inserting the new name's", async () => {
    const { encryptJson } = await import("./phi-crypto");
    const enc = encryptJson({ firstName: "Ada", lastName: "Byron", preferredName: null, mrn: "123", dob: "1815-12-10" });
    const f = fakes({ enc, cur: 1, nxt: 2 });
    const p = await pw.updatePatient("pr_x", "pt_a", pw.PatientInput.parse({ firstName: "Ada", lastName: "Lovelace", dob: "1815-12-10" }), f.deps);
    expect(p.mrn).toBe("123");
    const texts = f.txs[0].map((s) => s.text);
    expect(texts[0]).toContain("lock_index_versions");
    expect(texts[2]).toMatch(/delete from patient_grams where patient_id = \$1 and practice_id = \$2$/);
    expect(texts[3]).toContain("insert into patient_grams");
  });

  it("retries once when the practice's key version moved under it", async () => {
    const f = fakes({ cur: 1, nxt: null, mrn: "1" }, true);
    await pw.createPatient("pr_x", pw.PatientInput.parse({ firstName: "A", lastName: "B", dob: "2000-01-01" }), f.deps);
    expect(f.txs).toHaveLength(1);
  });

  it("rejects bad input", () => {
    expect(pw.PatientInput.safeParse({ firstName: "", lastName: "B", dob: "2000-01-01" }).success).toBe(false);
    expect(pw.PatientInput.safeParse({ firstName: "A", lastName: "B", dob: "01/02/2000" }).success).toBe(false);
  });
});

describe("versioned keys", () => {
  it("version 1 is the original key; later versions hash differently", () => {
    expect(bi.hashGram("pr_x", "tri", " ma")).toBe(bi.hashGram("pr_x", "tri", " ma", 96, 1));
    expect(bi.hashGram("pr_x", "tri", " ma", 96, 2)).not.toBe(bi.hashGram("pr_x", "tri", " ma", 96, 1));
  });

  it("search hashes the query under the hint and the next version, tagged per gram", () => {
    im.rememberKeyVersion("pr_v", 5);
    const q = im.versionedQueryGrams("pr_v", "maya", im.readVersions("pr_v"));
    expect(q.tried).toEqual([5, 6]);
    expect(q.grams.length).toBe(q.keyVersions.length);
    expect(q.triCount).toBe(bi.queryGrams("pr_v", "maya").triCount);
  });
});
