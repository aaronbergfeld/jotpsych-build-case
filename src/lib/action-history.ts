import { sql } from "@/lib/db";
import { DEMO_RECENTS } from "@/lib/demo";

/**
 * Clinician action history: which actions a clinician has run (drives Try next).
 * "Run" = the action's existing flow was opened past its gate (the /p/[key] stub). In the real
 * product this would be recorded when the flow completes; see README open questions.
 */

/** A re-render or refresh of the same flow within this window counts as one run. */
export const RUN_DEDUPE_SECONDS = 10;

/**
 * Upsert a run. Idempotent within RUN_DEDUPE_SECONDS. The caller must already have checked the
 * gate; the insert is still scoped so a clinician can't record runs for another practice.
 */
export async function recordActionRun(practiceId: string, clinicianId: string, actionKey: string): Promise<boolean> {
  const rows = await sql`
    insert into clinician_action_history (clinician_id, action_key)
    select c.id, e.key from clinicians c, registry_entries e
    where c.id = ${clinicianId} and c.practice_id = ${practiceId} and e.key = ${actionKey} and e.kind = 'action'
    on conflict (clinician_id, action_key) do update set
      run_count = clinician_action_history.run_count
        + case when clinician_action_history.last_run_at < now() - make_interval(secs => ${RUN_DEDUPE_SECONDS}) then 1 else 0 end,
      last_run_at = now()
    returning run_count`;
  return rows.length > 0;
}

/**
 * Demo reset, scoped to one clinician (the database is shared with prod): clears their action
 * history and recents, then restores the seeded recents so the established demo still has a
 * Recent list.
 */
export async function resetDemoHistory(practiceId: string, clinicianId: string): Promise<boolean> {
  const seeded = DEMO_RECENTS.filter(([c]) => c === clinicianId);
  const rows = await sql`
    with me as (select id from clinicians where id = ${clinicianId} and practice_id = ${practiceId}),
    h as (delete from clinician_action_history where clinician_id in (select id from me) returning 1),
    r as (delete from recents where clinician_id in (select id from me) returning 1)
    select id, (select count(*) from h)::int as runs, (select count(*) from r)::int as recents from me`;
  if (!rows.length) return false;
  if (seeded.length) {
    // Separate statement: a data-modifying CTE can't see rows deleted in the same statement,
    // so re-inserting there would conflict with the rows being deleted.
    await sql`
      insert into recents (clinician_id, kind, ref_id, last_opened_at, open_count)
      select ${clinicianId}, 'patient', s.id, now() - s.ago::interval, 3
      from unnest(${seeded.map((s) => s[1])}::text[], ${seeded.map((s) => s[2])}::text[]) as s(id, ago)
      join patients p on p.id = s.id and p.practice_id = ${practiceId}
      on conflict (clinician_id, kind, ref_id) do update set last_opened_at = excluded.last_opened_at, open_count = 3`;
  }
  return true;
}
