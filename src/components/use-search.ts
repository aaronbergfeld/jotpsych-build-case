"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SearchResponse, SearchResult } from "@/lib/search";

export type { SearchResponse, SearchResult };

export interface SearchState {
  query: string;
  setQuery: (q: string) => void;
  /** Latest response for the current query (stale responses are dropped). */
  data: SearchResponse | null;
  loading: boolean;
  /** Browser-measured round trip of the latest response. */
  clientMs: number | null;
  /** Results flattened in display order (groups in order, rows in order). */
  flat: SearchResult[];
}

/**
 * Search as you type: one request per keystroke, previous request aborted, latest wins.
 * No debounce: the server answers in tens of ms, so a debounce would only add latency.
 */
export function useSearch(practiceId: string, clinicianId: string): SearchState {
  const [query, setQueryState] = useState("");
  const [data, setData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [clientMs, setClientMs] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const run = useCallback(
    async (q: string) => {
      abortRef.current?.abort();
      if (!q.trim()) {
        setData(null);
        setLoading(false);
        return;
      }
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(true);
      const started = performance.now();
      try {
        const params = new URLSearchParams({ q, practice: practiceId, clinician: clinicianId });
        const res = await fetch(`/api/search?${params}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`search ${res.status}`);
        const body = (await res.json()) as SearchResponse;
        if (ctrl.signal.aborted) return;
        setData(body);
        setClientMs(Math.round(performance.now() - started));
      } catch (err) {
        if ((err as Error).name !== "AbortError") console.error(err);
      } finally {
        if (abortRef.current === ctrl) setLoading(false);
      }
    },
    [practiceId, clinicianId],
  );

  const setQuery = useCallback(
    (q: string) => {
      setQueryState(q);
      void run(q);
    },
    [run],
  );

  // Practice or clinician switched: clear the bar.
  useEffect(() => {
    abortRef.current?.abort();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on identity change
    setQueryState("");
    setData(null);
  }, [practiceId, clinicianId]);

  const flat = data?.groups.flatMap((g) => g.results) ?? [];
  return { query, setQuery, data, loading, clientMs, flat };
}
