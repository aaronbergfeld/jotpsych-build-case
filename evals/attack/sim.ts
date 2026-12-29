// Blind-index leakage: offline frequency-attack simulation (issue #11, ADR 0001).
// Fully in memory, synthetic data only: no DB, no real PHI. Builds a census-shaped synthetic
// practice, indexes it with the real indexRows(), and gives an attacker only what a dump of
// patient_grams (+ patients.gram_counts) shows: (patient_id, field, kind, hash) rows. The
// attacker knows public name-frequency statistics and the indexing scheme, but not the key.
// Then measures each mitigation as (attacker recovery) vs (golden-set search quality).
// Run: pnpm attack:sim [--n 20000] [--quick]   writes evals/results/attack-sim.json
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import {
  INDEX_FORMATS,
  hashGram,
  indexRows,
  normalize,
  queryGrams,
  trigrams,
  verifyMatches,
  gramCounts,
  type GramKind,
  type IndexConfig,
  type IndexedField,
  type PatientIdentity,
} from "../../src/lib/blind-index";
import { rank, type Candidate, type FieldMatch } from "../../src/lib/ranker";
import { SEED_PATIENTS } from "../../db/seed-people";
import { NICKNAMES, nameModel, rng, sampler, type NameModel, type NameStat } from "./names";

// A fresh random key per run: results can't depend on any real key.
process.env.BLIND_INDEX_KEY = randomBytes(32).toString("hex");

type NameClass = "common" | "uncommon" | "unlisted";
const CLASSES: NameClass[] = ["common", "uncommon", "unlisted"];
/** Listed rank ≤ this counts as a common name. */
const COMMON_RANK = 100;

interface SimPatient {
  id: string;
  identity: PatientIdentity;
  first: string;
  last: string;
  firstClass: NameClass;
  lastClass: NameClass;
}

// ---------------------------------------------------------------------------------------------
// Population

function cap(s: string) {
  return s[0].toUpperCase() + s.slice(1);
}

export function population(n: number, seed: number, model: NameModel, idPrefix = "sp"): SimPatient[] {
  const r = rng(seed);
  const pf = sampler(model.first, r);
  const pl = sampler(model.last, r);
  const draw = (stats: () => NameStat, unlistedMass: number, pool: string[]): [string, NameClass] => {
    if (r() < unlistedMass) return [pool[Math.floor(r() * pool.length)], "unlisted"];
    const s = stats();
    return [s.name, s.rank <= COMMON_RANK ? "common" : "uncommon"];
  };
  const out: SimPatient[] = [];
  for (let i = 0; i < n; i++) {
    const [first, firstClass] = draw(pf, model.firstUnlistedMass, model.firstUnlisted);
    const [last, lastClass] = draw(pl, model.lastUnlistedMass, model.lastUnlisted);
    const nick = NICKNAMES[first];
    const preferred = nick && r() < 0.35 ? cap(nick) : null;
    out.push({
      id: `${idPrefix}_${i}`,
      // MRNs are sequential, as most EHRs issue them.
      identity: { firstName: cap(first), lastName: cap(last), preferredName: preferred, mrn: String(1_000_000 + i) },
      first,
      last,
      firstClass,
      lastClass,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The dump: what an attacker with patient_grams (and patients.gram_counts) sees

interface DumpPatient {
  id: string;
  /** Hash ids (interned) per field and kind. */
  sets: Record<IndexedField, Record<GramKind, number[]>>;
  gramCounts: Partial<Record<IndexedField, number>>;
}

interface Dump {
  patients: DumpPatient[];
  /** Interned hash strings, for joins across practices. */
  hashes: string[];
  rows: number;
}

function emptySets(): Record<IndexedField, Record<GramKind, number[]>> {
  const k = () => ({ tri: [] as number[], word: [] as number[], full: [] as number[] });
  return { name: k(), preferred: k(), mrn: k() };
}

export function buildDump(scope: string, pop: SimPatient[], cfg: IndexConfig, seed = 7): Dump {
  const intern = new Map<string, number>();
  const hashes: string[] = [];
  const random = rng(seed);
  let rows = 0;
  const patients = pop.map((p) => {
    const ir = indexRows(scope, p.identity, cfg, { random });
    rows += ir.length;
    const sets = emptySets();
    for (const r of ir) {
      let id = intern.get(r.gram);
      if (id === undefined) {
        id = hashes.length;
        hashes.push(r.gram);
        intern.set(r.gram, id);
      }
      sets[r.field][r.kind].push(id);
    }
    return { id: p.id, sets, gramCounts: cfg.gramCounts ? gramCounts(ir) : {} };
  });
  return { patients, hashes, rows };
}

// ---------------------------------------------------------------------------------------------
// The attacker

interface Dict {
  names: string[];
  p: number[];
  tris: string[][];
  index: Map<string, number>;
}

function dict(stats: NameStat[]): Dict {
  return {
    names: stats.map((s) => s.name),
    p: stats.map((s) => s.p),
    tris: stats.map((s) => trigrams(s.name)),
    index: new Map(stats.map((s, i) => [s.name, i])),
  };
}

/** Plaintext trigrams of a "first last" name field, as indexRows cuts them. */
function nameTris(first: string, last: string): string[] {
  return trigrams(normalize(`${first} ${last}`));
}

/** Rank-align observed hash counts to expected plaintext counts: gram -> hash. */
function rankAlign(observed: Map<number, number>, expected: Map<string, number>, minCount = 1): Map<string, number> {
  const hs = [...observed.entries()].filter(([, c]) => c >= minCount).sort((a, b) => b[1] - a[1]);
  const gs = [...expected.entries()].sort((a, b) => b[1] - a[1]);
  const m = new Map<string, number>();
  for (let i = 0; i < Math.min(hs.length, gs.length); i++) m.set(gs[i][0], hs[i][0]);
  return m;
}

function invert(m: Map<string, number>): Map<number, string[]> {
  const inv = new Map<number, string[]>();
  for (const [g, h] of m) {
    const xs = inv.get(h);
    if (xs) xs.push(g);
    else inv.set(h, [g]);
  }
  return inv;
}

interface Guess {
  first: string | null;
  last: string | null;
}

interface AttackOpts {
  /** Hash kinds the attacker uses (it may ignore some to measure each kind's contribution). */
  kinds: GramKind[];
  /** Scheme knowledge: the padding multiple, so the length signal is read right. */
  padTo: number;
  /** Patient-level bootstrap rounds after the initial decode. */
  rounds: number;
  seed: number;
  /**
   * Known-plaintext attacker: knows gram -> hash for every dictionary gram (e.g. staff who can
   * create patients with chosen names and read the index, or a leaked key). With `names`,
   * only the grams of those (first, last) pairs are known: a chosen-plaintext attacker who
   * inserted that many patients, then bootstraps from there. Without, every dictionary gram
   * is known: an upper bound.
   */
  oracle?: { scope: string; cfg: IndexConfig; names?: [string, string][] };
  /** Debug only: true hash -> plaintext, to print decode accuracy (ATTACK_DEBUG=1). */
  truth?: { word: Map<number, string>; tri: Map<number, string> };
}

/**
 * Frequency attack on one practice's dump.
 *  1. Word signatures (if word hashes are present): the tri hashes present in every patient
 *     that holds a word hash are that word's trigrams, so each word hash's length is exact.
 *     Rank-align word-hash frequencies to public token frequencies within each length, label
 *     tri hashes by voting, re-assign words by trigram consistency, repeat.
 *  2. Otherwise rank-align tri-hash frequencies to trigram frequencies from public stats.
 *  3. Full-name hashes that repeat are rank-aligned to the most common name pairs.
 *  4. Reconstruct each patient's first and last name from decoded grams, the trigram count
 *     (name length) and any full-name hit; bootstrap gram -> hash from the co-occurrence of
 *     reconstructed names and observed hashes (many-to-one, so it also runs on truncated
 *     hashes), and repeat.
 */
export function attack(dump: Dump, model: NameModel, opts: AttackOpts): Guess[] {
  const N = dump.patients.length;
  const use = new Set(opts.kinds);
  const F = dict(model.first);
  const L = dict(model.last);
  const internIds = new Map(dump.hashes.map((h, i) => [h, i]));
  const truthWord = opts.truth?.word;
  const truthTri = opts.truth?.tri;

  // Observed hash counts (name field), per kind.
  const observed: Record<GramKind, Map<number, number>> = { tri: new Map(), word: new Map(), full: new Map() };
  for (const p of dump.patients) {
    for (const k of ["tri", "word", "full"] as GramKind[]) {
      for (const h of p.sets.name[k]) observed[k].set(h, (observed[k].get(h) ?? 0) + 1);
    }
  }

  let mTri = new Map<string, number>();
  let mWord = new Map<string, number>();
  let mFull = new Map<string, number>();
  const topPairs = (limit: number) => {
    const pairs: [string, number][] = [];
    F.names.slice(0, 200).forEach((f, i) => L.names.slice(0, 400).forEach((l, j) => pairs.push([`${f} ${l}`, F.p[i] * L.p[j]])));
    return pairs.sort((x, y) => y[1] - x[1]).slice(0, limit);
  };

  const fullOracle = !!opts.oracle && !opts.oracle.names;
  if (!fullOracle) {
    // Passive frequency analysis (the chosen-plaintext attacker starts here too).
    if (use.has("word")) [mWord, mTri] = wordSignatureAttack();
    if (use.has("tri") && !mTri.size) {
      // Expected trigram counts: an attacker-side sample drawn from the public lists.
      const r = rng(opts.seed);
      const sf = sampler(model.first, r);
      const sl = sampler(model.last, r);
      const expTri = new Map<string, number>();
      for (let i = 0; i < Math.max(N, 20000); i++) {
        for (const g of nameTris(sf().name, sl().name)) expTri.set(g, (expTri.get(g) ?? 0) + 1);
      }
      mTri = rankAlign(observed.tri, expTri);
    }
    if (use.has("full")) {
      const repeats = [...observed.full.values()].filter((c) => c >= 2).length;
      if (repeats) mFull = rankAlign(observed.full, new Map(topPairs(repeats * 2)), 2);
    }
  }
  if (opts.oracle) {
    // Known grams override whatever frequency analysis guessed for them.
    const { scope, cfg, names } = opts.oracle;
    const put = (m: Map<string, number>, kind: GramKind, gram: string) => {
      const id = internIds.get(hashGram(scope, kind, gram, cfg.bits));
      if (id === undefined) return;
      for (const [g, h] of m) if (h === id && cfg.bits >= 32) m.delete(g);
      m.set(gram, id);
    };
    if (names) {
      for (const [f, l] of names) {
        if (use.has("tri")) for (const g of nameTris(f, l)) put(mTri, "tri", g);
        if (use.has("word")) for (const t of [f, l]) put(mWord, "word", t);
        if (use.has("full")) put(mFull, "full", `${f} ${l}`);
      }
    } else {
      if (use.has("tri")) for (const d of [F, L]) for (const ts of d.tris) for (const g of ts) put(mTri, "tri", g);
      if (use.has("word")) for (const d of [F, L]) for (const n of d.names) put(mWord, "word", n);
      if (use.has("full")) for (const [pair] of topPairs(20000)) put(mFull, "full", pair);
    }
  }
  if (!use.has("tri")) mTri = new Map();

  function wordSignatureAttack(): [Map<string, number>, Map<string, number>] {
    // Patients per word hash.
    const holders = new Map<number, number[]>();
    dump.patients.forEach((p, i) => {
      for (const h of p.sets.name.word) (holders.get(h) ?? holders.set(h, []).get(h)!).push(i);
    });
    // Signature: tri hashes in every holder (intersect up to 40 holders). Needs ≥ 2 holders.
    const sig = new Map<number, number[]>();
    for (const [w, ps] of holders) {
      if (ps.length < 2) continue;
      let inter = new Set(dump.patients[ps[0]].sets.name.tri);
      for (const i of ps.slice(1, 40)) {
        const t = new Set(dump.patients[i].sets.name.tri);
        inter = new Set([...inter].filter((h) => t.has(h)));
      }
      if (inter.size) sig.set(w, [...inter]);
    }
    // Public tokens by trigram count (= length + 1), with frequency.
    const tokFreq = new Map<string, number>();
    F.names.forEach((n, i) => tokFreq.set(n, (tokFreq.get(n) ?? 0) + F.p[i]));
    L.names.forEach((n, i) => tokFreq.set(n, (tokFreq.get(n) ?? 0) + L.p[i]));
    const tokTris = new Map([...tokFreq.keys()].map((t) => [t, trigrams(t)]));
    const byLen = new Map<number, string[]>();
    for (const [t, ts] of tokTris) (byLen.get(ts.length) ?? byLen.set(ts.length, []).get(ts.length)!).push(t);
    for (const ts of byLen.values()) ts.sort((x, y) => tokFreq.get(y)! - tokFreq.get(x)!);

    // Init: rank-align within each signature length.
    let assign = new Map<number, string>();
    const sigByLen = new Map<number, number[]>();
    for (const [w, sg] of sig) (sigByLen.get(sg.length) ?? sigByLen.set(sg.length, []).get(sg.length)!).push(w);
    for (const [len, ws] of sigByLen) {
      const toks = byLen.get(len) ?? [];
      ws.sort((x, y) => holders.get(y)!.length - holders.get(x)!.length);
      ws.forEach((w, i) => i < toks.length && assign.set(w, toks[i]));
    }
    let triLabel = new Map<number, string>();
    for (let it = 0; it < 6; it++) {
      // Label tri hashes: for each tri hash, the trigram most over-represented (vs its base
      // rate) among the tokens currently assigned to the words whose signature holds it.
      const base = new Map<string, number>();
      for (const t of assign.values()) for (const g of tokTris.get(t)!) base.set(g, (base.get(g) ?? 0) + 1);
      const words = assign.size || 1;
      const votes = new Map<number, Map<string, number>>();
      const nWords = new Map<number, number>();
      for (const [w, t] of assign) {
        for (const h of sig.get(w)!) {
          nWords.set(h, (nWords.get(h) ?? 0) + 1);
          let v = votes.get(h);
          if (!v) votes.set(h, (v = new Map()));
          for (const g of tokTris.get(t)!) v.set(g, (v.get(g) ?? 0) + 1);
        }
      }
      triLabel = new Map();
      for (const [h, v] of votes) {
        const n = nWords.get(h)!;
        let bg = "";
        let bc = -Infinity;
        for (const [g, c] of v) {
          const sc = c / n - base.get(g)! / words;
          if (sc > bc) [bg, bc] = [g, sc];
        }
        triLabel.set(h, bg);
      }
      // Re-assign each word to the token of the same length whose trigrams best match the labels.
      const next = new Map<number, string>();
      for (const [w, sg] of sig) {
        const labels = new Set(sg.map((h) => triLabel.get(h)));
        const count = holders.get(w)!.length;
        let best = "";
        let bs = -Infinity;
        for (const len of [sg.length, sg.length + 1]) {
          for (const t of byLen.get(len) ?? []) {
            const tt = tokTris.get(t)!;
            let hit = 0;
            for (const g of tt) if (labels.has(g)) hit++;
            const s = hit / tt.length - 0.1 * Math.abs(Math.log(count / (N * tokFreq.get(t)!)));
            if (s > bs) [best, bs] = [t, s];
          }
        }
        if (best) next.set(w, best);
      }
      assign = next;
      if (process.env.ATTACK_DEBUG && truthWord) {
        let ok = 0;
        let okW = 0;
        let tot = 0;
        for (const [w, t] of assign) {
          tot += holders.get(w)!.length;
          if (truthWord.get(w) === t) {
            ok++;
            okW += holders.get(w)!.length;
          }
        }
        let lab = 0;
        for (const [h, g] of triLabel) if (truthTri?.get(h) === g) lab++;
        console.log(`  it ${it}: words ${ok}/${assign.size} (weighted ${(okW / tot).toFixed(2)}), tri labels ${lab}/${triLabel.size}`);
      }
    }
    const words = new Map<string, number>();
    for (const [w, t] of assign) if (!words.has(t) || holders.get(w)!.length > holders.get(words.get(t)!)!.length) words.set(t, w);
    const tris = new Map<string, number>();
    for (const [h, g] of triLabel) if (g) tris.set(g, h);
    return [words, tris];
  }

  // Name lookup tables by gram (dictionary index lists).
  const triToNames = (d: Dict) => {
    const m = new Map<string, number[]>();
    d.tris.forEach((ts, i) => ts.forEach((g) => (m.get(g) ?? m.set(g, []).get(g)!).push(i)));
    return m;
  };
  const fTriIdx = triToNames(F);
  const lTriIdx = triToNames(L);
  const fHits = new Float64Array(F.names.length);
  const lHits = new Float64Array(L.names.length);
  const fLogP = F.p.map(Math.log);
  const lLogP = L.p.map(Math.log);

  let guesses: Guess[] = [];
  for (let round = 0; round <= (fullOracle ? 0 : opts.rounds); round++) {
    // hash -> dictionary indices whose trigrams map to it.
    const hashTo = (m: Map<string, number>, idx: Map<string, number[]>) => {
      const out = new Map<number, number[]>();
      for (const [g, h] of m) for (const i of idx.get(g) ?? []) (out.get(h) ?? out.set(h, []).get(h)!).push(i);
      return out;
    };
    const hF = hashTo(mTri, fTriIdx);
    const hL = hashTo(mTri, lTriIdx);
    const wordInv = invert(mWord);
    const fullInv = invert(mFull);
    guesses = dump.patients.map((p) => {
      const S = p.sets.name;
      const fTouched: number[] = [];
      const lTouched: number[] = [];
      const bump = (arr: Float64Array, touched: number[], i: number, v: number) => {
        if (arr[i] === 0) touched.push(i);
        arr[i] += v;
      };
      for (const h of S.tri) {
        for (const i of hF.get(h) ?? []) bump(fHits, fTouched, i, 1 / F.tris[i].length);
        for (const i of hL.get(h) ?? []) bump(lHits, lTouched, i, 1 / L.tris[i].length);
      }
      for (const h of S.word) {
        for (const t of wordInv.get(h) ?? []) {
          const fi = F.index.get(t);
          const li = L.index.get(t);
          if (fi !== undefined) bump(fHits, fTouched, fi, 1);
          if (li !== undefined) bump(lHits, lTouched, li, 1);
        }
      }
      const top = (arr: Float64Array, touched: number[], logP: number[]) =>
        touched
          .map((i) => [i, Math.min(arr[i], 2) + 0.02 * logP[i]] as [number, number])
          .sort((x, y) => y[1] - x[1])
          .slice(0, 4);
      const fTop = top(fHits, fTouched, fLogP);
      const lTop = top(lHits, lTouched, lLogP);
      const fullPairs: [number, number][] = [];
      for (const h of S.full) {
        for (const name of fullInv.get(h) ?? []) {
          const [f, l] = name.split(" ");
          const fi = F.index.get(f);
          const li = L.index.get(l);
          if (fi !== undefined && li !== undefined) fullPairs.push([fi, li]);
        }
      }
      const observedTri = S.tri.length;
      let best: [number, number] | null = null;
      let bestScore = -Infinity;
      const consider = (fi: number, li: number, bonus: number) => {
        let sc = Math.min(fHits[fi], 2) + Math.min(lHits[li], 2) + bonus + 0.02 * (fLogP[fi] + lLogP[li]);
        if (use.has("tri") && observedTri) {
          const n = new Set([...F.tris[fi], ...L.tris[li]]).size;
          const expected = opts.padTo > 0 ? Math.ceil(n / opts.padTo) * opts.padTo : n;
          sc -= 0.15 * Math.abs(expected - observedTri);
        }
        if (sc > bestScore) [bestScore, best] = [sc, [fi, li]];
      };
      for (const [fi] of fTop) for (const [li] of lTop) consider(fi, li, 0);
      for (const [fi, li] of fullPairs) consider(fi, li, 2);
      const g: Guess = best
        ? { first: F.names[(best as [number, number])[0]], last: L.names[(best as [number, number])[1]] }
        : { first: fTop[0] ? F.names[fTop[0][0]] : null, last: lTop[0] ? L.names[lTop[0][0]] : null };
      for (const i of fTouched) fHits[i] = 0;
      for (const i of lTouched) lHits[i] = 0;
      return g;
    });

    if (round === opts.rounds || fullOracle) break;
    // Bootstrap: learn gram -> hash from (reconstructed gram, observed hash) co-occurrence.
    const learn = (kind: GramKind, gramsOf: (g: Guess) => string[], prev: Map<string, number>) => {
      const co = new Map<string, Map<number, number>>();
      const ng = new Map<string, number>();
      dump.patients.forEach((p, i) => {
        const g = guesses[i];
        if (!g.first || !g.last) return;
        const hs = p.sets.name[kind];
        for (const gram of gramsOf(g)) {
          ng.set(gram, (ng.get(gram) ?? 0) + 1);
          let row = co.get(gram);
          if (!row) co.set(gram, (row = new Map()));
          for (const h of hs) row.set(h, (row.get(h) ?? 0) + 1);
        }
      });
      const next = new Map(prev);
      for (const [gram, row] of co) {
        let bh = -1;
        let bc = 0;
        for (const [h, c] of row) if (c > bc) [bh, bc] = [h, c];
        if (bc >= 2 && bc >= 0.5 * ng.get(gram)!) next.set(gram, bh);
      }
      return next;
    };
    if (use.has("tri")) mTri = learn("tri", (g) => nameTris(g.first!, g.last!), mTri);
    if (use.has("word")) mWord = learn("word", (g) => [g.first!, g.last!], mWord);
    if (use.has("full")) mFull = learn("full", (g) => [`${g.first} ${g.last}`], mFull);
  }
  return guesses;
}

// ---------------------------------------------------------------------------------------------
// Scoring the attack

interface Rate {
  n: number;
  pct: number;
}
export interface Recovery {
  surname: Record<"all" | NameClass, Rate>;
  first: Record<"all" | NameClass, Rate>;
  full: Rate;
}

function rate(xs: boolean[]): Rate {
  return { n: xs.length, pct: xs.length ? round1((100 * xs.filter(Boolean).length) / xs.length) : 0 };
}

export function score(pop: SimPatient[], guesses: Guess[]): Recovery {
  const lastOk = pop.map((p, i) => guesses[i].last === p.last);
  const firstOk = pop.map((p, i) => guesses[i].first === p.first);
  const by = (ok: boolean[], cls: (p: SimPatient) => NameClass) =>
    Object.fromEntries([
      ["all", rate(ok)],
      ...CLASSES.map((c) => [c, rate(ok.filter((_, i) => cls(pop[i]) === c))]),
    ]) as Record<"all" | NameClass, Rate>;
  return {
    surname: by(lastOk, (p) => p.lastClass),
    first: by(firstOk, (p) => p.firstClass),
    full: rate(pop.map((_, i) => lastOk[i] && firstOk[i])),
  };
}

// ---------------------------------------------------------------------------------------------
// Search quality under a config (in process; mirrors search.ts: SQL hit counts, candidate
// order and limit, then decrypt + re-verify, then the real ranker)

const CANDIDATE_LIMIT = 50;

interface SimIndex {
  postings: Map<string, { pid: string; field: IndexedField; kind: GramKind }[]>;
  patients: Map<string, { identity: PatientIdentity; gramCounts: Partial<Record<IndexedField, number>> }>;
}

function buildIndex(scope: string, people: { id: string; identity: PatientIdentity }[], cfg: IndexConfig): SimIndex {
  const random = rng(99);
  const postings: SimIndex["postings"] = new Map();
  const patients: SimIndex["patients"] = new Map();
  for (const p of people) {
    const rows = indexRows(scope, p.identity, cfg, { random });
    patients.set(p.id, { identity: p.identity, gramCounts: gramCounts(rows) });
    for (const r of rows) {
      const list = postings.get(r.gram);
      const post = { pid: p.id, field: r.field, kind: r.kind };
      if (list) list.push(post);
      else postings.set(r.gram, [post]);
    }
  }
  return { postings, patients };
}

interface SimSearch {
  ids: string[];
  /** Patients with any index hit (what the SQL `hits` CTE groups). */
  candidates: number;
  /** Posting rows the SQL join touches. */
  rowsScanned: number;
  /** Candidates in the top-50 that re-verification drops (no real overlap). */
  falsePositives: number;
  /** Was this patient id among the top-50 candidates handed to decryption? */
  inCandidates: (id: string) => boolean;
}

function searchSim(scope: string, idx: SimIndex, cfg: IndexConfig, query: string, verify: boolean): SimSearch {
  const q = queryGrams(scope, query, cfg);
  const hits = new Map<string, Map<IndexedField, { shared: number; words: number; full: boolean }>>();
  let rowsScanned = 0;
  for (const g of q.grams) {
    for (const post of idx.postings.get(g) ?? []) {
      rowsScanned++;
      let fields = hits.get(post.pid);
      if (!fields) hits.set(post.pid, (fields = new Map()));
      const f = fields.get(post.field) ?? { shared: 0, words: 0, full: false };
      if (post.kind === "tri") f.shared++;
      else if (post.kind === "word") f.words++;
      else f.full = true;
      fields.set(post.field, f);
    }
  }
  const ordered = [...hits.entries()]
    .map(([pid, fields]) => {
      const fs = [...fields.values()];
      return { pid, fields, anyFull: fs.some((f) => f.full), maxShared: Math.max(...fs.map((f) => f.shared)) };
    })
    .sort((a, b) => Number(b.anyFull) - Number(a.anyFull) || b.maxShared - a.maxShared || a.pid.localeCompare(b.pid))
    .slice(0, CANDIDATE_LIMIT);
  let falsePositives = 0;
  const candidates: Candidate[] = [];
  for (const c of ordered) {
    const pat = idx.patients.get(c.pid)!;
    let matches: FieldMatch[];
    if (verify) {
      matches = verifyMatches(pat.identity, query);
      if (!matches.length) {
        falsePositives++;
        continue;
      }
    } else {
      matches = [...c.fields.entries()].map(([field, f]) => ({
        field,
        shared: f.shared,
        total: pat.gramCounts[field] ?? f.shared,
        words: f.words,
        full: f.full,
      }));
    }
    candidates.push({ kind: "patient", id: c.pid, label: `${pat.identity.firstName} ${pat.identity.lastName}`, matches });
  }
  const ranked = rank({ queryTriCount: q.triCount, queryTokenCount: q.tokenCount, candidates, caps: { patient: 5 } });
  const ids = ranked.groups.flatMap((g) => g.results.map((r) => r.id));
  const set = new Set(ordered.map((o) => o.pid));
  return { ids, candidates: hits.size, rowsScanned, falsePositives, inCandidates: (id) => set.has(id) };
}

interface GoldenQuery {
  q: string;
  expect: string;
  alsoAccept?: string[];
  kind: string;
  category: string;
}

export interface Quality {
  n: number;
  top1: number;
  top3: number;
  /** Background practice (golden 40 + synthetic): */
  bg: {
    n: number;
    top1: number;
    retainedInTop50: number;
    meanCandidates: number;
    meanRowsScanned: number;
    meanFalsePositivesInTop50: number;
  };
}

function quality(cfg: IndexConfig, golden: GoldenQuery[], background: SimPatient[], verify: boolean): Quality {
  const scope = "pr_lakeside";
  const small = buildIndex(scope, SEED_PATIENTS, cfg);
  const big = buildIndex(scope, [...SEED_PATIENTS, ...background], cfg);
  let top1 = 0;
  let top3 = 0;
  let bgTop1 = 0;
  let retained = 0;
  let cands = 0;
  let rows = 0;
  let fps = 0;
  for (const g of golden) {
    const ok = new Set([g.expect, ...(g.alsoAccept ?? [])]);
    const s = searchSim(scope, small, cfg, g.q, verify);
    const at = s.ids.findIndex((id) => ok.has(id));
    if (at === 0) top1++;
    if (at >= 0 && at < 3) top3++;
    const b = searchSim(scope, big, cfg, g.q, verify);
    if (ok.has(b.ids[0])) bgTop1++;
    if ([...ok].some((id) => b.inCandidates(id))) retained++;
    cands += b.candidates;
    rows += b.rowsScanned;
    fps += b.falsePositives;
  }
  const n = golden.length;
  return {
    n,
    top1,
    top3,
    bg: {
      n: background.length + SEED_PATIENTS.length,
      top1: bgTop1,
      retainedInTop50: retained,
      meanCandidates: Math.round(cands / n),
      meanRowsScanned: Math.round(rows / n),
      meanFalsePositivesInTop50: round1(fps / n),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Cross-practice: what per-practice keys stop

interface CrossPractice {
  practiceA: number;
  practiceB: number;
  sharedPeople: number;
  perPracticeKeys: { bFullHashesFoundInA: number; triVocabularyOverlap: number };
  globalKey: { bFullHashesFoundInA: number; sharedPeopleLinked: number; triVocabularyOverlap: number };
}

function crossPractice(model: NameModel, nA: number, nB: number, shared: number): CrossPractice {
  const a = population(nA, 501, model, "a");
  const bOwn = population(nB - shared, 502, model, "b");
  // The same people (same name) are patients at both practices.
  const b = [...a.slice(0, shared).map((p, i) => ({ ...p, id: `b_shared_${i}` })), ...bOwn];
  const cfg = INDEX_FORMATS.v1;
  const run = (scopeA: string, scopeB: string) => {
    const dA = buildDump(scopeA, a, cfg);
    const dB = buildDump(scopeB, b, cfg);
    const fullA = new Set(dA.patients.flatMap((p) => p.sets.name.full.map((h) => dA.hashes[h])));
    const fullB = dB.patients.map((p) => p.sets.name.full.map((h) => dB.hashes[h])[0]);
    const triA = new Set(dA.patients.flatMap((p) => p.sets.name.tri.map((h) => dA.hashes[h])));
    const triB = new Set(dB.patients.flatMap((p) => p.sets.name.tri.map((h) => dB.hashes[h])));
    const inter = [...triB].filter((h) => triA.has(h)).length;
    const found = fullB.filter((h) => fullA.has(h)).length;
    const linked = fullB.slice(0, shared).filter((h) => fullA.has(h)).length;
    return {
      bFullHashesFoundInA: round1((100 * found) / b.length),
      sharedPeopleLinked: round1((100 * linked) / shared),
      triVocabularyOverlap: round1((100 * inter) / (triA.size + triB.size - inter)),
    };
  };
  const per = run("pr_A", "pr_B");
  const glob = run("global", "global");
  return {
    practiceA: nA,
    practiceB: nB,
    sharedPeople: shared,
    perPracticeKeys: { bFullHashesFoundInA: per.bFullHashesFoundInA, triVocabularyOverlap: per.triVocabularyOverlap },
    globalKey: glob,
  };
}

// ---------------------------------------------------------------------------------------------

function round1(n: number) {
  return Math.round(n * 10) / 10;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

interface Mitigation {
  key: string;
  label: string;
  cfg: IndexConfig;
}

export const MITIGATIONS: Mitigation[] = [
  { key: "v1", label: "baseline v1: tri+word+full, 96-bit", cfg: INDEX_FORMATS.v1 },
  { key: "no_full", label: "(a) drop full", cfg: { ...INDEX_FORMATS.v1, kinds: ["tri", "word"] } },
  { key: "tri_only", label: "(a) drop full+word (= v2)", cfg: { ...INDEX_FORMATS.v1, kinds: ["tri"], gramCounts: false } },
  { key: "all_16", label: "(b) all kinds, 16-bit", cfg: { ...INDEX_FORMATS.v1, bits: 16 } },
  { key: "tri_12", label: "(d) tri only, 12-bit", cfg: { ...INDEX_FORMATS.v1, kinds: ["tri"], bits: 12, gramCounts: false } },
  { key: "tri_8", label: "(d) tri only, 8-bit", cfg: { ...INDEX_FORMATS.v1, kinds: ["tri"], bits: 8, gramCounts: false } },
  { key: "pad8", label: "(c) v1 + pad tri rows to x8", cfg: { ...INDEX_FORMATS.v1, padTo: 8 } },
  { key: "tri_pad8", label: "(d) tri only, pad x8", cfg: { ...INDEX_FORMATS.v1, kinds: ["tri"], padTo: 8, gramCounts: false } },
  { key: "tri_12_pad8", label: "(d) tri only, 12-bit, pad x8", cfg: { ...INDEX_FORMATS.v1, kinds: ["tri"], bits: 12, padTo: 8, gramCounts: false } },
];

type Attacker = "passive" | "chosen25" | "oracle";
const ATTACKERS: Record<Attacker, string> = {
  passive: "passive: dump + public name stats only",
  chosen25: "chosen-plaintext: also inserted 25 patients with common names, then bootstraps",
  oracle: "known map: gram -> hash for every dictionary gram (leaked key, or mass insertion)",
};

async function main() {
  const t0 = performance.now();
  const N = Number(arg("n") ?? 20000);
  const quick = process.argv.includes("--quick");
  const rounds = Number(arg("rounds") ?? 2);
  const model = nameModel();
  const here = dirname(fileURLToPath(import.meta.url));
  const golden = (JSON.parse(readFileSync(resolve(here, "../search-golden.json"), "utf8")).queries as GoldenQuery[]).filter(
    (g) => g.kind === "patient",
  );
  const pop = population(N, 1, model);
  const log = (s: string) => console.log(`[${((performance.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${s}`);
  const fmt = (r: Recovery) =>
    `surname ${r.surname.all.pct}% (common ${r.surname.common.pct} / uncommon ${r.surname.uncommon.pct})  ` +
    `first ${r.first.all.pct}% (common ${r.first.common.pct} / uncommon ${r.first.uncommon.pct})  full ${r.full.pct}%`;
  // The chosen-plaintext attacker inserts 25 patients with common names (top-100 lists).
  const cr = rng(77);
  const cf = sampler(model.first.slice(0, 100), cr);
  const cl = sampler(model.last.slice(0, 100), cr);
  const chosen: [string, string][] = Array.from({ length: 25 }, () => [cf().name, cl().name]);
  const run = (dump: Dump, people: SimPatient[], scope: string, cfg: IndexConfig, who: Attacker, kinds = [...cfg.kinds]) =>
    score(
      people,
      attack(dump, model, {
        kinds,
        padTo: cfg.padTo,
        rounds,
        seed: 5,
        oracle: who === "passive" ? undefined : { scope, cfg, names: who === "chosen25" ? chosen : undefined },
      }),
    );

  log(`one practice of ${N} synthetic patients, census-shaped names (unlisted: ${round1(100 * model.firstUnlistedMass)}% of first names, ${round1(100 * model.lastUnlistedMass)}% of surnames)`);
  for (const [k, v] of Object.entries(ATTACKERS)) log(`attacker ${k}: ${v}`);

  // 1. Baseline, per attacker, and by the hash kinds the attacker uses.
  const baseDump = buildDump("pr_sim", pop, INDEX_FORMATS.v1);
  const byKind: Record<string, Partial<Record<Attacker, Recovery>>> = {};
  const kindSets: [string, GramKind[]][] = [
    ["full only", ["full"]],
    ["word only", ["word"]],
    ["tri only", ["tri"]],
    ["all (tri+word+full)", ["tri", "word", "full"]],
  ];
  for (const [label, kinds] of kindSets) {
    byKind[label] = {};
    for (const who of ["passive", "chosen25"] as Attacker[]) {
      byKind[label][who] = run(baseDump, pop, "pr_sim", INDEX_FORMATS.v1, who, kinds);
      log(`baseline, ${who.padEnd(8)} uses ${label.padEnd(20)} ${fmt(byKind[label][who]!)}`);
    }
  }

  // 2. Practice size: per-practice keys make each practice its own frequency population.
  const sizes: Record<string, Partial<Record<Attacker, Recovery>>> = {};
  for (const n of quick ? [1000, 5000] : [500, 2000, 5000, N]) {
    const p = n === N ? pop : population(n, 3, model);
    const d = n === N ? baseDump : buildDump("pr_size", p, INDEX_FORMATS.v1);
    const scope = n === N ? "pr_sim" : "pr_size";
    sizes[n] = {
      passive: n === N ? byKind["all (tri+word+full)"].passive : run(d, p, scope, INDEX_FORMATS.v1, "passive"),
      chosen25: n === N ? byKind["all (tri+word+full)"].chosen25 : run(d, p, scope, INDEX_FORMATS.v1, "chosen25"),
    };
    log(`practice size ${String(n).padStart(6)}: passive ${fmt(sizes[n].passive!)} | chosen25 ${fmt(sizes[n].chosen25!)}`);
  }

  // 3. Cross-practice joins.
  const cross = crossPractice(model, quick ? 4000 : 10000, quick ? 2000 : 4000, quick ? 500 : 1000);
  log(`cross-practice: ${JSON.stringify(cross)}`);

  // 4. Mitigations: leak vs search quality.
  const background = population(quick ? 5000 : N, 9, model, "bg");
  const unverified = quality(INDEX_FORMATS.v1, golden, background, false);
  log(`v1 scored from index counts (search.ts before this change): golden top-1 ${unverified.top1}/${unverified.n}, top-3 ${unverified.top3}/${unverified.n}`);
  const mitigations = [];
  for (const m of MITIGATIONS) {
    const dump = m.key === "v1" ? baseDump : buildDump("pr_sim", pop, m.cfg);
    const leak: Partial<Record<Attacker, Recovery>> = {};
    for (const who of Object.keys(ATTACKERS) as Attacker[]) leak[who] = run(dump, pop, "pr_sim", m.cfg, who);
    const q = quality(m.cfg, golden, background, true);
    mitigations.push({ key: m.key, label: m.label, cfg: m.cfg, rowsPerPatient: round1(dump.rows / N), leak, quality: q });
    log(
      `${m.label.padEnd(34)} passive ${leak.passive!.surname.all.pct}/${leak.passive!.first.all.pct}/${leak.passive!.full.pct}  ` +
        `chosen25 ${leak.chosen25!.surname.all.pct}/${leak.chosen25!.first.all.pct}/${leak.chosen25!.full.pct}  ` +
        `oracle ${leak.oracle!.surname.all.pct}/${leak.oracle!.first.all.pct}/${leak.oracle!.full.pct} (surname/first/full %) | ` +
        `golden top-1 ${q.top1}/${q.n} top-3 ${q.top3}/${q.n}; in ${q.bg.n}: top-1 ${q.bg.top1}/${q.n}, kept-in-50 ${q.bg.retainedInTop50}/${q.n}, ` +
        `candidates ${q.bg.meanCandidates}, rows ${q.bg.meanRowsScanned}, false-pos in top-50 ${q.bg.meanFalsePositivesInTop50}`,
    );
  }

  const report = {
    at: new Date().toISOString(),
    population: N,
    rounds,
    attackers: ATTACKERS,
    model: {
      listedFirstNames: model.first.length,
      listedSurnames: model.last.length,
      firstUnlistedPct: round1(100 * model.firstUnlistedMass),
      surnameUnlistedPct: round1(100 * model.lastUnlistedMass),
      commonRank: COMMON_RANK,
    },
    baselineByKind: byKind,
    byPracticeSize: sizes,
    crossPractice: cross,
    v1ScoredFromIndexCounts: unverified,
    mitigations,
    seconds: round1((performance.now() - t0) / 1000),
  };
  const out = resolve(here, `../results/attack-sim${quick ? "-quick" : ""}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
  log(`wrote ${out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
