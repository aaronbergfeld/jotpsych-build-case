import { sql } from "@/lib/db";
import { decryptPatient, displayName } from "@/lib/patients";
import { entryFromRow, isVisible, type ClinicianContext, type Plan } from "@/lib/registry";
import {
  classifyPractice,
  emptyBarSections,
  type ActionRun,
  type EmptyBar,
  type RecentItem,
  type TodayAppointment,
  type VisibleAction,
} from "@/lib/empty-bar";
import type { Variant } from "@/lib/variant";

/**
 * Loader for the empty bar: one SQL round trip returns the clinician's gate context, the
 * practice facts, today's schedule, recents, action history and the registry's actions.
 * Gates, decryption and the pure emptyBarSections() run in process (same split as Search).
 */

export interface EmptyBarResponse extends EmptyBar {
  serverMs: number;
  dbMs: number;
}

interface GateCols {
  gate_permission: string | null;
  gate_plan: Plan | null;
  gate_flag: string | null;
}

interface Row {
  ctx: { id: string; practice_id: string; role: string; permissions: string[]; flags: string[]; plan: Plan } | null;
  facts: { patient_count: number; appointment_count: number; actions_run: number };
  today: { patient_id: string; starts_at: string; visit_type: string | null; enc: string }[];
  recents: ({
    kind: "patient" | "page" | "action";
    ref_id: string;
    last_opened_at: string;
    enc: string | null;
    label: string | null;
    description: string | null;
    href: string | null;
  } & GateCols)[];
  history: { action_key: string; run_count: number; last_run_at: string }[];
  actions: ({ key: string; label: string; description: string | null; href: string | null } & GateCols)[];
}

/** Recents pulled before gating and capping (the pure core caps at CAPS.recent). */
const RECENT_FETCH = 20;

/** null = the clinician isn't in that practice. */
export async function loadEmptyBar(params: {
  practiceId: string;
  clinicianId: string;
  variant: Variant;
}): Promise<EmptyBarResponse | null> {
  const started = performance.now();
  const { practiceId: p, clinicianId: c } = params;
  const [row] = (await sql`
    with ctx as (
      select c.id, c.practice_id, c.role, c.permissions, c.flags || pr.flags as flags, pr.plan, pr.timezone
      from clinicians c join practices pr on pr.id = c.practice_id
      where c.id = ${c} and c.practice_id = ${p}
    ),
    facts as (
      select (select count(*) from patients where practice_id = ${p})::int as patient_count,
             (select count(*) from appointments where practice_id = ${p})::int as appointment_count,
             (select count(*) from clinician_action_history h join clinicians cl on cl.id = h.clinician_id
                where cl.practice_id = ${p})::int as actions_run
    ),
    today as (
      select a.patient_id, a.starts_at, a.visit_type, pt.enc
      from appointments a join patients pt on pt.id = a.patient_id, ctx
      where a.practice_id = ${p} and a.clinician_id = ${c}
        and (a.starts_at at time zone ctx.timezone)::date = (now() at time zone ctx.timezone)::date
    ),
    rec as (
      select r.kind, r.ref_id, r.last_opened_at, pt.enc, e.label, e.description, e.href,
             e.gate_permission, e.gate_plan, e.gate_flag
      from recents r
      left join patients pt on r.kind = 'patient' and pt.id = r.ref_id and pt.practice_id = ${p}
      left join registry_entries e on r.kind <> 'patient' and e.key = r.ref_id
      where r.clinician_id = ${c} and exists (select 1 from ctx)
        and (pt.id is not null or e.key is not null)
      order by r.last_opened_at desc
      limit ${RECENT_FETCH}
    ),
    hist as (
      select action_key, run_count, last_run_at from clinician_action_history
      where clinician_id = ${c} and exists (select 1 from ctx)
    ),
    acts as (
      select key, label, description, href, gate_permission, gate_plan, gate_flag
      from registry_entries where kind = 'action' and exists (select 1 from ctx)
    )
    select (select row_to_json(ctx) from ctx) as ctx,
           (select row_to_json(facts) from facts) as facts,
           coalesce((select json_agg(today order by starts_at) from today), '[]'::json) as today,
           coalesce((select json_agg(rec) from rec), '[]'::json) as recents,
           coalesce((select json_agg(hist) from hist), '[]'::json) as history,
           coalesce((select json_agg(acts) from acts), '[]'::json) as actions
  `) as Row[];
  // The query is the first thing that runs, so DB time is measured from the start.
  const dbMs = performance.now() - started;
  if (!row?.ctx) return null;

  const ctx: ClinicianContext = {
    clinicianId: row.ctx.id,
    practiceId: row.ctx.practice_id,
    role: row.ctx.role,
    permissions: row.ctx.permissions,
    flags: row.ctx.flags,
    plan: row.ctx.plan,
  };
  const visible = (r: { key: string } & GateCols) => isVisible(entryFromRow({ ...r, kind: "action", label: "", description: null, href: null, aliases: [] }), ctx);

  const practiceState = classifyPractice({
    patientCount: row.facts.patient_count,
    appointmentCount: row.facts.appointment_count,
    actionsRun: row.facts.actions_run,
  });

  const todayAppointments: TodayAppointment[] = row.today.map((a) => ({
    patientId: a.patient_id,
    label: displayName(decryptPatient(a.patient_id, a.enc)),
    startsAt: new Date(a.starts_at).toISOString(),
    visitType: a.visit_type,
  }));

  const recents: RecentItem[] = [];
  for (const r of row.recents) {
    const lastOpenedAt = new Date(r.last_opened_at).toISOString();
    if (r.kind === "patient" && r.enc) {
      const pt = decryptPatient(r.ref_id, r.enc);
      recents.push({ kind: "patient", id: pt.id, label: displayName(pt), detail: `MRN ${pt.mrn}`, lastOpenedAt });
    } else if (r.kind !== "patient" && r.label && visible({ key: r.ref_id, ...r })) {
      // A page opened before a gate changed (plan downgrade, role change) drops out of Recent.
      const entry = entryFromRow({ ...r, key: r.ref_id, kind: r.kind, label: r.label, aliases: [] });
      recents.push({ kind: r.kind, id: r.ref_id, label: r.label, detail: r.description, href: entry.href, lastOpenedAt });
    }
  }

  const actionHistory: ActionRun[] = row.history.map((h) => ({
    actionKey: h.action_key,
    runCount: h.run_count,
    lastRunAt: new Date(h.last_run_at).toISOString(),
  }));
  const visibleActions: VisibleAction[] = row.actions.filter(visible).map((a) => ({
    key: a.key,
    label: a.label,
    description: a.description,
    href: entryFromRow({ ...a, kind: "action", aliases: [] }).href,
  }));

  const bar = emptyBarSections({ practiceState, todayAppointments, recents, actionHistory, visibleActions, variant: params.variant });
  return { ...bar, serverMs: round(performance.now() - started), dbMs: round(dbMs) };
}

function round(n: number) {
  return Math.round(n * 10) / 10;
}
