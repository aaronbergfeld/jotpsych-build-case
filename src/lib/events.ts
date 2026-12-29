import { z } from "zod";
import { VARIANTS } from "@/lib/variant";

// Event log wire format (client -> POST /api/events). Client-safe: zod only.
// The client sends the query text so the server can hash it with a secret key; the server
// never stores it (see event-privacy.ts). Result labels are never sent, only kind + id.

export const EVENT_NAMES = ["bar_opened", "query_typed", "results_shown", "result_selected", "zero_results", "ask"] as const;
export type EventName = (typeof EVENT_NAMES)[number];

const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
const count = z.number().int().min(0).max(1000);

/**
 * Props are a closed set of non-identifying fields. `.strict()` rejects anything else, so a
 * buggy client can't smuggle a label or free text into the log.
 */
export const EventPropsSchema = z
  .object({
    /** Row position of the selected result in the flattened list (0-based). */
    position: count.optional(),
    strength: z.enum(["strong", "weak"]).optional(),
    /** Rows shown per kind. */
    patients: count.optional(),
    pages: count.optional(),
    actions: count.optional(),
    /** Normalized query length in characters (no content). */
    queryLength: count.optional(),
    via: z.enum(["click", "enter", "focus", "shortcut", "zero_results", "weak_match", "question"]).optional(),
  })
  .strict();

export const ClientEventSchema = z
  .object({
    name: z.enum(EVENT_NAMES),
    variant: z.enum(VARIANTS),
    practiceId: id,
    clinicianId: id,
    query: z.string().max(200).optional(),
    resultKind: z.enum(["patient", "page", "action"]).optional(),
    resultId: id.optional(),
    props: EventPropsSchema.optional(),
  })
  .strict();

export const EventBatchSchema = z.object({ events: z.array(ClientEventSchema).min(1).max(50) }).strict();

export type EventProps = z.infer<typeof EventPropsSchema>;
export type ClientEvent = z.infer<typeof ClientEventSchema>;
export type EventBatch = z.infer<typeof EventBatchSchema>;
