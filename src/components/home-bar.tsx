"use client";

import { createContext, use, useEffect, useRef, useState, type ReactNode } from "react";
import { useSearch, type SearchResponse, type SearchResult } from "@/components/use-search";
import { useBarEvents } from "@/components/use-bar-events";

const GROUP_LABEL: Record<SearchResult["kind"], string> = {
  patient: "Patients",
  page: "Pages",
  action: "Actions",
};

export interface EnterContext {
  query: string;
  response: SearchResponse | null;
  /** The highlighted row, if any. */
  selected: SearchResult | null;
}

export interface HomeBarProps {
  practiceId: string;
  clinicianId: string;
  /** A result was opened (click, or Enter on a highlighted row). */
  onOpen: (result: SearchResult) => void;
  /**
   * Enter pressed. Return true if handled. Default: open the highlighted row.
   * Slice 5 (Ask) hooks in here: strong match opens, weak match goes to Jot.
   */
  onEnter?: (ctx: EnterContext) => boolean | void;
  /** Shown when the bar is focused and empty (Slice 3: Empty bar). Reads keyboard state via useEmptyStateApi. */
  emptyState?: ReactNode;
  /** Rows the keyboard walks while the bar is empty, in display order (Slice 3). */
  emptyResults?: SearchResult[];
  placeholder?: string;
}

/** Lets the empty bar's rows share the bar's highlight and open path. */
export interface EmptyStateApi {
  activeIndex: number;
  setActive: (i: number) => void;
  open: (r: SearchResult) => void;
}

const EmptyStateContext = createContext<EmptyStateApi | null>(null);

/** For the emptyState node: the bar's highlighted row and how to open a row. */
export function useEmptyStateApi(): EmptyStateApi | null {
  return use(EmptyStateContext);
}

/** The Home bar: search as you type, grouped results, keyboard only, latency readout. */
export function HomeBar({ practiceId, clinicianId, onOpen, onEnter, emptyState, emptyResults, placeholder }: HomeBarProps) {
  const { query, setQuery, data, loading, clientMs, flat: searchFlat } = useSearch(practiceId, clinicianId);
  // Keyboard rows: search results while typing, the empty bar's rows while empty.
  const flat = query.trim() ? searchFlat : (emptyResults ?? []);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const events = useBarEvents(practiceId, clinicianId);

  // Event log (Slice 4): settled queries, opens and closes. No labels are logged.
  useEffect(() => events.observe(query, data), [events, query, data]);
  useEffect(() => (open ? events.opened() : events.closed()), [events, open]);

  // ⌘K / Ctrl+K focuses the bar from anywhere.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const activeIndex = Math.min(active, Math.max(0, flat.length - 1));
  const selected = flat[activeIndex] ?? null;

  function openResult(r: SearchResult, via: "click" | "enter") {
    events.selected(r, flat.indexOf(r), via);
    onOpen(r);
    setOpen(false);
    inputRef.current?.blur();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      if (flat.length) setActive((activeIndex + 1) % flat.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (flat.length) setActive((activeIndex - 1 + flat.length) % flat.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (onEnter?.({ query, response: data, selected })) {
        setOpen(false); // handled (e.g. Ask): close the list so the reply below is visible
        return;
      }
      if (selected) openResult(selected, "enter");
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (query) {
        setQuery("");
        setActive(0);
      } else {
        setOpen(false);
        inputRef.current?.blur();
      }
    }
  }

  const showPanel = open && (query.trim() ? true : !!emptyState);
  let row = -1;

  return (
    <div className="relative w-full">
      <div className="flex items-center gap-3 rounded-xl border border-zinc-300 bg-white px-4 py-3 shadow-sm focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-100">
        <svg aria-hidden viewBox="0 0 20 20" className="h-5 w-5 shrink-0 fill-zinc-400">
          <path d="M8.5 3a5.5 5.5 0 0 1 4.38 8.83l3.65 3.64a.75.75 0 1 1-1.06 1.06l-3.64-3.65A5.5 5.5 0 1 1 8.5 3Zm0 1.5a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" />
        </svg>
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => {
            setOpen(true);
            setActive(0);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={onKeyDown}
          placeholder={placeholder ?? "Search patients, pages and actions, or ask Jot…"}
          aria-label="Home bar"
          role="combobox"
          aria-expanded={showPanel}
          aria-controls="home-bar-results"
          aria-activedescendant={selected ? `hb-${selected.kind}-${selected.id}` : undefined}
          className="flex-1 bg-transparent text-base text-zinc-900 outline-none placeholder:text-zinc-400"
          autoComplete="off"
          spellCheck={false}
        />
        <LatencyReadout data={data} clientMs={clientMs} loading={loading} />
        <kbd className="hidden rounded border border-zinc-200 px-1.5 py-0.5 text-xs text-zinc-400 sm:block">⌘K</kbd>
      </div>

      {showPanel && (
        <div
          id="home-bar-results"
          role="listbox"
          className="absolute left-0 right-0 top-full z-10 mt-2 max-h-[28rem] overflow-y-auto rounded-xl border border-zinc-200 bg-white py-2 shadow-lg"
        >
          {!query.trim() && (
            <EmptyStateContext value={{ activeIndex, setActive, open: (r) => openResult(r, "click") }}>
              {emptyState}
            </EmptyStateContext>
          )}
          {query.trim() && data && flat.length === 0 && (
            <p className="px-4 py-3 text-sm text-zinc-500">No matches. Press Enter to ask Jot.</p>
          )}
          {query.trim() &&
            data?.groups.map((g) => (
              <div key={g.kind} className="py-1">
                <p className="px-4 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-zinc-400">
                  {GROUP_LABEL[g.kind]}
                </p>
                {g.results.map((r) => {
                  row += 1;
                  const i = row;
                  const isActive = i === activeIndex;
                  return (
                    <div
                      key={r.id}
                      id={`hb-${r.kind}-${r.id}`}
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setActive(i)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        openResult(r, "click");
                      }}
                      className={`flex cursor-pointer items-center gap-3 px-4 py-2 ${isActive ? "bg-indigo-50" : ""}`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-zinc-900">{r.label}</p>
                        {r.detail && <p className="truncate text-xs text-zinc-500">{r.detail}</p>}
                      </div>
                      {r.todayAt && (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">
                          Today {formatTime(r.todayAt)}
                        </span>
                      )}
                      {r.exact && (
                        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">exact</span>
                      )}
                      {isActive && <kbd className="text-xs text-zinc-400">↵</kbd>}
                    </div>
                  );
                })}
              </div>
            ))}
          {query.trim() && data && (
            <p className="border-t border-zinc-100 px-4 pt-2 text-xs text-zinc-400">
              {data.strength === "strong" ? "Strong match: Enter opens it" : "Weak match: Enter would ask Jot"} · ↑↓ to
              move · Esc to clear
              {data.hiddenByGates > 0 && ` · ${data.hiddenByGates} hidden by your role, plan or flags`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function LatencyReadout({ data, clientMs, loading }: { data: SearchResponse | null; clientMs: number | null; loading: boolean }) {
  if (!data) return loading ? <span className="text-xs text-zinc-400">…</span> : null;
  return (
    <span
      className="whitespace-nowrap font-mono text-xs text-zinc-500"
      title={`Server ${data.serverMs} ms (database ${data.dbMs} ms) · round trip ${clientMs ?? "?"} ms`}
    >
      server {Math.round(data.serverMs)} ms
      {clientMs !== null && <span className="text-zinc-400"> · rt {clientMs} ms</span>}
    </span>
  );
}

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
}
