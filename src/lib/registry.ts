import { sql } from "@/lib/db";
import { normalize, tokens, trigrams } from "@/lib/blind-index";

/**
 * Registry: the pages and actions the Home bar can open, stored in registry_entries.
 * Each entry has a label, aliases (clinician wording), an href, and a Gate. It answers
 * "visible to this clinician" (isVisible) and supplies the plain query grams Search uses to
 * match labels and aliases inside its single round trip (see search.ts).
 *
 * Registry text is not PHI, so unlike patients it is matched on plaintext trigrams, computed
 * in SQL by bar_trigrams() (db/migrations/0002_registry.sql), which mirrors the blind
 * index's normalizer.
 */

export type RegistryKind = "page" | "action";
export type Plan = "trial" | "pro" | "enterprise";

/** null / missing = no requirement. All present parts must pass. */
export interface Gate {
  permission?: string | null;
  plan?: Plan | null;
  flag?: string | null;
}

/** generated: false = hand-written (seeded); true = from the offline alias generator (Slice 6). */
export interface Alias {
  text: string;
  generated: boolean;
}

export interface RegistryEntry {
  key: string;
  kind: RegistryKind;
  label: string;
  description: string | null;
  href: string;
  aliases: Alias[];
  gate: Gate;
}

/** Hand-written entry as declared in registry-data.ts. */
export interface RegistryEntrySeed {
  key: string;
  kind: RegistryKind;
  label: string;
  description?: string;
  /** Defaults to stubHref(key). */
  href?: string;
  aliases: string[];
  gate: Gate;
}

/** What gates are checked against. Effective flags = practice flags + clinician flags. */
export interface ClinicianContext {
  clinicianId: string;
  practiceId: string;
  role: string;
  permissions: string[];
  flags: string[];
  plan: Plan;
}

/** Extra fields on page/action search results. */
export interface RegistryResultData {
  key: string;
  href: string;
}

export const PLAN_ORDER: Plan[] = ["trial", "pro", "enterprise"];

/** Opening a page or action goes to a stub of the existing flow; real flows are out of scope. */
export function stubHref(key: string) {
  return `/p/${key}`;
}

/** Plans are ordered: an enterprise practice has everything a pro practice has. */
export function planAllows(have: Plan, need: Plan | null | undefined): boolean {
  if (!need) return true;
  const h = PLAN_ORDER.indexOf(have);
  const n = PLAN_ORDER.indexOf(need);
  return h >= 0 && n >= 0 && h >= n;
}

/** The one gate check. Search, the stub route, and later slices all go through it. */
export function isVisible(entry: { gate: Gate }, ctx: ClinicianContext): boolean {
  const { permission, plan, flag } = entry.gate;
  if (permission && !ctx.permissions.includes(permission)) return false;
  if (!planAllows(ctx.plan, plan)) return false;
  if (flag && !ctx.flags.includes(flag)) return false;
  return true;
}

/** Why an entry is hidden, for logs and the demo. null = visible. */
export function gateFailure(entry: { gate: Gate }, ctx: ClinicianContext): "permission" | "plan" | "flag" | null {
  const { permission, plan, flag } = entry.gate;
  if (permission && !ctx.permissions.includes(permission)) return "permission";
  if (!planAllows(ctx.plan, plan)) return "plan";
  if (flag && !ctx.flags.includes(flag)) return "flag";
  return null;
}

/**
 * New aliases list when hand-written aliases are (re)seeded: hand-written ones are replaced
 * by `handWritten`; generated ones are always kept, except where they duplicate a
 * hand-written alias (or each other) after normalization.
 */
export function mergeAliases(existing: Alias[], handWritten: string[]): Alias[] {
  const out: Alias[] = [];
  const seen = new Set<string>();
  const add = (text: string, generated: boolean) => {
    const norm = normalize(text);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    out.push({ text: text.trim(), generated });
  };
  for (const t of handWritten) add(t, false);
  for (const a of existing) if (a.generated) add(a.text, true);
  return out;
}

export interface RegistryQuery {
  norm: string;
  /** Distinct plain trigrams, last token as a prefix (same rule as patient queries). */
  tris: string[];
  tokens: string[];
  triCount: number;
  tokenCount: number;
}

/** Plain (unhashed) grams of a query, for matching registry text in SQL. */
export function registryQuery(query: string): RegistryQuery {
  const norm = normalize(query);
  const toks = [...new Set(tokens(norm))];
  const tris = norm ? trigrams(norm, { prefixLast: true }) : [];
  return { norm, tris, tokens: toks, triCount: tris.length, tokenCount: toks.length };
}

interface EntryRow {
  key: string;
  kind: RegistryKind;
  label: string;
  description: string | null;
  href: string | null;
  aliases: Alias[];
  gate_permission: string | null;
  gate_plan: Plan | null;
  gate_flag: string | null;
}

export function entryFromRow(r: EntryRow): RegistryEntry {
  return {
    key: r.key,
    kind: r.kind,
    label: r.label,
    description: r.description,
    href: r.href ?? stubHref(r.key),
    aliases: r.aliases ?? [],
    gate: { permission: r.gate_permission, plan: r.gate_plan, flag: r.gate_flag },
  };
}

/** The clinician's gate context, or null if the clinician isn't in that practice. */
export async function getClinicianContext(practiceId: string, clinicianId: string): Promise<ClinicianContext | null> {
  const rows = (await sql`
    select c.id, c.practice_id, c.role, c.permissions, c.flags || p.flags as flags, p.plan
    from clinicians c join practices p on p.id = c.practice_id
    where c.id = ${clinicianId} and c.practice_id = ${practiceId}`) as {
    id: string;
    practice_id: string;
    role: string;
    permissions: string[];
    flags: string[];
    plan: Plan;
  }[];
  const r = rows[0];
  if (!r) return null;
  return { clinicianId: r.id, practiceId: r.practice_id, role: r.role, permissions: r.permissions, flags: r.flags, plan: r.plan };
}

export async function getEntry(key: string): Promise<RegistryEntry | null> {
  const rows = (await sql`
    select key, kind, label, description, href, aliases, gate_permission, gate_plan, gate_flag
    from registry_entries where key = ${key}`) as EntryRow[];
  return rows[0] ? entryFromRow(rows[0]) : null;
}

/**
 * Every entry this clinician may see, optionally of one kind. For the empty bar's Try next
 * (Slice 3) and Ask's list of possible actions (Slice 5).
 */
export async function listVisibleEntries(
  practiceId: string,
  clinicianId: string,
  kind?: RegistryKind,
): Promise<RegistryEntry[]> {
  const [ctx, rows] = await Promise.all([
    getClinicianContext(practiceId, clinicianId),
    sql`
      select key, kind, label, description, href, aliases, gate_permission, gate_plan, gate_flag
      from registry_entries where ${kind ?? null}::text is null or kind = ${kind ?? null}
      order by kind, label` as Promise<EntryRow[]>,
  ]);
  if (!ctx) return [];
  return rows.map(entryFromRow).filter((e) => isVisible(e, ctx));
}
