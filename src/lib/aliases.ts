import { normalize, tokens } from "@/lib/blind-index";
import type { Alias } from "@/lib/registry";

/**
 * Filtering for model-proposed aliases (offline generator, scripts/generate-aliases.ts).
 * Pure, so it's unit-tested and the same rules run in --dry-run and on write.
 *
 * A proposal is kept only if, after normalizing to ASCII lowercase, it is not too short or
 * long, not a generic word that would match everything, not already this entry's label or
 * alias (or a plural/singular twin of one), not another entry's label or alias, and does not
 * bring in a word that is another entry's one-word label or alias. A text
 * proposed for two entries is dropped from both: an alias must point at one place.
 */

export const ALIAS_RULES = {
  /** Most generated aliases kept per entry. */
  MAX_PER_ENTRY: 8,
  MIN_CHARS: 3,
  MAX_WORDS: 4,
  MAX_CHARS: 40,
};

/**
 * Words too generic to be an alias on their own: they'd match many entries (or patient
 * names) and make every result weak. Only rejected as a whole alias, not inside a phrase.
 */
export const GENERIC = new Set([
  "add", "all", "app", "create", "edit", "home", "info", "list", "manage", "menu", "my", "new",
  "open", "page", "search", "settings", "setup", "start", "update", "view", "make", "send",
  "the", "and", "for", "help me", "go", "show", "find", "admin", "account settings", "tools",
  "patient", "patients", "client", "clients", "session", "note", "notes", "form", "forms",
]);

export interface EntryAliases {
  key: string;
  label: string;
  aliases: Alias[];
}

export type RejectReason =
  | "empty"
  | "too_short"
  | "too_long"
  | "generic"
  | "duplicate_own"
  | "plural_twin"
  | "collides_other_entry"
  | "contains_other_entry_word"
  | "proposed_for_multiple"
  | "over_cap";

export interface Rejected {
  key: string;
  text: string;
  reason: RejectReason;
  other?: string;
}

export interface FilterResult {
  /** New generated aliases per key (normalized text). */
  accepted: Map<string, string[]>;
  rejected: Rejected[];
}

/** ASCII lowercase, punctuation to single spaces. Same normalizer as the index. */
export function cleanAlias(text: string): string {
  return normalize(text);
}

/** Crude singular form of each word, for spotting "superbill" vs "superbills". */
function stem(norm: string): string {
  return tokens(norm)
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
    .join(" ");
}

/**
 * @param entries every registry entry with its current aliases (hand-written and generated)
 * @param proposals model output: key -> proposed texts, in the model's order of preference
 * The previous generated set of a proposed entry is ignored (it is being replaced), so a
 * re-run doesn't reject its own earlier output as a duplicate.
 */
export function filterProposals(entries: EntryAliases[], proposals: Map<string, string[]>): FilterResult {
  const rejected: Rejected[] = [];

  // Who already owns each normalized text: labels and aliases that will survive this run.
  const owner = new Map<string, string>();
  const ownerStem = new Map<string, string>();
  // One-word labels and aliases ("Billing", "charts", "insurance"): a generated phrase for a
  // different entry that contains one of these words would pull that word's searches away
  // from its owner ("create chart" on Create patient outranking Patients for "chart").
  // Unless the word is already in this entry's own label or aliases: siblings share words
  // legitimately ("write rx" for Write prescription, whose aliases include "new rx").
  const wordOwners = new Map<string, Set<string>>();
  const ownWords = new Map<string, Set<string>>();
  for (const e of entries) {
    const kept = [e.label, ...e.aliases.filter((a) => !a.generated || !proposals.has(e.key)).map((a) => a.text)];
    const words = new Set<string>();
    ownWords.set(e.key, words);
    for (const t of kept) {
      const n = cleanAlias(t);
      if (!n) continue;
      for (const w of tokens(stem(n))) words.add(w);
      if (tokens(n).length === 1) {
        const w = stem(n);
        if (!wordOwners.has(w)) wordOwners.set(w, new Set());
        wordOwners.get(w)!.add(e.key);
      }
      if (!owner.has(n)) owner.set(n, e.key);
      if (!ownerStem.has(stem(n))) ownerStem.set(stem(n), e.key);
    }
  }

  // Pass 1: per-proposal rules.
  const survivors = new Map<string, string[]>();
  const proposedBy = new Map<string, Set<string>>();
  for (const [key, texts] of proposals) {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of texts) {
      const n = cleanAlias(raw);
      const reject = (reason: RejectReason, other?: string) => rejected.push({ key, text: n || raw, reason, other });
      if (!n) { reject("empty"); continue; }
      if (seen.has(n)) continue;
      seen.add(n);
      if (n.replace(/ /g, "").length < ALIAS_RULES.MIN_CHARS) { reject("too_short"); continue; }
      if (tokens(n).length > ALIAS_RULES.MAX_WORDS || n.length > ALIAS_RULES.MAX_CHARS) { reject("too_long"); continue; }
      if (GENERIC.has(n)) { reject("generic"); continue; }
      const o = owner.get(n);
      if (o === key) { reject("duplicate_own"); continue; }
      if (o) { reject("collides_other_entry", o); continue; }
      const os = ownerStem.get(stem(n));
      if (os === key) { reject("plural_twin"); continue; }
      if (os) { reject("collides_other_entry", os); continue; }
      const taken = tokens(stem(n))
        .filter((w) => !ownWords.get(key)?.has(w))
        .map((w) => [...(wordOwners.get(w) ?? [])].find((k) => k !== key))
        .find(Boolean);
      if (taken) { reject("contains_other_entry_word", taken); continue; }
      out.push(n);
      if (!proposedBy.has(n)) proposedBy.set(n, new Set());
      proposedBy.get(n)!.add(key);
    }
    survivors.set(key, out);
  }

  // Pass 2: a text proposed for more than one entry is ambiguous; drop it everywhere.
  // Pass 3: plural twins within one entry's own proposals, then the cap.
  const accepted = new Map<string, string[]>();
  for (const [key, texts] of survivors) {
    const out: string[] = [];
    const stems = new Set<string>();
    for (const n of texts) {
      const by = proposedBy.get(n)!;
      if (by.size > 1) {
        rejected.push({ key, text: n, reason: "proposed_for_multiple", other: [...by].filter((k) => k !== key).join(",") });
        continue;
      }
      if (stems.has(stem(n))) { rejected.push({ key, text: n, reason: "plural_twin" }); continue; }
      if (out.length >= ALIAS_RULES.MAX_PER_ENTRY) { rejected.push({ key, text: n, reason: "over_cap" }); continue; }
      stems.add(stem(n));
      out.push(n);
    }
    accepted.set(key, out);
  }
  return { accepted, rejected };
}

/** The entry's new alias list: hand-written ones untouched, generated set replaced. */
export function replaceGenerated(existing: Alias[], generated: string[]): Alias[] {
  const hand = existing.filter((a) => !a.generated);
  return [...hand, ...generated.map((text) => ({ text, generated: true }))];
}
