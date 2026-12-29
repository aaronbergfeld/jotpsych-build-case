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
pnpm db:migrate && pnpm db:seed   # idempotent; seed is synthetic and re-runnable
pnpm test                         # unit tests (vitest)
pnpm dev
```
The seed must run with the same `BLIND_INDEX_KEY` / `PATIENT_DATA_KEY` as the deployment that reads it (prod, preview, and dev share one Neon database here).
