// Seeds registry_entries (pages and actions) from src/lib/registry-data.ts. Re-runnable:
// upserts by key. Hand-written aliases are replaced by the seed's; generated aliases
// ({generated: true}, written by the offline alias generator) are always kept (mergeAliases).
// Entries no longer in the seed are left alone (never deleted here).
// Run: pnpm db:seed:registry (pnpm db:seed runs it too)
import { Pool } from "@neondatabase/serverless";
import { mergeAliases, stubHref, type Alias } from "../src/lib/registry";
import { REGISTRY_SEED } from "../src/lib/registry-data";

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const c = await pool.connect();
  try {
    await c.query("begin");
    const { rows } = await c.query<{ key: string; aliases: Alias[] }>(
      "select key, aliases from registry_entries where key = any($1) for update",
      [REGISTRY_SEED.map((e) => e.key)],
    );
    const existing = new Map(rows.map((r) => [r.key, r.aliases ?? []]));
    let kept = 0;
    for (const e of REGISTRY_SEED) {
      const aliases = mergeAliases(existing.get(e.key) ?? [], e.aliases);
      kept += aliases.filter((a) => a.generated).length;
      await c.query(
        `insert into registry_entries (id, kind, key, label, description, href, aliases, gate_permission, gate_plan, gate_flag)
         values ($1, $2, $1, $3, $4, $5, $6, $7, $8, $9)
         on conflict (key) do update set kind = excluded.kind, label = excluded.label,
           description = excluded.description, href = excluded.href, aliases = excluded.aliases,
           gate_permission = excluded.gate_permission, gate_plan = excluded.gate_plan,
           gate_flag = excluded.gate_flag, updated_at = now()`,
        [
          e.key,
          e.kind,
          e.label,
          e.description ?? null,
          e.href ?? stubHref(e.key),
          JSON.stringify(aliases),
          e.gate.permission ?? null,
          e.gate.plan ?? null,
          e.gate.flag ?? null,
        ],
      );
    }
    await c.query("commit");
    const pages = REGISTRY_SEED.filter((e) => e.kind === "page").length;
    console.log(`seeded registry: ${pages} pages, ${REGISTRY_SEED.length - pages} actions (${kept} generated aliases kept)`);
  } catch (err) {
    await c.query("rollback");
    throw err;
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
