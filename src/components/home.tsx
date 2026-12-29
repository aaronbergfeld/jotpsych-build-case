"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { HomeBar } from "@/components/home-bar";
import { AskPanel } from "@/components/ask-panel";
import { useAsk } from "@/components/use-ask";
import type { SearchResult } from "@/components/use-search";
import { CLINICIANS, PRACTICES, type DemoClinician } from "@/lib/demo";
import { EmptyBarControls, EmptyBarPanel } from "@/components/empty-bar";
import { useEmptyBar } from "@/components/use-empty-bar";
import { useVariant } from "@/components/use-variant";

/** Thin recreation of Home: demo identity switch, the Home bar, and what was opened. */
export function Home() {
  const [clinician, setClinician] = useState<DemoClinician>(CLINICIANS[0]);
  const [opened, setOpened] = useState<SearchResult | null>(null);
  const router = useRouter();
  const practice = Object.values(PRACTICES).find((p) => p.id === clinician.practiceId)!;
  const [variant, setVariant] = useVariant();
  const emptyBar = useEmptyBar(practice.id, clinician.id, variant);

  // Ask (Slice 5): Enter on a weak match or a request goes to Jot; strong matches open directly.
  const ask = useAsk(practice.id, clinician.id, onOpen);

  function onOpen(r: SearchResult) {
    setOpened(r);
    void fetch("/api/recents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ practice: practice.id, clinician: clinician.id, kind: r.kind, id: r.id }),
    });
    // Pages and actions open their (stub) route; patients stay on Home (charts are out of scope).
    const href = r.kind !== "patient" ? (r.data as { href?: string } | undefined)?.href : undefined;
    if (href) router.push(`${href}?${new URLSearchParams({ practice: practice.id, clinician: clinician.id })}`);
  }

  return (
    <div className="flex min-h-full flex-1 flex-col bg-zinc-50 text-zinc-900">
      <header className="flex flex-wrap items-center gap-3 border-b border-zinc-200 bg-white px-6 py-3">
        <span className="font-semibold text-indigo-700">JotPsych</span>
        <span className="text-sm text-zinc-400">Home</span>
        <Link href="/events" className="text-sm text-zinc-400 underline-offset-2 hover:text-indigo-700 hover:underline">
          Events
        </Link>
        <div className="ml-auto" />
        <EmptyBarControls variant={variant} onVariant={setVariant} onReset={emptyBar.reset} />
        <div className="flex items-center gap-2 text-sm">
          <label htmlFor="who" className="text-zinc-500">
            Signed in as
          </label>
          <select
            id="who"
            value={clinician.id}
            onChange={(e) => {
              setClinician(CLINICIANS.find((c) => c.id === e.target.value)!);
              setOpened(null);
            }}
            className="rounded-md border border-zinc-300 bg-white px-2 py-1"
          >
            {Object.values(PRACTICES).map((p) => (
              <optgroup key={p.id} label={`${p.name} (${p.state})`}>
                {CLINICIANS.filter((c) => c.practiceId === p.id).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}, {c.role}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-6 pt-20">
        <div>
          <h1 className="text-2xl font-semibold">Welcome back, {clinician.name.split(",")[0]}</h1>
          <p className="text-sm text-zinc-500">
            {practice.name} · {practice.state}
          </p>
        </div>
        <HomeBar
          practiceId={practice.id}
          clinicianId={clinician.id}
          onOpen={onOpen}
          onEnter={ask.onEnter}
          emptyResults={emptyBar.results}
          emptyState={<EmptyBarPanel data={emptyBar.data} results={emptyBar.results} />}
        />
        <AskPanel state={ask.state} practiceId={practice.id} clinicianId={clinician.id} onDismiss={ask.reset} />
        {opened && (
          <div className="rounded-xl border border-zinc-200 bg-white p-4 text-sm">
            <p className="text-xs uppercase tracking-wide text-zinc-400">Opened {opened.kind}</p>
            <p className="font-medium">{opened.label}</p>
            {opened.detail && <p className="text-zinc-500">{opened.detail}</p>}
            {opened.kind === "patient" && (
              <Link
                href={`/patients/${opened.id}/edit?${new URLSearchParams({ practice: practice.id, clinician: clinician.id })}`}
                className="mt-2 inline-block text-sm font-medium text-indigo-700 hover:underline"
              >
                Edit / rename
              </Link>
            )}
            <p className="mt-2 text-xs text-zinc-400">
              The chart itself is out of scope for this prototype. Opening it records a Recent, which boosts it in
              later searches.
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
