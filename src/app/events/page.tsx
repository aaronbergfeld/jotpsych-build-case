import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { readout, type VariantStats } from "@/lib/event-log";
import { EVENT_NAMES } from "@/lib/events";

export const metadata = { title: "Home bar events" };

/** Readout of the Home bar event log: counts per event and variant, zero-result rate, recent misses. */
export default function EventsPage() {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-zinc-50 text-zinc-900">
      <header className="flex items-center gap-3 border-b border-zinc-200 bg-white px-6 py-3">
        <Link href="/" className="font-semibold text-indigo-700">
          JotPsych
        </Link>
        <span className="text-sm text-zinc-400">Home bar events</span>
      </header>
      <main className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-6 py-10">
        <Suspense fallback={<p className="text-sm text-zinc-500">Loading events…</p>}>
          <Readout />
        </Suspense>
      </main>
    </div>
  );
}

const pct = (r: number | null) => (r === null ? "n/a" : `${(r * 100).toFixed(1)}%`);

async function Readout() {
  await connection();
  const data = await readout();
  return (
    <>
      <section>
        <h1 className="text-xl font-semibold">Counts by empty-bar variant</h1>
        <p className="mb-3 text-sm text-zinc-500">
          {data.total} events. A query counts once it settles (600 ms pause, a selection, an Ask, or closing the bar).
          Zero-result rate = zero_results / query_typed. Open-to-select = result_selected / bar_opened.
        </p>
        <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                <th className="px-3 py-2">Event</th>
                {data.byVariant.map((v) => (
                  <th key={v.variant} className="px-3 py-2 text-right">
                    {v.variant}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 font-mono">
              {EVENT_NAMES.map((name) => (
                <tr key={name}>
                  <td className="px-3 py-1.5">{name}</td>
                  {data.byVariant.map((v) => (
                    <td key={v.variant} className="px-3 py-1.5 text-right">
                      {v.counts[name] ?? 0}
                    </td>
                  ))}
                </tr>
              ))}
              <RateRow label="zero-result rate" stats={data.byVariant} pick={(v) => v.zeroRate} />
              <RateRow label="open-to-select" stats={data.byVariant} pick={(v) => v.selectRate} />
            </tbody>
          </table>
        </div>
      </section>

      <section className="grid gap-8 md:grid-cols-2">
        <div>
          <h2 className="font-semibold">Top zero-result queries</h2>
          <p className="mb-3 text-sm text-zinc-500">
            Text is kept only for queries made of known product words; everything else shows a hash prefix, still
            countable. These are candidates for new aliases.
          </p>
          <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm">
            {data.topMisses.length === 0 && <li className="px-3 py-2 text-zinc-500">None yet.</li>}
            {data.topMisses.map((m) => (
              <li key={`${m.label}-${m.stored}`} className="flex items-center gap-2 px-3 py-1.5">
                <QueryLabel norm={m.stored ? m.label : null} hash={m.stored ? null : m.label} />
                <span className="ml-auto font-mono text-zinc-500">{m.count}</span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h2 className="font-semibold">Recent zero-result queries</h2>
          <p className="mb-3 text-sm text-zinc-500">Latest 25, newest first.</p>
          <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm">
            {data.recentZero.length === 0 && <li className="px-3 py-2 text-zinc-500">None yet.</li>}
            {data.recentZero.map((z, i) => (
              <li key={i} className="flex items-center gap-2 px-3 py-1.5">
                <QueryLabel norm={z.queryNorm} hash={z.hashPrefix} />
                <span className="ml-auto text-xs text-zinc-400">
                  {z.variant} · {z.practiceId} ·{" "}
                  {new Date(z.createdAt).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "short", timeStyle: "short" })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </>
  );
}

function RateRow({ label, stats, pick }: { label: string; stats: VariantStats[]; pick: (v: VariantStats) => number | null }) {
  return (
    <tr className="bg-zinc-50 font-sans font-medium">
      <td className="px-3 py-1.5">{label}</td>
      {stats.map((v) => (
        <td key={v.variant} className="px-3 py-1.5 text-right">
          {pct(pick(v))}
        </td>
      ))}
    </tr>
  );
}

function QueryLabel({ norm, hash }: { norm: string | null; hash: string | null }) {
  if (norm) return <span className="font-medium">&ldquo;{norm}&rdquo;</span>;
  return (
    <span className="font-mono text-zinc-500" title="Text not stored (may be a patient query); keyed hash prefix">
      #{hash ?? "?"}
    </span>
  );
}
