"use client";

import { useState } from "react";
import Link from "next/link";
import { cardHref, completeCard, type ActionCard, type AskOption, type ValueSource } from "@/lib/ask-rules";
import type { AskState } from "@/components/use-ask";

const SOURCE_STYLE: Record<ValueSource, { label: string; cls: string }> = {
  typed: { label: "you typed", cls: "bg-indigo-50 text-indigo-700 ring-indigo-200" },
  patient_record: { label: "patient record", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  default: { label: "default", cls: "bg-zinc-100 text-zinc-600 ring-zinc-200" },
  inferred: { label: "Jot inferred", cls: "bg-amber-50 text-amber-800 ring-amber-200" },
};

function SourceChip({ source, quote, reason }: { source: ValueSource | null; quote?: string; reason?: string }) {
  if (!source) return <span className="text-xs text-zinc-400">not filled</span>;
  // A typed value without a quote is a patient the clinician picked from "not sure" options.
  const s = source === "typed" && !quote ? { ...SOURCE_STYLE.typed, label: "you picked" } : SOURCE_STYLE[source];
  const detail = source === "typed" ? (quote ? `“${quote}”` : undefined) : reason;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${s.cls}`}>{s.label}</span>
      {detail && <span className="truncate text-xs text-zinc-500" title={detail}>{detail}</span>}
    </span>
  );
}

export interface AskPanelProps {
  state: AskState;
  practiceId: string;
  clinicianId: string;
  onDismiss: () => void;
}

/** Jot's reply under the bar: an action card, a short answer, or "not sure" with choices. */
export function AskPanel({ state, practiceId, clinicianId, onDismiss }: AskPanelProps) {
  // A patient picked from "not sure" options completes the pending card without another model call.
  const [picked, setPicked] = useState<{ for: unknown; card: ActionCard } | null>(null);
  if (state.status === "idle") return null;
  const pickedCard = state.status === "done" && picked?.for === state.result ? picked.card : null;

  return (
    <section aria-live="polite" className="rounded-xl border border-zinc-200 bg-white text-sm shadow-sm">
      <header className="flex items-center gap-2 border-b border-zinc-100 px-4 py-2">
        <span className="font-medium text-indigo-700">Jot</span>
        <span className="truncate text-zinc-400">“{state.text}”</span>
        <button onClick={onDismiss} aria-label="Dismiss" className="ml-auto text-zinc-400 hover:text-zinc-700">
          ×
        </button>
      </header>
      <div className="px-4 py-3">
        {state.status === "loading" && (
          <p className="flex items-center gap-2 text-zinc-500">
            <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" /> Jot is working out what you need…
          </p>
        )}
        {state.status === "error" && <p className="text-red-700">{state.message}</p>}
        {state.status === "done" && pickedCard && <Card card={pickedCard} practiceId={practiceId} clinicianId={clinicianId} />}
        {state.status === "done" && !pickedCard && state.result.kind === "card" && (
          <Card card={state.result.card} practiceId={practiceId} clinicianId={clinicianId} />
        )}
        {state.status === "done" && !pickedCard && state.result.kind === "answer" && (
          <div className="space-y-2">
            <p className="text-zinc-800">{state.result.text}</p>
            {state.result.sources.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {state.result.sources.map((s) => (
                  <Link key={s.key} href={withIds(s.href, practiceId, clinicianId)} className="rounded-md border border-indigo-200 px-2 py-1 text-indigo-700 hover:bg-indigo-50">
                    {s.label} →
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}
        {state.status === "done" && !pickedCard && state.result.kind === "not_sure" && (
          <NotSure
            reason={state.result.reason}
            options={state.result.options}
            pending={state.result.pendingCard}
            practiceId={practiceId}
            clinicianId={clinicianId}
            onPick={(card) => setPicked({ for: state.result, card })}
          />
        )}
      </div>
      {state.status === "done" && (
        <footer className="border-t border-zinc-100 px-4 py-1.5 font-mono text-[11px] text-zinc-400">
          {state.meta.model} · model {state.meta.modelMs} ms · {state.meta.inputTokens} in / {state.meta.outputTokens} out tokens
          {state.meta.cachedInputTokens > 0 && ` (${state.meta.cachedInputTokens} cached)`} · ${state.meta.costUsd.toFixed(5)} · round trip {state.clientMs} ms
        </footer>
      )}
    </section>
  );
}

function withIds(href: string, practiceId: string, clinicianId: string) {
  return `${href}?${new URLSearchParams({ practice: practiceId, clinician: clinicianId })}`;
}

function Card({ card, practiceId, clinicianId }: { card: ActionCard; practiceId: string; clinicianId: string }) {
  return (
    <div className="space-y-3">
      <p className="text-xs uppercase tracking-wide text-zinc-400">Action card</p>
      <h2 className="text-lg font-semibold text-zinc-900">{card.actionLabel}</h2>
      <dl className="divide-y divide-zinc-100 rounded-lg border border-zinc-100">
        {card.patientRule !== "none" && (
          <Row label="Patient" value={card.patient?.label ?? "Not named: you'll choose in the flow"} muted={!card.patient}>
            <SourceChip source={card.patient?.source ?? null} quote={card.patient?.quote} reason={card.patient?.reason} />
          </Row>
        )}
        {card.patient?.reason && card.patient.quote && (
          <p className="px-3 py-1.5 text-xs text-zinc-500">Why this patient: {card.patient.reason}</p>
        )}
        {card.values.map((v) => (
          <Row key={v.slot} label={v.label} value={v.display} muted={v.value === null}>
            <SourceChip source={v.source} quote={v.quote} reason={v.reason} />
          </Row>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href={cardHref(card, practiceId, clinicianId)}
          className="rounded-lg bg-indigo-600 px-3 py-2 font-medium text-white hover:bg-indigo-700"
        >
          Open in {card.actionLabel} →
        </Link>
        <p className="text-xs text-zinc-500">Nothing is sent. The {card.actionLabel} flow opens pre-filled for you to review.</p>
      </div>
    </div>
  );
}

function Row({ label, value, muted, children }: { label: string; value: string; muted?: boolean; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_1fr] items-center gap-x-3 gap-y-1 px-3 py-2 sm:grid-cols-[6.5rem_minmax(0,1fr)_minmax(0,14rem)]">
      <dt className="text-xs text-zinc-500">{label}</dt>
      <dd className={muted ? "text-zinc-400" : "font-medium text-zinc-900"}>{value}</dd>
      <dd className="col-span-2 min-w-0 sm:col-span-1">{children}</dd>
    </div>
  );
}

function NotSure({
  reason,
  options,
  pending,
  practiceId,
  clinicianId,
  onPick,
}: {
  reason: string;
  options: AskOption[];
  pending?: ActionCard;
  practiceId: string;
  clinicianId: string;
  onPick: (card: ActionCard) => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-xs uppercase tracking-wide text-amber-700">Not sure</p>
      <p className="text-zinc-800">{reason}</p>
      {pending && <p className="text-xs text-zinc-500">Pick one to fill in the {pending.actionLabel} card.</p>}
      {options.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {options.map((o) => (
            <li key={o.kind === "patient" ? o.id : o.key}>
              {o.kind === "patient" ? (
                pending ? (
                  <button
                    onClick={() => onPick(completeCard(pending, o))}
                    className="flex w-full items-center gap-2 rounded-md border border-zinc-200 px-3 py-2 text-left hover:border-indigo-300 hover:bg-indigo-50"
                  >
                    <span className="font-medium">{o.label}</span>
                    {o.detail && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">{o.detail}</span>}
                  </button>
                ) : (
                  <span className="flex items-center gap-2 rounded-md border border-zinc-200 px-3 py-2">
                    <span className="font-medium">{o.label}</span>
                    {o.detail && <span className="text-xs text-emerald-700">{o.detail}</span>}
                  </span>
                )
              ) : (
                <Link href={withIds(o.href, practiceId, clinicianId)} className="block rounded-md border border-zinc-200 px-3 py-2 hover:border-indigo-300 hover:bg-indigo-50">
                  {o.label} <span className="text-xs text-zinc-400">{o.kind}</span>
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-zinc-400">Jot won&apos;t guess a patient or an action it can&apos;t check.</p>
    </div>
  );
}
