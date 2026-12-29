# JotPsych build case

**Live:** _TBD_ · **Video:** _TBD_

## Problem
_Who is the user, what is the pain, what did the discussion actually say (vs. what was asked)?_

## The bet
_What I built and why it is the highest-leverage first version for clinicians and for JotPsych._

## What I deliberately left out
| Cut | Why |
|---|---|

## How it works
_Architecture, data flow, where AI is used and where it isn't._

**Patient search (Slice 1).** Patient name, preferred name, and MRN are encrypted app-side (AES-256-GCM, `PATIENT_DATA_KEY`) in `patients.enc`. The index (`patient_grams`) holds only keyed HMACs (`BLIND_INDEX_KEY`, derived per practice) of normalized padded trigrams, whole words, and the whole field value (ADR 0001). A query is hashed the same way; one Postgres round trip returns per-field gram overlap, today's appointment, and recents for up to 50 candidates; the server decrypts those and the pure ranker orders them: exact name/MRN first, then text score plus small today/recent boosts (ties go to today's patient). Strong match = top explains >= 80% of the query's trigrams and leads the runner-up by >= 0.1 (or is the only exact match). No model on this path (ADR 0002).

- `src/lib/blind-index.ts`: normalize, trigrams, `indexRows`, `queryGrams`
- `src/lib/ranker.ts`: `rank()`; thresholds in `RANKER`
- `src/lib/search.ts`: `search({ practiceId, clinicianId, query })`, the only Search entry point
- `GET /api/search?q=&practice=&clinician=`: grouped results, `strength`, `serverMs`, `dbMs` (also a `Server-Timing` header)

**Event log (Slice 4).** Append-only `events`: `bar_opened`, `query_typed`, `results_shown`, `zero_results`, `result_selected`, `ask`, each tagged with empty-bar variant, practice, clinician. A query counts once it *settles* (600 ms pause, selection, Ask, clear, or close), so zero-result rate = `zero_results / query_typed`. The browser batches events (sendBeacon / fetch keepalive) to `POST /api/events` (zod, closed set of names and props, 204). Privacy: raw query text is sent but never stored; `query_hash` is an HMAC under its own derived key, deliberately not the blind-index key, so an event can't be joined to `patient_grams`. Result labels are never logged, only kind + id. `query_norm` is kept only for zero-result queries that pass `decideNorm()`: max 40 chars, no digits, every word in a product-vocabulary allowlist, no common first names, no mid-query capitalized words, and no word matching a patient name in the practice's blind index. Everything else is hash only: still countable, not readable. Tradeoff: a new product word ("superbill" before it's in the list) shows up only as a recurring hash until someone adds the word. Readout at `/events`.

- `src/lib/event-privacy.ts`: `queryHash`, `decideNorm`; `src/lib/event-log.ts`: `recordEvents`, `readout`
- `src/components/use-bar-events.ts`: the bar's debounced logger; `src/lib/events-client.ts`: `logEvent`, `logAsk`
- `src/lib/variant.ts`: `getVariant()` (`?variant=` then localStorage, default `suggest`)

**Pages and actions with gates (Slice 2).** A registry (`registry_entries`) holds 20 pages and 11 actions, each with a label, clinician-wording aliases ("insurance" finds Payer settings), an href, and a Gate (permission, plan, feature flag). Registry text isn't PHI, so it's matched on plain trigrams: `registry_terms` holds one row per label/alias with its grams, built by SQL functions that mirror the TypeScript normalizer and kept in sync by a trigger, so an alias edit is searchable as soon as it's written. The registry match joins the same single round trip as patients (one SQL statement returns the clinician's gate context, patient candidates, and registry candidates). Gates are applied server-side before ranking with one pure function, `isVisible(entry, ctx)`, also used by the stub route; a gated item never reaches the response (only a count, `hiddenByGates`). Pages/actions need >= 60% query coverage (patients 34%): the vocabulary is small and full of short words, and a miss falls through to Ask anyway. Adding the registry cost ~0.3 ms of SQL execution; server time stays ~20–30 ms, dominated by the network hop to Neon.

- `src/lib/registry.ts`: `isVisible`, `gateFailure`, `mergeAliases`, `listVisibleEntries`, `getEntry`, `getClinicianContext`
- `src/lib/registry-data.ts`: the hand-written registry (keys are stable; later slices refer to actions by key)
- `/p/[key]?practice=&clinician=`: stub of the existing page or flow, gate-checked again

Seeded differences: Dr. Rivera (psychiatrist) sees Prescriptions and the flag-gated Lab orders beta but not Payer settings; Jamie Lee (therapist) sees no billing, team or settings pages; Pat Owens (admin) sees billing, Payer settings, Team, Integrations but no clinical Notes/Templates/Record session; Dr. Hale (trial practice) has admin rights but not the pro-plan Integrations, Analytics or Connect EHR. Nobody sees the enterprise-only Audit log.

**Ask: Jot action card or answer (Slice 5).** Enter on a strong match (or on a row the clinician moved to) opens it and never calls the model; this is enforced client-side by `decideEnter`. `/api/ask` also skips the model, returning `use_search`, when its own Search says strong and the text doesn't read as a request or question (Enter pressed before Search answered). Otherwise `resolveAsk` does this:
1. It takes the spans that might be a name (request words, product vocabulary, dates and numbers removed: "send maya a depression questionnaire" -> `maya`) and searches each one through the blind index, server-side.
2. It makes **one** schema-validated call (`generateText` + `Output.object`, strict JSON schema, `reasoningEffort: none`).
3. It post-validates the output deterministically.

**What the model sees:** the typed text; today's date; the clinician's visible actions, each with the slots it accepts and their allowed values; visible pages; the labels of pages and actions hidden by gates, so it can say "Payer settings isn't included for your role" instead of inventing a path; and, per name span, opaque refs (`p1`, `p2`) with only "exact name match / similar spelling / weak partial" and "appointment with you today". **No patient names, IDs, MRN, DOB or notes.** The ref-to-ID map never leaves the server. A test asserts that the prompt contains none of these.

**Validation (any failure becomes "not sure", with clickable options):**
- The action must exist and pass `isVisible`. The model is told never to substitute another action. In the first version, an admin asking to send a form got a Schedule appointment card, and this rule fixed it.
- The patient ref must be one we sent. The patient must exist in the practice (`loadPatients`), and the deterministic `resolveSpan` must pick the same patient the model did.
- Enum slots must be a listed value. Dates must be ISO and within the next year. Free-text slots (new patient name, medication) must be typed verbatim.
- Every `typed` value's quote must appear in the text, and every `inferred` value needs a reason.
- Low confidence never becomes a card.

Unset slots are filled from the patient's record (visit type of their last visit with this clinician), then from defaults. Anything still unset says "you'll choose in the flow".

**Patient rule (maya vs maia):** a patient is picked only when the name typed matches exactly one patient's name word and either no patient has a similar-sounding name, or the exact match has an appointment with this clinician today. When two patients go by the same name ("Sam"), Jot always asks, even if one is on today's schedule. So "send maya a depression questionnaire" goes to Maya Thompson for Dr. Rivera, who sees her today. For Jamie Lee it's "not sure: Maya Thompson / Maia Patel". "send maia ..." also asks, because the similar name is the one on today's schedule. When only the patient was ambiguous, the not-sure reply carries the validated card. Picking a patient completes it with no second model call.

The card's "Open in [flow]" goes to `/p/[key]?patient=&prefill=`, and the stub re-checks everything there (the patient is in the practice, the slot belongs to the action, the enum value is allowed). Nothing is sent.

**Latency and cost:**
- Measured on gpt-5.4-mini: model time 1.0–2.2 s with `none` effort (2.5–5.8 s with `low`, for the same answers). About 1,550–1,650 input tokens, of which about 1,400 are a cached prefix after the first call, and 60–130 output tokens.
- Cost per Ask: about $0.0015 uncached and $0.0005–0.0008 cached, at assumed list prices of $0.75 / $4.50 per 1M tokens, with cached input at 10% (`PRICES` in `ask-rules.ts`; override with `OPENAI_PRICE_IN` / `OPENAI_PRICE_OUT`).
- At 10 Asks per clinician per day × 10k clinicians: about $70/day. Asks scale with Enter presses on weak matches, never with keystrokes.

- `src/lib/ask-rules.ts`: pure rules and types (`decideEnter`, `looksLikeRequestOrQuestion`, `extractNameSpans`, `resolveSpan`, `ACTION_SLOTS`, `validateOutput`, `costUsd`)
- `src/lib/jot.ts`: `resolveAsk(input, deps?)` (dependencies are injectable, so tests mock the model and the DB), `buildPrompt`, `OUTPUT_SCHEMA`
- `POST /api/ask {text, practice, clinician}` -> `{result, meta}`: zod, 12 per minute per IP, logs timings and tokens only
- `src/components/use-ask.ts`, `src/components/ask-panel.tsx`: Enter routing, card, answer and not-sure UI with model ms, tokens and cost
- Known limits:
  - A name that is also product vocabulary is only found together with a surname.
  - The span stoplist is hand-made.
  - Answers are grounded only in registry labels and descriptions, not in help articles.

## Hard parts & how I handled them
- Grounding / hallucination:
- Latency:
- Cost at scale (tokens × price × notes/day):
- PHI / HIPAA (synthetic data only here; BAA, logging, retention in prod):

## Quality / evals
_Golden set, scoring method, results._

## Open questions & how I'd find out
| Unknown | How I'd resolve it |
|---|---|

## Path to production
_Week 1 vs month 3._

## Run locally
```bash
cp .env.example .env.local   # add OPENAI_API_KEY, DATABASE_URL, BLIND_INDEX_KEY, PATIENT_DATA_KEY
pnpm install
pnpm db:migrate && pnpm db:seed   # idempotent; seed is synthetic and re-runnable (also seeds the registry)
pnpm db:seed:registry             # registry only; keeps generated aliases, replaces hand-written ones
pnpm test                         # unit tests (vitest)
pnpm dev
```
The seed must run with the same `BLIND_INDEX_KEY` / `PATIENT_DATA_KEY` as the deployment that reads it (prod, preview, and dev share one Neon database here).
