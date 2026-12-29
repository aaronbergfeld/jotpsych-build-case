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

**Pages and actions with gates (Slice 2).** A registry (`registry_entries`) holds 20 pages and 11 actions, each with a label, clinician-wording aliases ("insurance" finds Payer settings), an href, and a Gate (permission, plan, feature flag). Registry text isn't PHI, so it's matched on plain trigrams: `registry_terms` holds one row per label/alias with its grams, built by SQL functions that mirror the TypeScript normalizer and kept in sync by a trigger, so an alias edit is searchable as soon as it's written. The registry match joins the same single round trip as patients (one SQL statement returns the clinician's gate context, patient candidates, and registry candidates). Gates are applied server-side before ranking with one pure function, `isVisible(entry, ctx)`, also used by the stub route; a gated item never reaches the response (only a count, `hiddenByGates`). Pages/actions need >= 60% query coverage (patients 34%): the vocabulary is small and full of short words, and a miss falls through to Ask anyway. Adding the registry cost ~0.3 ms of SQL execution; server time stays ~20–30 ms, dominated by the network hop to Neon.

- `src/lib/registry.ts`: `isVisible`, `gateFailure`, `mergeAliases`, `listVisibleEntries`, `getEntry`, `getClinicianContext`
- `src/lib/registry-data.ts`: the hand-written registry (keys are stable; later slices refer to actions by key)
- `/p/[key]?practice=&clinician=`: stub of the existing page or flow, gate-checked again

Seeded differences: Dr. Rivera (psychiatrist) sees Prescriptions and the flag-gated Lab orders beta but not Payer settings; Jamie Lee (therapist) sees no billing, team or settings pages; Pat Owens (admin) sees billing, Payer settings, Team, Integrations but no clinical Notes/Templates/Record session; Dr. Hale (trial practice) has admin rights but not the pro-plan Integrations, Analytics or Connect EHR. Nobody sees the enterprise-only Audit log.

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
