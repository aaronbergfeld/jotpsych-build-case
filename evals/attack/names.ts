// Public name-frequency statistics for the blind-index attack simulation (evals/attack/sim.ts).
// Synthetic, census-shaped: a hand-curated head of common US first names and surnames (order
// roughly follows public frequency rankings; these are names, not anyone's records), extended
// with generated pronounceable names so the list has a realistic long tail. Weights are Zipf:
// p(rank) ∝ rank^-s, scaled so rank 1 matches the census share of the most common name.
// An "unlisted" pool models people whose name is in no public list (they exist in the
// population but the attacker's dictionary doesn't have them).

export const FIRST_HEAD = `james mary michael patricia robert jennifer john linda david elizabeth william barbara
richard susan joseph jessica thomas sarah christopher karen charles lisa daniel nancy matthew betty anthony sandra
mark margaret donald ashley steven kimberly andrew emily paul donna joshua michelle kenneth carol kevin amanda brian
melissa george deborah timothy stephanie ronald rebecca jason sharon edward laura jeffrey cynthia ryan dorothy jacob
amy gary kathleen nicholas angela eric shirley jonathan emma stephen brenda larry pamela justin nicole scott anna
brandon samantha benjamin katherine samuel christine gregory debra alexander rachel patrick carolyn frank janet
raymond maria jack olivia dennis heather jerry helen tyler catherine aaron diane jose julie adam victoria nathan
joyce henry lauren zachary kelly douglas christina peter ruth kyle joan noah virginia ethan judith jeremy evelyn
walter hannah christian andrea keith megan roger cheryl terry jacqueline austin martha sean madison gerald teresa
carl kathryn harold sara dylan janice arthur jean lawrence alice jordan abigail jesse sophia bryan frances billy`
  .split(/\s+/)
  .filter(Boolean);

export const LAST_HEAD = `smith johnson williams brown jones garcia miller davis rodriguez martinez hernandez
lopez gonzalez wilson anderson thomas taylor moore jackson martin lee perez thompson white harris sanchez clark
ramirez lewis robinson walker young allen king wright scott torres nguyen hill flores green adams nelson baker hall
rivera campbell mitchell carter roberts gomez phillips evans turner diaz parker cruz edwards collins reyes stewart
morris morales murphy cook rogers gutierrez ortiz morgan cooper peterson bailey reed kelly howard ramos kim cox ward
richardson watson brooks chavez wood james bennett gray mendoza ruiz hughes price alvarez castillo sanders patel
myers long ross foster jimenez powell jenkins perry russell sullivan bell coleman butler henderson barnes gonzales
fisher vasquez simmons romero jordan patterson alexander hamilton graham reynolds griffin wallace moreno west cole
hayes bryant herrera gibson ellis tran medina aguilar stevens murray ford castro marshall owens harrison fernandez
mcdonald woods washington kennedy wells vargas henry chen freeman webb tucker guzman burns crawford olson simpson
porter hunter gordon mendez silva shaw snyder mason dixon munoz hunt hicks holmes palmer wagner black robertson boyd
rose stone salazar fox warren mills meyer rice schmidt garza daniels ferguson nichols stephens soto weaver ryan
gardner payne grant dunn kelley spencer hawkins arnold pierce vazquez hansen peters santos hart bradley knight`
  .split(/\s+/)
  .filter(Boolean);

/** Common nicknames clinicians type (public knowledge; used for preferred names). */
export const NICKNAMES: Record<string, string> = {
  james: "jim", robert: "bob", john: "jack", michael: "mike", william: "will", richard: "rick",
  joseph: "joe", thomas: "tom", christopher: "chris", charles: "charlie", daniel: "dan", matthew: "matt",
  anthony: "tony", elizabeth: "liz", patricia: "pat", jennifer: "jen", margaret: "maggie", katherine: "kate",
  susan: "sue", rebecca: "becky", samantha: "sam", jessica: "jess", kimberly: "kim", stephanie: "steph",
  benjamin: "ben", alexander: "alex", nicholas: "nick", jonathan: "jon", edward: "ed", victoria: "tori",
  catherine: "cathy", christina: "tina", deborah: "debbie", abigail: "abby",
};

export interface NameStat {
  name: string;
  /** Public probability that a person has this name (in this position). */
  p: number;
  /** 1-based rank in the public list. */
  rank: number;
}

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ONSETS = ["b", "br", "c", "ch", "d", "f", "g", "gr", "h", "j", "k", "l", "m", "n", "p", "r", "s", "sh", "st", "t", "tr", "v", "w", "z"];
const VOWELS = ["a", "e", "i", "o", "u", "ai", "ea", "ou", "y"];
const CODAS = ["", "", "n", "r", "l", "s", "t", "m", "nd", "rt", "ck", "ll", "ng", "son", "ton", "ley", "man", "berg", "ski", "ez", "ini"];

/** Pronounceable synthetic names, unique and disjoint from `avoid`. */
export function syntheticNames(count: number, seed: number, avoid: Set<string>): string[] {
  const r = rng(seed);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const out: string[] = [];
  const seen = new Set(avoid);
  while (out.length < count) {
    const syl = 2 + Math.floor(r() * 2);
    let s = "";
    for (let i = 0; i < syl; i++) s += pick(ONSETS) + pick(VOWELS);
    s += pick(CODAS);
    if (s.length < 4 || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

export interface NameModel {
  first: NameStat[];
  last: NameStat[];
  /** Share of people whose name is in no public list. */
  firstUnlistedMass: number;
  lastUnlistedMass: number;
  firstUnlisted: string[];
  lastUnlisted: string[];
}

function zipf(names: string[], p1: number, s: number): NameStat[] {
  return names.map((name, i) => ({ name, rank: i + 1, p: p1 * Math.pow(i + 1, -s) }));
}

/**
 * Census-shaped model. Surnames: Smith ≈ 0.83%, s = 0.5, ~3k listed names cover ~90%.
 * First names: rank 1 ≈ 1.6%, s = 0.45, ~550 listed names cover ~95%. The rest are unlisted.
 */
export function nameModel(): NameModel {
  const all = new Set([...FIRST_HEAD, ...LAST_HEAD]);
  const firstNames = [...FIRST_HEAD, ...syntheticNames(400, 11, all)];
  firstNames.forEach((n) => all.add(n));
  const lastNames = [...LAST_HEAD, ...syntheticNames(2800, 22, all)];
  lastNames.forEach((n) => all.add(n));
  const first = zipf(firstNames, 0.016, 0.45);
  const last = zipf(lastNames, 0.0083, 0.5);
  const fm = first.reduce((a, x) => a + x.p, 0);
  const lm = last.reduce((a, x) => a + x.p, 0);
  return {
    first,
    last,
    firstUnlistedMass: Math.max(0, 1 - fm),
    lastUnlistedMass: Math.max(0, 1 - lm),
    firstUnlisted: syntheticNames(20000, 33, all),
    lastUnlisted: syntheticNames(60000, 44, all),
  };
}

/** Sampler over a weighted list (binary search on the CDF). */
export function sampler(stats: NameStat[], r: () => number): () => NameStat {
  const cdf: number[] = [];
  let acc = 0;
  for (const s of stats) cdf.push((acc += s.p));
  return () => {
    const x = r() * acc;
    let lo = 0;
    let hi = cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return stats[lo];
  };
}
