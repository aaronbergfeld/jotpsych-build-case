"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { SearchResult } from "@/components/use-search";
import { flattenSections, type EmptyBarItem } from "@/lib/empty-bar";
import type { EmptyBarResponse } from "@/lib/empty-bar-data";
import type { Variant } from "@/lib/variant";

/** Empty-bar items as Search results, so the bar opens them through the same onOpen. */
export function toResult(i: EmptyBarItem): SearchResult {
  return {
    kind: i.kind,
    id: i.id,
    label: i.label,
    detail: i.detail,
    score: 0,
    coverage: 0,
    exact: false,
    matchedField: null,
    todayAt: i.todayAt ?? null,
    reasons: ["empty_bar"],
    data: i.data,
  };
}

/**
 * Fetches the empty bar for this clinician and variant. Refetches when they change and when
 * Home is shown again (Activity re-runs effects on return from a stub), so an action opened
 * there has already dropped off Try next.
 */
export function useEmptyBar(practiceId: string, clinicianId: string, variant: Variant) {
  const [state, setState] = useState<{ key: string; data: EmptyBarResponse | null } | null>(null);
  const key = `${practiceId}|${clinicianId}|${variant}`;
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    const ctrl = new AbortController();
    const qs = new URLSearchParams({ practice: practiceId, clinician: clinicianId, variant });
    fetch(`/api/empty-bar?${qs}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: EmptyBarResponse | null) => setState({ key, data: d }))
      .catch(() => {});
    return () => ctrl.abort();
  }, [key, practiceId, clinicianId, variant, version]);

  // Never show another clinician's (or variant's) sections while the new ones load.
  const current = state?.key === key ? state.data : null;
  const results = useMemo(() => (current ? flattenSections(current.sections).map(toResult) : []), [current]);
  /** Demo only: clear this clinician's action history and recents, then refetch. */
  const reset = useCallback(async () => {
    await fetch("/api/demo/reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ practice: practiceId, clinician: clinicianId }),
    });
    refresh();
  }, [practiceId, clinicianId, refresh]);

  return { data: current, results, refresh, reset };
}
