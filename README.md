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

**Adaptive empty bar and A/B variant (Slice 3).** Focusing the empty bar shows sections picked from data, not from the plan. Practice state is derived per request: Established = at least 5 patients and 5 appointments, otherwise Trialer. A paying practice that hasn't imported anyone still needs the ladder; a trial practice that has loaded its caseload doesn't. **Suggest** shows Today (the clinician's visits today, in visit order), Recent (opened patients/pages/actions, newest first, minus anyone already under Today), and **Try next**: actions this clinician has never run, walked in fixed **Setup ladder** order (create patient → record session → send form → schedule → upload prior notes → template → invite team → connect EHR), filtered by the same `isVisible` gate check so gated actions never appear. A Trialer sees Try next first (3 items); an Established practice sees Today, Recent, then a shorter Try next (2). Rungs the practice's data already satisfies are skipped ("Create patient" for a practice with 40 patients is noise). **Blank** shows only a prompt and skips the database. The variant is the one flag in `src/lib/variant.ts`, so the event log's variant tag always matches what was shown. Loader: one SQL statement returns gate context, practice counts, today's schedule, recents, action history and the registry's actions (~20 ms server, dominated by the Neon hop); decryption, gating and `emptyBarSections()` (pure, unit-tested) run in process. Opening an action's flow (the `/p/[key]` stub, after its gate check) upserts `clinician_action_history`, so it drops off Try next. Re-opening within 10 s doesn't count again. "Reset demo history" clears only the current clinician's history and recents (the database is shared with prod) and restores the seeded recents.

- `src/lib/empty-bar.ts`: `classifyPractice`, `SETUP_LADDER`, `emptyBarSections`, `tryNext`; `src/lib/empty-bar-data.ts`: `loadEmptyBar`
- `src/lib/action-history.ts`: `recordActionRun`, `resetDemoHistory`
- `GET /api/empty-bar?practice=&clinician=&variant=`, `POST /api/actions/run {practice, clinician, key}`, `POST /api/demo/reset {practice, clinician}`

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
| Does Suggest beat Blank on trialer activation? | The A/B: compare 7-day ladder completion and `result_selected` from the empty bar, by variant, Trialers only |
| Is "opened the flow" the right definition of "ran an action"? | Prototype records on open; prod should record on flow completion (note saved, form sent). Compare drop-off between open and complete |
| Are the Established thresholds (5 patients, 5 appointments) right? | Plot practice counts against Search vs empty-bar usage; also count notes, which this slice doesn't model |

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
