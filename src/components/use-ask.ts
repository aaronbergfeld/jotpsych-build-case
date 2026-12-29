"use client";

import { useCallback, useRef, useState } from "react";
import { decideEnter, type AskMeta, type AskResult } from "@/lib/ask-rules";
import { logAsk } from "@/lib/events-client";
import type { EnterContext } from "@/components/home-bar";
import type { SearchResult } from "@/components/use-search";

export type AskApiResult = AskResult | { kind: "use_search"; top: SearchResult };

export type AskState =
  | { status: "idle" }
  | { status: "loading"; text: string }
  | { status: "done"; text: string; result: AskResult; meta: AskMeta & { totalMs?: number }; clientMs: number }
  | { status: "error"; text: string; message: string };

/**
 * Ask on Enter. decideEnter enforces the strong-match bypass client-side: a strong match (or a
 * row the clinician moved to) returns false so HomeBar opens it, and the model is never called.
 * Everything else POSTs /api/ask; the latest Ask wins.
 */
export function useAsk(practiceId: string, clinicianId: string, onOpen: (r: SearchResult) => void) {
  const [tagged, setTagged] = useState<{ who: string; state: AskState }>({ who: "", state: { status: "idle" } });
  const who = `${practiceId}/${clinicianId}`;
  // Switching clinician clears the panel (derived, no effect needed).
  const state: AskState = tagged.who === who ? tagged.state : { status: "idle" };
  const inflight = useRef<AbortController | null>(null);

  const set = useCallback((s: AskState) => setTagged({ who, state: s }), [who]);

  const ask = useCallback(
    async (text: string) => {
      inflight.current?.abort();
      const ctrl = new AbortController();
      inflight.current = ctrl;
      set({ status: "loading", text });
      const started = performance.now();
      try {
        const res = await fetch("/api/ask", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text, practice: practiceId, clinician: clinicianId }),
          signal: ctrl.signal,
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          set({ status: "error", text, message: body.error ?? `Jot failed (${res.status})` });
          return;
        }
        const result = body.result as AskApiResult;
        if (result.kind === "use_search") {
          set({ status: "idle" });
          onOpen(result.top);
          return;
        }
        set({ status: "done", text, result, meta: body.meta, clientMs: Math.round(performance.now() - started) });
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        set({ status: "error", text, message: "Couldn't reach Jot." });
      }
    },
    [practiceId, clinicianId, onOpen, set],
  );

  const onEnter = useCallback(
    (ctx: EnterContext): boolean => {
      const d = decideEnter({ query: ctx.query, response: ctx.response, selected: ctx.selected });
      if (d.do !== "ask") {
        // Opening a result directly: drop any earlier Jot reply so it doesn't look current.
        if (d.do === "open") {
          inflight.current?.abort();
          set({ status: "idle" });
        }
        return false;
      }
      logAsk({ practiceId, clinicianId }, ctx.query, d.via);
      void ask(ctx.query.trim());
      return true;
    },
    [ask, practiceId, clinicianId, set],
  );

  const reset = useCallback(() => {
    inflight.current?.abort();
    set({ status: "idle" });
  }, [set]);

  return { state, onEnter, reset, practiceId, clinicianId };
}
