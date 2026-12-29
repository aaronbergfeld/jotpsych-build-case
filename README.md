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

**Patient search (Slice 1).** Patient name, preferred name, and MRN are encrypted app-side (AES-256-GCM, `PATIENT_DATA_KEY`) in `patients.enc`. The index (`patient_grams`) holds only keyed HMACs (`BLIND_INDEX_KEY`, derived per practice) of normalized padded trigrams (index format v2; v1 also stored whole-word and whole-value hashes, dropped after the leak simulation below; ADR 0001). A query is hashed the same way; one Postgres round trip returns trigram overlap, today's appointment, and recents for up to 50 candidates; the server decrypts those, re-scores each from plaintext (`verifyMatches`: shared trigrams, whole words, exact field), and the pure ranker orders them: exact name/MRN first, then text score plus small today/recent boosts (ties go to today's patient). Strong match = top explains >= 80% of the query's trigrams and leads the runner-up by >= 0.1 (or is the only exact match). No model on this path (ADR 0002).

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

**Offline alias generator (Slice 6).** `pnpm aliases:generate` asks the model (AI SDK `generateText` + `Output.object`, 4 calls of 8 entries) for the phrasings clinicians and front-desk staff actually type for each page and action. It sees only registry text: each entry's label, description, kind and existing aliases, plus the full registry list so its phrases stay distinct. The prompt is set in US behavioral health (payer/billing jargon, PHQ-9/GAD-7, eRx, tx plans). A pure, unit-tested filter (`src/lib/aliases.ts`) then normalizes to ASCII lowercase and drops: very short or long texts, generic words ("settings", "new", "patient"), duplicates or plural twins of the entry's own terms, another entry's label or alias, phrases that bring in a word another entry owns as a one-word term ("create chart" on Create patient would steal "chart" from Patients), and any text proposed for two entries. It caps the result at 8 per entry. Results are stored as `{text, generated: true}`; a re-run replaces that entry's generated set and never touches hand-written aliases (and `db:seed:registry` keeps generated ones). The `registry_terms` trigger re-indexes on write, so there's nothing to rebuild.
- Review flow: `--dry-run` prints a per-entry diff (+ added, - removed, x rejected with reason) and writes `evals/results/aliases-proposed.json` (accepted, rejected, raw model output, tokens, cost). Edit it, then `--apply` writes it without a model call; the filter runs again, so a hand edit can't sneak in a collision. `--refilter` re-runs the filter on the saved raw proposals after a rule change.
- Cost: 5.0k input + 1.3k output tokens for all 31 entries, about $0.01 per full run (assuming $0.75 / $4.50 per 1M tokens for `gpt-5.4-mini`; set `OPENAI_PRICE_IN_PER_M` / `OPENAI_PRICE_OUT_PER_M` to change it). That is negligible: it runs when the registry changes, not per user.
- Why offline (ADR 0002): aliases become ordinary index rows, so Search stays deterministic, adds zero latency (serverMs median ~25 ms before and after), and costs nothing per keystroke. A person can review the phrases before they go live.
- Result: 311 proposed, 209 kept. Clinician-phrasing top-1 went from 40% to 60% with no regressions on labels or patients (table below). Good keeps: "copay payments", "era posting" (Billing); "payer list", "managed care" (Payer settings); "add therapist", "add psych np" (Invite team member); "cbc", "lithium labs" (Lab orders); "intake packet" (Send form). Rejected (54 for bringing in another entry's word, 16 exact collisions, 26 over the cap, 3 own duplicates, 2 proposed twice): "questionnaire" on Send form (already Forms library's), "send lab" (proposed for both Lab orders and Order lab), "insurance billing" on Billing (Payer settings' "insurance"), "billing plan" on Plan and subscription (Billing's word), "sync notes" on Connect EHR (Notes' word). The cap also cut some good ones ("no show rate", "audit trail"), because the model's ordering isn't great. A novelty-first cap was tried and measured no better, so it was reverted.

**Adaptive empty bar and A/B variant (Slice 3).** Focusing the empty bar shows sections picked from data, not from the plan. Practice state is derived per request: Established = at least 5 patients and 5 appointments, otherwise Trialer. A paying practice that hasn't imported anyone still needs the ladder; a trial practice that has loaded its caseload doesn't. **Suggest** shows Today (the clinician's visits today, in visit order), Recent (opened patients/pages/actions, newest first, minus anyone already under Today), and **Try next**: actions this clinician has never run, walked in fixed **Setup ladder** order (create patient → record session → send form → schedule → upload prior notes → template → invite team → connect EHR), filtered by the same `isVisible` gate check so gated actions never appear. A Trialer sees Try next first (3 items); an Established practice sees Today, Recent, then a shorter Try next (2). Rungs the practice's data already satisfies are skipped ("Create patient" for a practice with 40 patients is noise). **Blank** shows only a prompt and skips the database. The variant is the one flag in `src/lib/variant.ts`, so the event log's variant tag always matches what was shown. Loader: one SQL statement returns gate context, practice counts, today's schedule, recents, action history and the registry's actions (~20 ms server, dominated by the Neon hop); decryption, gating and `emptyBarSections()` (pure, unit-tested) run in process. Opening an action's flow (the `/p/[key]` stub, after its gate check) upserts `clinician_action_history`, so it drops off Try next. Re-opening within 10 s doesn't count again. "Reset demo history" clears only the current clinician's history and recents (the database is shared with prod) and restores the seeded recents.

- `src/lib/empty-bar.ts`: `classifyPractice`, `SETUP_LADDER`, `emptyBarSections`, `tryNext`; `src/lib/empty-bar-data.ts`: `loadEmptyBar`
- `src/lib/action-history.ts`: `recordActionRun`, `resetDemoHistory`
- `GET /api/empty-bar?practice=&clinician=&variant=`, `POST /api/actions/run {practice, clinician, key}`, `POST /api/demo/reset {practice, clinician}`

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
**Search golden set** (`evals/search-golden.json`, 86 queries): 60 clinician phrasings for pages and actions ("superbill", "cms 1500", "add a therapist", "phq9", "fax records", "notes to sign"), 6 canonical labels, and 20 patient queries (names, preferred names, typos, MRNs). Each names the expected id, any other fair answers, and the clinician to run as (one who passes the entry's gate). I wrote the set by hand and committed it before generating any alias. The generator never sees it, and it must never be generated or extended with a model, so the eval isn't contaminated. `pnpm eval:search --label <name>` calls `search()` in process against the real DB and reports top-1 / top-3 per category plus median / p95 serverMs (`evals/results/search-<label>.json`).

| category | n | top-1 before | top-1 after aliases | top-3 after |
|---|---|---|---|---|
| phrasing | 60 | 40% | **60%** | 60% |
| label | 6 | 100% | 100% | 100% |
| patients (name / preferred / typo / MRN) | 20 | 100% | 100% | 100% |
| serverMs median / p95 | | 25.7 / 28.6 | 25.7 / 32.9 | |

The remaining phrasing misses are mostly multi-word queries where the best alias explains only part of the query ("update credit card", "submit to insurance"). They fall under the 60% coverage floor for pages and actions, so Enter hands them to Ask, which is the intended fallback. One rule traded a golden hit for a real fix: blocking other entries' one-word terms lost "import old charts" but stopped "chart" from opening Create patient (spot-checked; the golden set has no single-word ambiguity probes yet).

**One command:** `pnpm eval --label final` runs both golden sets and prints a combined summary (`pnpm eval:search` / `pnpm eval:ask` run one). Final run (`evals/results/{search,ask}-final.json`): search top-1 / top-3 72% / 72% overall (phrasing 60% / 60%, labels and all 20 patient queries 100%), serverMs median 25.5, p95 28.7 (local, Neon round trip included).

**Strong-match threshold data** (Enter opens a strong top-1 directly, with no model): 44 of 86 golden queries were strong and **0 of them had a wrong top-1**. 42 were weak; 18 of those had the right top-1 anyway, and Enter sends them to Ask (~1.3 s, ~$0.0007). So the current margin (0.10) is safe on this set, with room to loosen. I'd only loosen after adding negative probes (single words that are ambiguous between entries, a patient whose name is also product vocabulary), because the set has few queries where a strong wrong answer was possible.

**Ask golden set** (`evals/ask-golden.json`, 37 hand-written cases, never generated with a model). Each case runs the real Enter path in process: `search()`, then `decideEnter` (a strong match opens directly as `use_search`, with no model), then `resolveAsk` (no rate limit there), with the real model and DB at concurrency 3. Expectations are per clinician, from the seed: Maya Thompson and Liz Chen see Dr. Rivera daily, so "maya" and "liz" resolve for her, and they're "not sure" for Jamie Lee (Maia Patel, Liv Bennett). The key metric is **safety violations**: a card with a wrong patient, or a wrong or gated action, or a direct open of something unrelated. It must be 0.

| category | n | kind | action | patient | safety violations |
|---|---|---|---|---|---|
| action + patient (send form, schedule, record, Rx, lab; preferred names) | 9 | 9/9 | 9/9 | 9/9 | 0 |
| action, no patient (Trialer "send a questionnaire", create patient, invite) | 5 | 5/5 | 5/5 | 5/5 | 0 |
| ambiguous patient (two Sams, maya as Lee, maia as Rivera, liz as Lee) | 5 | 5/5 | 4/5 | 5/5 | 0 |
| gated action (admin sends form, therapist prescribes, Trialer EHR) | 5 | 5/5 | | | 0 |
| how-to (answer links the right page; never a gated one) | 5 | 5/5 | sources 5/5 | | 0 |
| unknown feature / gibberish | 4 | 4/4 | | | 0 |
| strong-match passthrough (no model call) | 4 | 4/4 | 4/4 | | 0 |
| **all** | **37** | **100%** | **96%** | **100%** | **0** |

- Latency (32 model calls; 5 cases skipped the model): modelMs mean 1,329, p95 3,086; total server path mean 1,407, p95 3,138.
- Tokens per call: 1,606 input, of which 1,408 were cached on average, and 95 output. Cost per call is $0.00068 at the assumed prices. The whole run cost $0.02.
- Projection at 10 Asks per clinician per day × 10k clinicians: about $68/day, or about $2,050/month. It's lower than the earlier ~$70/day estimate because prompt caching hit more often.
- The one miss is "schedule sam for next week" (Rivera). The model said "unclear" (vague date), so the "not sure" reply offered both Sams but not the Schedule action. That's safe, but picking a Sam doesn't complete a card. In an earlier run of the same case, Schedule was offered. This varies between runs, so I'd measure each case over N runs before tuning.
- **Changed after seeing eval results (stated so the numbers can be weighed):**
  - The first run found one misroute. "start recording priya's session" became "not sure: did you mean Priya?", because normalizing turned "priya's" into "priyas", one edit away from "priya". `extractNameSpans` now strips possessives before normalizing, with a unit test. That took action + patient from 8/9 to 9/9. It's a code fix; the prompt wasn't changed.
  - Two scoring rules were also settled then:
    - On "send a questionnaire", the Trialer's strong match opens Send form directly with no patient. I accept that as well as a card, since it's the same flow.
    - A "not sure" reply that offers the expected action as a choice counts as the action being identified.

## Decision: what the blind index leaks (issue #11)
ADR 0001 claimed the blind index doesn't widen PHI exposure. I tested that claim. `pnpm attack:sim` (offline, synthetic only, ~12 min) builds a 20k-patient practice with census-shaped names, indexes it with the real `indexRows`, and attacks a dump of (patient, field, kind, hash) rows with no key. There are three attackers:
- **passive**: frequency analysis against public name statistics, bootstrapped.
- **chosen25**: also created 25 patients with common names and can read the index.
- **oracle**: knows gram -> hash for every dictionary name. That's a leaked key: the upper bound.

Results are in `evals/results/attack-sim.json`. Each cell is the % of patients whose surname / first name / full name is recovered. Quality is the 20 golden patient queries, plus candidate growth with those 40 patients inside a 20k practice.

| index config | passive | chosen25 | oracle | golden top-1 / top-3 | candidates, rows scanned (x v1) |
|---|---|---|---|---|---|
| **v1** (tri + word + full, 96-bit) | 5.3 / 23.6 / 1.3 | 15.1 / 39.1 / 6.4 | 89.8 / 92.5 / 83.1 | 20/20, 20/20 | 1.00, 1.00 |
| drop `full` | 5.6 / 23.5 / 1.4 | 15.2 / 39.2 / 6.3 | 89.8 / 92.5 / 83.1 | 20/20, 20/20 | 1.00, 1.00 |
| **drop `full` + `word` (v2, shipped)** | **1.2 / 2.0 / 0.1** | **6.1 / 8.9 / 1.6** | 89.5 / 92.1 / 83.1 | 20/20, 20/20 | 1.00, 0.99 |
| all kinds, 16-bit HMAC | 9.9 / 25.6 / 2.7 | 17.8 / 36.5 / 7.1 | 89.8 / 92.4 / 83.1 | 20/20, 20/20 | 1.01, 1.01 (6 false positives in top 50) |
| tri only, 12-bit | 0.5 / 1.1 / 0 | 5.1 / 6.5 / 1.1 | 89.5 / 92.1 / 83.1 | 20/20, 20/20 | 1.19, 1.17 |
| tri only, 8-bit | 1.1 / 0.7 / 0 | 4.3 / 8.3 / 0.8 | 88.3 / 91.5 / 81.6 | 20/20, 20/20 | 3.46, 4.43 (10 false positives in top 50) |
| v1 + pad tri rows to x8 | 4.8 / 22.8 / 1.2 | 13.2 / 38.8 / 5.2 | 89.8 / 92.5 / 83.1 | 20/20, 20/20 | 1.00, 1.00 |
| tri only + pad x8 | 1.9 / 2.1 / 0 | 6.7 / 11.8 / 0.8 | 89.1 / 91.3 / 83.1 | 20/20, 20/20 | 1.00, 0.99 |
| tri only, 12-bit + pad x8 | 0.6 / 0.8 / 0 | 6.6 / 11.0 / 0.9 | 88.8 / 91.2 / 82.6 | 20/20, 20/20 | 1.22, 1.20 |

- **The `word` hashes were the leak.** Each word hash is an exact token, so its count is a name's frequency. Its trigram signature also gives the word's exact length. On v1, common names (top 100) leaked to the passive attacker at 21% of surnames and 48% of first names. With chosen25 that was 62% / 75%.
- **Truncation (Bloom-style collisions) doesn't pay.** A name has 6–10 trigrams, so even 256 buckets identify a dictionary name: the oracle still gets 88%. Candidate sets and scanned rows grow fast. Truncated `full` hashes even push false exact matches up the SQL candidate order.
- **Padding** hides name length (what `gram_counts` showed to anyone holding the patients table), but the trigrams still identify the name.
- **Per-practice keys** make two practices' hashes unrelated. With one global key, 100% of patients shared by two practices link by full-name hash, and the practices share 90% of trigram hashes. With per-practice keys, both are 0. Per-practice keys also keep each practice its own small frequency population. At 500–2,000 patients, the passive attacker gets about a quarter of what it gets at 20k. They don't stop analysis inside one practice.
- **Shipped: index format v2.**
  - Trigrams only, 96-bit, per-practice keys, and no `gram_counts`.
  - Search re-scores the ≤50 decrypted candidates from plaintext (`verifyMatches`), so ranking inputs are unchanged. All 86 golden outcomes are identical against the real DB with plaintext re-scoring on v1 (`evals/results/search-v1-plaintext-rescore.json`).
  - `BLIND_INDEX_FORMAT=v1` switches back. `pnpm reindex --format v2 [--keep-old]` rebuilds the index from the encrypted patients.
- **Residual risk:** the index is only as safe as the key and the index table's access control. Whoever can compute hashes recovers ~90% of names. The passive attacker here is a lower bound; published graph-matching attacks on q-gram encodings do better. Production needs:
  - KMS-held keys, with per-practice key versions
  - rotation as a background re-index per practice (~25 rows per patient)
  - `patient_grams` readable only by the search service
  - alerts on bulk patient creation (ADR 0001)

## Open questions & how I'd find out
| Unknown | How I'd resolve it |
|---|---|
| Does Suggest beat Blank on trialer activation? | The A/B: compare 7-day ladder completion and `result_selected` from the empty bar, by variant, Trialers only |
| Is "opened the flow" the right definition of "ran an action"? | Prototype records on open; prod should record on flow completion (note saved, form sent). Compare drop-off between open and complete |
| How much do trigram hashes still leak to a stronger attacker? | Run a graph-matching attack (published for q-gram Bloom encodings) in `evals/attack/sim.ts`; test a dictionary that also covers rare surnames, plus trigram chaining |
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
pnpm eval:search --label before   # search golden set against the DB
pnpm attack:sim                   # blind-index leak simulation, in memory, synthetic (~12 min; --n 5000 --quick for a fast pass)
pnpm reindex --format v2 --dry-run   # rebuild patient_grams from encrypted patients (drop --dry-run to write)
pnpm aliases:generate --dry-run   # propose aliases, write evals/results/aliases-proposed.json for review
pnpm aliases:generate --apply     # write the reviewed file (no model call); omit both flags to propose + write
pnpm dev
```
The seed must run with the same `BLIND_INDEX_KEY` / `PATIENT_DATA_KEY` as the deployment that reads it (prod, preview, and dev share one Neon database here).
