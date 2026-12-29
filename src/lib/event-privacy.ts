import { createHmac } from "node:crypto";
import { normalize, purposeKey, tokens } from "@/lib/blind-index";

/**
 * Privacy rules for the event log. Server-only (uses the secret).
 *
 * 1. Raw query text is never stored.
 * 2. query_hash = keyed HMAC of the normalized query, under its own derived key
 *    ("events:query"). It is NOT the blind index's "full" gram, so an event row can't be
 *    joined against patient_grams to find which patient was searched. The key is the same
 *    for every practice, so a recurring miss can be counted across practices.
 * 3. query_norm is kept only for zero-result queries that pass mayStoreNorm(): a short
 *    normalized form, built only from words we already know are not names.
 */

/** Longest query_norm we keep. Longer queries keep only their hash (we don't truncate). */
export const NORM_MAX = 40;

let eventKey: { master: string | undefined; key: Buffer } | null = null;
function key(): Buffer {
  const master = process.env.BLIND_INDEX_KEY;
  if (!eventKey || eventKey.master !== master) eventKey = { master, key: purposeKey("events:query") };
  return eventKey.key;
}

/** Keyed, deterministic hash of the normalized query (96 bits, base64url). Null for empty input. */
export function queryHash(query: string): string | null {
  const norm = normalize(query);
  if (!norm) return null;
  return createHmac("sha256", key()).update(norm).digest().subarray(0, 12).toString("base64url");
}

/**
 * Words that are safe to keep in a zero-result query: function words plus the product,
 * admin, and clinical vocabulary clinicians type into the bar. A query is stored only if
 * EVERY token is in this list, so an unknown word (a surname, a misspelled name) is never kept.
 * Extend it as the hash-only misses show recurring patterns.
 */
const SAFE_WORDS = new Set(
  `
a an the and or of to for in on at by with from my our me i we you it this that these those is are was be
can do does did how what where when which who why show find open go get see view list all new add create
make set up setup start stop change edit update delete remove cancel turn off enable disable manage use
help guide need want please send share print export download upload import sign signed submit request
schedule reschedule book appointment appointments calendar session sessions visit visits today tomorrow
week weekly month monthly next last upcoming recent time hours availability
patient patients client clients chart charts record records profile intake demographics contact
note notes progress soap dap template templates document documents documentation draft summary letter
form forms questionnaire questionnaires survey assessment assessments screening scale phq gad measure measures
treatment plan plans goal goals diagnosis diagnoses icd cpt code codes medication medications meds prescription
prescriptions refill refills lab labs allergy allergies vitals history risk safety crisis
bill billing bills invoice invoices claim claims superbill superbills payment payments pay card insurance
payer payers copay statement statements balance charge charges fee fees authorization prior auth eligibility
settings setting account preferences profile password security notifications notification email emails
text texts message messages inbox portal reminder reminders telehealth video link
team staff user users role roles permission permissions clinician clinicians provider providers admin
practice clinic location locations organization billing plan subscription upgrade trial
report reports analytics dashboard audit log logs export
record recording recordings transcript transcripts dictate dictation audio microphone scribe jot ai
integration integrations ehr calendar sync import
`
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * Common first names and surnames that are also English words or might otherwise slip
 * through. Belt and braces: none of these is stored even if it's in SAFE_WORDS.
 */
const NAME_WORDS = new Set(
  `
bill will may june april august grace hope faith joy rose page mark chase art drew carol dawn rich
penny summer autumn amber ruby pearl iris lily ivy jack frank sue pat ray gene bob jean
`
    .split(/\s+/)
    .filter(Boolean),
);

export interface NormContext {
  /** Any query token (or the whole query) matches a name word in the practice's blind index. */
  matchesPatientName?: boolean;
}

export type NormDecision = { store: true; norm: string } | { store: false; reason: string };

/**
 * Decide whether a zero-result query's normalized form may be stored. Conservative: when in
 * doubt, keep only the hash. Pure; the caller supplies the blind-index check.
 *
 * Rejects when: empty; longer than NORM_MAX; contains any digit (MRN, DOB, phone); any token
 * is not a known safe word; any token is a common name; a word after the first is typed
 * capitalized (a proper noun, e.g. "send form to Grace"); or a token matches a patient name
 * in this practice's blind index (e.g. a patient named "Bill").
 *
 * Limits: a novel product word ("superbill" before it was added) is kept as a hash only, so
 * recurring misses are countable but not readable until the word list grows. A name that is
 * also a safe word, typed in lowercase, at a practice with no such patient, would be stored,
 * but then it names nobody in that practice.
 */
export function decideNorm(rawQuery: string, ctx: NormContext = {}): NormDecision {
  const norm = normalize(rawQuery);
  if (!norm) return { store: false, reason: "empty" };
  if (norm.length > NORM_MAX) return { store: false, reason: "too_long" };
  if (/\d/.test(rawQuery) || /\d/.test(norm)) return { store: false, reason: "digits" };
  const toks = tokens(norm);
  if (toks.some((t) => NAME_WORDS.has(t))) return { store: false, reason: "name_word" };
  if (toks.some((t) => !SAFE_WORDS.has(t))) return { store: false, reason: "unknown_word" };
  const rawWords = rawQuery.trim().split(/\s+/).slice(1);
  if (rawWords.some((w) => w !== "I" && /^\p{Lu}/u.test(w))) return { store: false, reason: "capitalized" };
  if (ctx.matchesPatientName) return { store: false, reason: "patient_name" };
  return { store: true, norm };
}

export function mayStoreNorm(rawQuery: string, ctx: NormContext = {}): boolean {
  return decideNorm(rawQuery, ctx).store;
}
