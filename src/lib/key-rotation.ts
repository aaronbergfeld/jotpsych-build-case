import { activeIndexConfig, indexRows, type IndexConfig } from "@/lib/blind-index";
import { decryptPatient } from "@/lib/patients";

/**
 * Zero-downtime index key rotation for one practice (#12; `pnpm rotate-key`). All state is in
 * practices (index_key_version = what search reads, index_key_next = the version being built),
 * so every phase can be re-run after a crash:
 *
 *  1. start   index_key_next = current + 1. From this commit on, every patient write hashes and
 *             writes both versions (patient-write.ts; lock_index_versions serializes the two).
 *  2. build   in batches: lock the batch's patients FOR SHARE, delete their next-version rows,
 *             insert fresh ones from the decrypted patient. Deterministic, so re-running it is
 *             harmless; a rename concurrent with a batch waits for it (row lock) and then rewrites
 *             both versions itself.
 *  3. flip    one UPDATE: index_key_version = next, index_key_next = null, after checking under
 *             the practice row lock that every patient has next-version rows. Search reads the
 *             current version inside its single statement, so it sees all-old or all-new.
 *  4. drop    one DELETE of every non-current version's rows. The statement-level gram_df
 *             trigger adjusts df once for the whole set (no per-patient cascade).
 *
 * Search never misses a patient: before the flip it reads the old version, which every write
 * still maintains; after it, the new one, which the build plus dual writes made complete.
 */

/** pg-style client holding one connection (interactive transactions). */
export interface PgClient {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

export type Phase = "start" | "build" | "flip" | "drop";

export interface RotationState {
  current: number;
  next: number | null;
  /** Index rows whose version is neither current nor next (left by an interrupted drop). */
  staleRows: number;
}

export interface RotationReport {
  practiceId: string;
  from: number;
  to: number;
  resumed: boolean;
  patients: number;
  rowsWritten: number;
  rowsDropped: number;
  ms: Record<Phase, number>;
}

export interface RotateOpts {
  batchSize?: number;
  cfg?: IndexConfig;
  /** Tests: throw right after this phase commits, to simulate a crash. */
  crashAfter?: Phase;
  /** Tests: called after each build batch commits. */
  onBatch?: (done: number) => Promise<void> | void;
}

export class SimulatedCrash extends Error {}

async function inTx<T>(c: PgClient, fn: () => Promise<T>): Promise<T> {
  await c.query("begin");
  try {
    const out = await fn();
    await c.query("commit");
    return out;
  } catch (err) {
    await c.query("rollback").catch(() => {});
    throw err;
  }
}

export async function rotationState(c: PgClient, practiceId: string): Promise<RotationState> {
  const { rows } = await c.query<{ cur: number; nxt: number | null; stale: number }>(
    `select p.index_key_version as cur, p.index_key_next as nxt,
            (select count(*)::int from patient_grams g
              where g.practice_id = p.id and g.key_version <> p.index_key_version
                and g.key_version is distinct from p.index_key_next) as stale
     from practices p where p.id = $1`,
    [practiceId],
  );
  if (!rows[0]) throw new Error(`unknown practice ${practiceId}`);
  return { current: rows[0].cur, next: rows[0].nxt, staleRows: rows[0].stale };
}

/** Phase 1. No-op if a rotation is already in progress. Returns the version being built. */
export async function startRotation(c: PgClient, practiceId: string): Promise<number> {
  const { rows } = await c.query<{ nxt: number }>(
    `update practices set index_key_next = coalesce(index_key_next, index_key_version + 1)
     where id = $1 returning index_key_next as nxt`,
    [practiceId],
  );
  return rows[0].nxt;
}

/** Phase 2. Writes the next version's rows for every patient, in batches. Idempotent. */
export async function buildNext(
  c: PgClient,
  practiceId: string,
  next: number,
  opts: RotateOpts = {},
): Promise<{ patients: number; rows: number }> {
  const batchSize = opts.batchSize ?? 500;
  const cfg = opts.cfg ?? activeIndexConfig();
  let after = "";
  let patients = 0;
  let written = 0;
  for (;;) {
    const n = await inTx(c, async () => {
      // Holds the practice row against a flip by another runner, and checks we're still wanted.
      const { rows: pr } = await c.query<{ nxt: number | null }>(
        "select index_key_next as nxt from practices where id = $1 for share",
        [practiceId],
      );
      if (pr[0]?.nxt !== next) throw new Error(`rotation of ${practiceId} to v${next} is no longer in progress`);
      // FOR SHARE: a concurrent rename waits for this batch, then rewrites both versions itself.
      const { rows: batch } = await c.query<{ id: string; enc: string }>(
        `select id, enc from patients where practice_id = $1 and id > $2 order by id limit $3 for share`,
        [practiceId, after, batchSize],
      );
      if (!batch.length) return 0;
      const f: string[] = [], k: string[] = [], g: string[] = [], pid: string[] = [];
      for (const r of batch) {
        for (const row of indexRows(practiceId, decryptPatient(r.id, r.enc), cfg, { keyVersion: next })) {
          pid.push(r.id);
          f.push(row.field);
          k.push(row.kind);
          g.push(row.gram);
        }
      }
      const ids = batch.map((r) => r.id);
      await c.query("delete from patient_grams where practice_id = $1 and key_version = $2 and patient_id = any($3::text[])", [
        practiceId,
        next,
        ids,
      ]);
      await c.query(
        `insert into patient_grams (practice_id, patient_id, field, kind, gram, key_version)
         select $1, x.p, x.f, x.k, x.g, $2 from unnest($3::text[], $4::text[], $5::text[], $6::text[]) as x(p, f, k, g)
         on conflict do nothing`,
        [practiceId, next, pid, f, k, g],
      );
      after = ids[ids.length - 1];
      written += g.length;
      return batch.length;
    });
    if (!n) break;
    patients += n;
    await opts.onBatch?.(patients);
  }
  return { patients, rows: written };
}

/** Phase 3. One UPDATE flips search to the next version, only if it is complete. */
export async function flip(c: PgClient, practiceId: string, next: number): Promise<void> {
  await inTx(c, async () => {
    const { rows } = await c.query<{ nxt: number | null }>("select index_key_next as nxt from practices where id = $1 for update", [practiceId]);
    if (rows[0]?.nxt !== next) throw new Error(`rotation of ${practiceId} to v${next} is no longer in progress`);
    const { rows: missing } = await c.query<{ n: number }>(
      `select count(*)::int as n from patients p
       where p.practice_id = $1
         and not exists (select 1 from patient_grams g where g.patient_id = p.id and g.practice_id = $1 and g.key_version = $2)`,
      [practiceId, next],
    );
    if (missing[0].n > 0) throw new Error(`${missing[0].n} patients have no v${next} rows; re-run to rebuild`);
    await c.query(
      "update practices set index_key_version = index_key_next, index_key_next = null where id = $1 and index_key_next = $2",
      [practiceId, next],
    );
  });
}

/** Phase 4. Drops every non-current, non-next version's rows in one statement. Idempotent. */
export async function dropOld(c: PgClient, practiceId: string): Promise<number> {
  const res = await c.query(
    `delete from patient_grams g using practices p
     where p.id = $1 and g.practice_id = $1
       and g.key_version <> p.index_key_version and g.key_version is distinct from p.index_key_next`,
    [practiceId],
  );
  return res.rowCount ?? 0;
}

/**
 * Rotates a practice's index key, or finishes an interrupted rotation. A run that finds a
 * rotation in progress (index_key_next set) resumes it; one that finds only leftover old rows
 * drops them and stops; otherwise it starts a new rotation.
 */
export async function rotateKey(c: PgClient, practiceId: string, opts: RotateOpts = {}): Promise<RotationReport> {
  const ms: Record<Phase, number> = { start: 0, build: 0, flip: 0, drop: 0 };
  const timed = async <T>(phase: Phase, fn: () => Promise<T>): Promise<T> => {
    const t = performance.now();
    const out = await fn();
    ms[phase] = Math.round(performance.now() - t);
    if (opts.crashAfter === phase) throw new SimulatedCrash(`simulated crash after ${phase}`);
    return out;
  };
  const state = await rotationState(c, practiceId);
  if (state.next === null && state.staleRows > 0) {
    const dropped = await timed("drop", () => dropOld(c, practiceId));
    return { practiceId, from: state.current - 1, to: state.current, resumed: true, patients: 0, rowsWritten: 0, rowsDropped: dropped, ms };
  }
  const resumed = state.next !== null;
  const next = await timed("start", () => startRotation(c, practiceId));
  const built = await timed("build", () => buildNext(c, practiceId, next, opts));
  await timed("flip", () => flip(c, practiceId, next));
  const dropped = await timed("drop", () => dropOld(c, practiceId));
  return { practiceId, from: next - 1, to: next, resumed, patients: built.patients, rowsWritten: built.rows, rowsDropped: dropped, ms };
}
