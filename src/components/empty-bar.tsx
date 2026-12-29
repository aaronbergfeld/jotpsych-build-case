"use client";

import { useState } from "react";
import type { SearchResult } from "@/components/use-search";
import { VARIANTS, type Variant } from "@/lib/variant";
import type { EmptyBarResponse } from "@/lib/empty-bar-data";
import { useEmptyStateApi } from "@/components/home-bar";

/** The empty bar's panel: Today / Recent / Try next (Suggest) or just the prompt (Blank). */
export function EmptyBarPanel({ data, results }: { data: EmptyBarResponse | null; results: SearchResult[] }) {
  const api = useEmptyStateApi();
  if (!data) return <p className="px-4 py-3 text-sm text-zinc-400">…</p>;
  if (data.variant === "blank" || data.sections.length === 0) {
    return <p className="px-4 py-3 text-sm text-zinc-500">{data.prompt}.</p>;
  }
  // Row index of each section's first item: results is the sections flattened in order.
  const starts = data.sections.map((_, k) => data.sections.slice(0, k).reduce((n, sec) => n + sec.items.length, 0));
  return (
    <>
      {data.sections.map((s, k) => (
        <div key={s.id} className="py-1">
          <p className="px-4 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-zinc-400">{s.title}</p>
          {s.items.map((item, j) => {
            const i = starts[k] + j;
            const r = results[i];
            if (!r) return null;
            const isActive = api?.activeIndex === i;
            return (
              <div
                key={`${r.kind}-${r.id}`}
                id={`hb-${r.kind}-${r.id}`}
                role="option"
                aria-selected={isActive}
                onMouseEnter={() => api?.setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  api?.open(r);
                }}
                className={`flex cursor-pointer items-center gap-3 px-4 py-2 ${isActive ? "bg-indigo-50" : ""}`}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-zinc-900">{item.label}</p>
                  {item.detail && <p className="truncate text-xs text-zinc-500">{item.detail}</p>}
                </div>
                {item.todayAt && (
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">
                    {new Date(item.todayAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })}
                  </span>
                )}
                {s.id === "try_next" && <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs text-indigo-700">new</span>}
                {isActive && <kbd className="text-xs text-zinc-400">↵</kbd>}
              </div>
            );
          })}
        </div>
      ))}
      <p className="border-t border-zinc-100 px-4 pt-2 text-xs text-zinc-400">
        {data.practiceState?.name === "established" ? "Established practice" : "Trialer"} · server {Math.round(data.serverMs)} ms · ↑↓ to move · type to search
      </p>
    </>
  );
}

/** Header controls for the demo: the A/B variant flag and a history reset to replay Try next. */
export function EmptyBarControls({
  variant,
  onVariant,
  onReset,
}: {
  variant: Variant;
  onVariant: (v: Variant) => void;
  onReset: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex items-center gap-2 text-sm">
      <label htmlFor="variant" className="text-zinc-500">
        Empty bar
      </label>
      <select
        id="variant"
        value={variant}
        onChange={(e) => onVariant(e.target.value as Variant)}
        className="rounded-md border border-zinc-300 bg-white px-2 py-1"
      >
        {VARIANTS.map((v) => (
          <option key={v} value={v}>
            {v === "suggest" ? "Suggest" : "Blank"}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await onReset().finally(() => setBusy(false));
        }}
        title="Clears this clinician's action history and recents so Try next starts over"
        className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-zinc-600 hover:border-indigo-400 hover:text-indigo-700 disabled:opacity-50"
      >
        {busy ? "Resetting…" : "Reset demo history"}
      </button>
    </div>
  );
}
