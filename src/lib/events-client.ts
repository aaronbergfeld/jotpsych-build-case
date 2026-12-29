"use client";

import type { ClientEvent, EventProps } from "@/lib/events";
import { getVariant, type Variant } from "@/lib/variant";

// Browser side of the event log: queue events and send them in batches to POST /api/events.
// A batch goes out FLUSH_MS after the first queued event, right away on flushEvents(), and
// via sendBeacon when the page is hidden or closed. Logging never throws or blocks the UI.

const FLUSH_MS = 1500;
const MAX_BATCH = 50;

const queue: ClientEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let listening = false;

export interface EventContext {
  practiceId: string;
  clinicianId: string;
  /** Defaults to getVariant(). */
  variant?: Variant;
}

export interface EventFields {
  query?: string;
  resultKind?: ClientEvent["resultKind"];
  resultId?: string;
  props?: EventProps;
}

function send(events: ClientEvent[], beacon: boolean) {
  const body = JSON.stringify({ events });
  try {
    if (beacon && navigator.sendBeacon?.("/api/events", body)) return;
    void fetch("/api/events", { method: "POST", body, keepalive: true, headers: { "content-type": "text/plain" } }).catch(() => {});
  } catch {
    // logging is best effort
  }
}

/** Send everything queued now. `beacon` for page hide/unload. */
export function flushEvents(beacon = false) {
  if (timer) clearTimeout(timer);
  timer = null;
  while (queue.length) send(queue.splice(0, MAX_BATCH), beacon);
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("pagehide", () => flushEvents(true));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushEvents(true);
  });
}

/** Queue one event. Only kind + id of results; never labels. */
export function logEvent(name: ClientEvent["name"], ctx: EventContext, fields: EventFields = {}) {
  if (typeof window === "undefined") return;
  listen();
  queue.push({
    name,
    variant: ctx.variant ?? getVariant(),
    practiceId: ctx.practiceId,
    clinicianId: ctx.clinicianId,
    ...(fields.query?.trim() ? { query: fields.query.slice(0, 200) } : {}),
    ...(fields.resultKind ? { resultKind: fields.resultKind } : {}),
    ...(fields.resultId ? { resultId: fields.resultId } : {}),
    ...(fields.props ? { props: fields.props } : {}),
  });
  if (queue.length >= MAX_BATCH) flushEvents();
  else if (!timer) timer = setTimeout(() => flushEvents(), FLUSH_MS);
}

/**
 * Log an Ask (Slice 5 calls this when Enter hands the text to Jot). Sent right away.
 * `via`: why it went to Ask ("weak_match", "zero_results", or "question").
 */
export function logAsk(ctx: EventContext, query: string, via?: "weak_match" | "zero_results" | "question") {
  logEvent("ask", ctx, { query, props: via ? { via } : undefined });
  flushEvents();
}
