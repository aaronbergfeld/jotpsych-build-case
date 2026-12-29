"use client";

import { useEffect, useMemo, useRef } from "react";
import type { SearchResponse, SearchResult } from "@/components/use-search";
import { flushEvents, logAsk, logEvent, type EventContext } from "@/lib/events-client";
import type { Variant } from "@/lib/variant";

/** Pause after the last keystroke (or response) before a query counts as settled. */
export const SETTLE_MS = 600;

const norm = (q: string) => q.trim().toLowerCase().replace(/\s+/g, " ");

export interface BarEvents {
  /** Feed every (query, response) change. Logs query_typed + results_shown | zero_results once the query settles. */
  observe(query: string, response: SearchResponse | null): void;
  /** The bar opened (focus or ⌘K). */
  opened(): void;
  /** The bar closed: log any pending settled query now. */
  closed(): void;
  /** A result was opened. Logs kind + id + position, never the label. */
  selected(result: SearchResult, position: number, via: "click" | "enter"): void;
  /** Enter handed the text to Jot. */
  ask(query: string, via?: "weak_match" | "zero_results" | "question"): void;
}

/**
 * Event logging for the Home bar. A "query session" is one settled query: the user paused
 * SETTLE_MS, selected a result, asked, or closed the bar. Each settled query logs query_typed
 * once, then results_shown or zero_results, so zero-result rate = zero_results / query_typed.
 */
export function useBarEvents(practiceId: string, clinicianId: string, variant?: Variant): BarEvents {
  const ctx = useRef<EventContext>({ practiceId, clinicianId, variant });
  const pending = useRef<{ query: string; response: SearchResponse | null } | null>(null);
  const lastLogged = useRef<string | null>(null);
  const current = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    ctx.current = { practiceId, clinicianId, variant };
    pending.current = null;
    lastLogged.current = null;
  }, [practiceId, clinicianId, variant]);

  const api = useMemo<BarEvents>(() => {
    function settle() {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      const p = pending.current;
      pending.current = null;
      // Only log a query once its own response is in (stale responses are ignored).
      if (!p || !p.response || p.response.query !== p.query) return;
      const key = norm(p.query);
      if (!key || key === lastLogged.current) return;
      lastLogged.current = key;
      const count = (kind: SearchResult["kind"]) => p.response!.groups.find((g) => g.kind === kind)?.results.length ?? 0;
      const patients = count("patient");
      const pages = count("page");
      const actions = count("action");
      logEvent("query_typed", ctx.current, { query: p.query, props: { queryLength: key.length } });
      if (patients + pages + actions === 0) {
        logEvent("zero_results", ctx.current, { query: p.query });
      } else {
        logEvent("results_shown", ctx.current, {
          query: p.query,
          props: { patients, pages, actions, strength: p.response.strength },
        });
      }
    }

    return {
      observe(query, response) {
        if (!query.trim()) {
          // Cleared (Escape or delete): the query before it counts as settled.
          settle();
          current.current = query;
          lastLogged.current = null;
          return;
        }
        if (timer.current) clearTimeout(timer.current);
        current.current = query;
        pending.current = { query, response };
        timer.current = setTimeout(settle, SETTLE_MS);
      },
      opened() {
        lastLogged.current = null;
        logEvent("bar_opened", ctx.current);
      },
      closed() {
        settle();
      },
      selected(result, position, via) {
        const query = current.current;
        settle();
        logEvent("result_selected", ctx.current, {
          query,
          resultKind: result.kind,
          resultId: result.id,
          props: { position, via },
        });
        flushEvents();
      },
      ask(query, via) {
        settle();
        logAsk(ctx.current, query, via);
      },
    };
  }, []);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return api;
}
