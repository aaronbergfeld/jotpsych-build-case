# JotPsych build case: the Home bar

**Live:** https://jotpsych-build-case.vercel.app (no sign-in; switch clinician and practice in the header) · **Repo:** https://github.com/aaronbergfeld/jotpsych-build-case · **Video:** _TBD_

One input on Home that finds patients, pages and actions as you type, and hands requests and questions to Jot on Enter. It is the smallest version that sits on a foundation the team can keep building on. Everything here runs on synthetic data.

## Problem

JotPsych has a lot of capability that clinicians don't find, and no single place to say what they want.

- **Search is fragmented.**
  - Seven separate fields find patients, through five different pieces of search code (deck p5).
  - Home has no search box.
  - The command palette finds only reports, or the sections of one chart (deck p12).
- **Patient search can't do what clinicians expect.** Names are stored encrypted and matched by exact hash pieces, so search can't rank results, forgive a misspelling, or match a preferred name (deck p39–40; meeting ~08:50).
- **Two users feel this differently.**
  - A **Trialer** opens an empty practice: no patients, no notes, no appointments. A blank search box gives them nothing to act on, and the team called that empty state possibly the most important part (meeting ~33:40–34:50). The underlying worry is that people see JotPsych as only a scribe (meeting ~31:00–33:40).
  - An **Established practice** wants to reach a patient or page fast. For them the current search is the obstacle (deck p5, p12).

What a quick read misses: the meeting spent most of its time on *what* the bar should find. The harder product question is **when the bar should search and when it should hand off to Jot** (meeting ~14:30–15:10, ~17:27, ~30:12). Get that wrong and you either pay seconds and dollars on every keystroke, or ship a search box that can't handle "send maya a PHQ-9".

## The bet

**One bar, two modes the clinician never picks, on one real index.**

1. **Search on every keystroke.**
   - Deterministic, ranked and instant: about 26 ms server time on the demo DB, and 13 ms p50 of DB time at 100k patients.
   - One index holds patients, pages and actions. Each page and action passes its gates (role, plan, feature flag) before ranking.
   - No model on this path (ADR 0002).
2. **Ask on Enter**, when the match is weak or the text reads as a request.
   - One schema-validated model call returns either a short answer, or one **action card**: the action, the patient, and pre-filled values, each showing where it came from.
   - Opening the card starts the product's *existing* flow, pre-filled. The bar sends and writes nothing.
3. **An empty bar that adapts to the practice.**
   - A Trialer sees **Try next**: actions they've never run, from a fixed setup ladder.
   - An established clinician sees today's patients in visit order, then Recent.
   - A Suggest/Blank flag runs the A/B test the team asked for (meeting ~38:30).

Why this is the right first version:
- **It's the routing decision, built for real.** Search vs Jot is the question the team kept returning to. The prototype answers it with a rule that is measured: 44 of 86 golden queries open directly, 0 of them wrong.
- **It sits on the foundation engineering asked for.** That's a proper search index, not more queries stitched together (meeting ~26:50–27:30). Adding notes or help articles later means adding rows and a ranker weight, not new search code. That meets the team's goal of not having to rebuild it later (meeting ~18:00).
- **It fixes the PHI constraint instead of working around it.**
  - A keyed **blind index** of name trigrams lets encrypted names be ranked, typo-tolerant and preferred-name aware.
  - We then measured how much that index leaks and cut the leak by about 10×. Details are under "Decision: what the blind index leaks".
- **It's the 80/20 of a clinician's day.**
  - Reaching today's next patient is one keystroke.
  - A misspelled or nicknamed patient is still found.
  - "where do I change insurance" lands on the right settings page.
  - A request becomes a pre-filled form, never a sent message.

## What I deliberately left out

| Cut | Why |
|---|---|
| Jot executing actions, or rendering forms in a side panel | The team sized the sentence-to-filled-form drawer as extra large (meeting ~09:30–10:18). The deck shows 36 of 131 cataloged actions send something outside JotPsych, and 19 of those can't be undone (deck p47–49). Handing off to the existing flow, pre-filled, gets most of the value with no new write path. Execution is a later step on the same action registry. |
| Searching note text, documents, template sections and help articles | The team scoped V1 to patients, actions and pages, and flagged content search as a different, much harder ranking problem (meeting ~23:40–25:55). How-to questions go to Ask instead, grounded in page descriptions. |
| Help-guide answers (article index, answer cards) | The deck's help track needs the published guide indexed (deck p105). Ask answers from registry pages today and says "I don't see that feature" rather than inventing one. |
| Saved chats rail | Not needed to prove routing (meeting ~10:20–11:40). |
| Patient focus across pages, and a patient picker inside the bar | Deck p92–93 and p100. Useful, but it's navigation polish on top of the index, not the hard part. |
| Grid of action buttons on Home; moving the Record button | The team didn't want a giant action grid (meeting ~39:08–39:40). Try next covers discovery with three rows. |
| Real auth, multi-tenant admin, production key management | A clinician switcher stands in for auth. Keys are env vars, and the KMS and rotation design is in ADR 0001. |
| Pixel-faithful JotPsych UI | Not graded, and not the hard part. |

## Where I departed from the team, and why

- **Building the index now.** One voice preferred no new search work in V1, using only existing tooling (meeting ~20:40). I built the index, but only for V1's own data (patients, pages, actions). The next additions are then rows, not a rebuild. That serves both the goal of not rebuilding later (meeting ~18:00) and engineering's view that the fix is a proper search index (meeting ~26:50).
- **Actions are in V1.** The deck's V1 finds pages and patients (deck p105). The meeting scoped V1 as patients, actions and surface areas (meeting ~25:23). I followed the meeting, because Try next and Ask both need actions in the index, and actions are what show a Trialer the product is more than a scribe.
- **Hand off, don't fill a side panel.** The deck's action track has Jot fill a form in a side panel, with a confirm step and an audit record (deck p94, p105). I stop one step earlier: an action card that opens the existing flow pre-filled. The reasons are the extra-large sizing and the irreversible outbound actions (see Cuts). The card already carries per-value sources, so the deck's version can be built on top later.
- **The empty bar depends on practice state, not one default.** The deck's default puts the bar over today's cards (deck p99), which assumes a busy practice. A Trialer has no cards, so they get Try next first. An established practice still gets Today first.
- **The model never reads the chart.** The deck's action track has the model fill fields from the request and the chart (deck p105).
  - Here the model sees only the typed text, plus opaque refs (`p1`, `p2`) with match quality: no patient names, IDs, MRNs, dates of birth or chart data. A test checks this.
  - Values from the record, such as the visit type, are filled in code after the model answers.
  - Why: less PHI leaves JotPsych on each call, and the model can't choose a patient it wasn't offered. Choosing among refs is all the routing needs.
  - The same rule applies elsewhere: the event log never stores raw query text, and the blind index dropped its whole-word and whole-name hashes after the leak simulation.

## How it works
```
keystroke ─▶ /api/search ─▶ one SQL round trip ───────────────────▶ ranker ─▶ grouped results + strength
               │              ├ patients: keyed trigram hashes (blind index, v2), rarest grams first
               │              ├ pages/actions: registry_terms (label + aliases), gates checked server-side
               │              └ boosts: today's appointment, recents
               └ decrypt ≤50 candidates in process, re-score from plaintext

Enter ─▶ strong match? ── yes ─▶ open it (no model)
            │ no / reads as a request
            ▼
         /api/ask ─▶ name spans → Search → opaque refs ─▶ ONE model call (schema) ─▶ deterministic validation
                                                                              ├ answer (links visible pages)
                                                                              ├ action card → /p/<flow>?prefill=…
                                                                              └ not sure + options (never a guess)
```

**Patient search (Slice 1).** Patient name, preferred name, and MRN are encrypted app-side (AES-256-GCM, `PATIENT_DATA_KEY`) in `patients.enc`. The index (`patient_grams`) holds only keyed HMACs (`BLIND_INDEX_KEY`, derived per practice) of normalized padded trigrams (index format v2; v1 also stored whole-word and whole-value hashes, dropped after the leak simulation below; ADR 0001). A query is hashed the same way; one Postgres round trip returns trigram overlap, today's appointment, and recents for up to 50 candidates; the server decrypts those, re-scores each from plaintext (`verifyMatches`: shared trigrams, whole words, exact field), and the pure ranker orders them: exact name/MRN first, then text score plus small today/recent boosts (ties go to today's patient). Strong match = top explains >= 80% of the query's trigrams and leads the runner-up by >= 0.1 (or is the only exact match), and never for a query under 3 letters/digits (#13). No model on this path (ADR 0002).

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

- **Routing, with no model on the keystroke path.**
  - The strong/weak rule decides whether Enter opens a result or asks Jot.
  - On the 86 golden queries it makes 0 wrong direct opens.
  - #13 swept 2,048 settings against a separate held-out set, written by hand and committed before the sweep. It kept the current rule and added a guard: queries under 3 characters never open directly.
  - Loosening the rule further would save about $14/day in unneeded Asks, but nothing validates it yet (see the #13 section).
- **Grounding and hallucination.**
  - The model only picks from what we send: visible actions, visible pages, and opaque patient refs.
  - Every output is re-checked in code before it becomes a card:
    - the action exists and passes its gates
    - the patient ref was one we sent, the patient exists in the practice, and the deterministic name rule agrees
    - enum and date values are valid
    - every "you typed" value's quote is really in the text
  - Any failure becomes "not sure" with options.
  - The Ask eval had 37 cases and **0 safety violations**: no card with a wrong patient or a gated action.
- **Latency.**
  - Search: about 26 ms server time on Neon, most of it the network hop.
  - At 100k patients the first SQL took 134 ms p50 and 296 ms p95. After tuning it takes 12.6 ms p50 and 33.5 ms p95, with the same accuracy. The fixes were a two-stage rare-gram lookup driven by gram frequencies, a covering index, and no per-candidate rescans.
  - Ask: about 1.4 s mean and 3.1 s p95, paid only on Enter.
- **Cost at scale.**
  - Search costs $0 per keystroke.
  - Ask costs about $0.0007 per call with prompt caching. At 10 Asks per clinician per day across 10k clinicians that's about $68/day, or about $2k/month. Asks scale with Enter on weak matches, never with typing.
  - The alias generator costs about $0.01 per full run.
  - Index storage is about 5.8 KB per patient, so 45–58 GB of index for 10M patients.
  - Key rotation takes about 1.3 ms per patient.
  - Prices are assumed list prices for `gpt-5.4-mini` and are configurable through env.
- **PHI and HIPAA.**
  - Synthetic data only.
  - Names are encrypted at rest. The index holds only keyed hashes, with a separate key per practice, and that key can be rotated without downtime.
  - The model never sees identifiers.
  - Events store hashes, plus readable text only for zero-result queries that pass an allowlist and a patient-name check.
  - Production would need a BAA with the model provider, keys in a KMS, `patient_grams` readable only by the search service, and alerts on bulk patient creation (ADR 0001).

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

**Strong-match threshold data** (Enter opens a strong top-1 directly, with no model): 44 of 86 golden queries were strong and **0 of them had a wrong top-1**. 42 were weak; 18 of those had the right top-1 anyway, and Enter sends them to Ask (~1.3 s, ~$0.0007). So the current margin (0.10) is safe on this set, with room to loosen. I'd only loosen after adding negative probes (single words that are ambiguous between entries, a patient whose name is also product vocabulary), because the set has few queries where a strong wrong answer was possible. **Calibrated in #13, see the next section.**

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

## Decision: strong-match threshold (#13)
**Result: kept coverage 0.8 / margin 0.1 / exact rule. Added one guard: a query under 3 letters/digits is never strong.** The sweep found cheaper settings on the golden set, but the held-out set can't vouch for them.

- **Held-out probe set first** (`evals/search-holdout.json`, 33 queries, written by hand from the seed and committed *before* the sweep, commit 2ec0ac0): 8 ambiguous single words ("chart", "team", "settings", "report"), 11 near-duplicate patients ("maia", the two Sams, "liz"/"liv" as Lee, "jon smith", "chen"), 7 common-name prefixes ("ma", "jo", "dan", "rob", "thom"), and 7 requests or questions. 16 are `expectWeak`: opening anything on Enter would be wrong. A strong result on one of those counts as dangerous, the same as strong-but-wrong.
- **Sweep** (`pnpm eval:strength`): runs search once per query, then recomputes strong/weak offline for 2,048 rule settings: coverage 0.6–0.95, margin 0–0.2, exact rule on/off, separate patient vs page/action coverage, guard on/off. Cost = 50 × dangerous + 1 × unneeded Ask (weak, but the top-1 was right). Full grid: `evals/results/strength-sweep.json`.

| rule (exact rule on, guard on unless noted) | golden strong | golden wrong | golden unneeded Asks | held-out strong | held-out dangerous | cost |
|---|---|---|---|---|---|---|
| cov 0.60, margin 0.1 | 59 | **1** ("begin session" → Schedule appointment) | 4 | 16 | 1 | 54 |
| cov 0.65, margin 0.1 (sweep optimum) | 53 | 0 | 9 | 16 | 1 | 9 |
| cov 0.70, margin 0.1 | 48 | 0 | 14 | 16 | 1 | 14 |
| cov 0.75, margin 0.1 | 45 | 0 | 17 | 16 | 1 | 17 |
| **cov 0.80, margin 0.1 (shipped)** | **44** | **0** | **18** | **16** | **1** ("report") | **18** |
| cov 0.80, margin 0.1, no guard (before) | 44 | 0 | 18 | 17 | 2 ("report", "ma") | 18 |
| cov 0.80, margin 0.075 | 44 | 0 | 18 | 17 | 2 (+ "dan") | 18 |
| cov 0.80, margin 0.05 | 44 | 0 | 18 | 20 | 5 (+ "sam", "dan", "rob", "thom") | 18 |
| cov 0.90, margin 0.1 | 40 | 0 | 22 | 16 | 1 | 22 |

- **What the data says:**
  - At coverage 0.8, margin (0.025–0.2) and the exact rule change nothing on golden; coverage is the only lever there. But the held-out set shows margin is what keeps bare prefixes and the two Sams from opening a chart: below 0.1, dangerous opens show up fast ("dan" leads by 0.083, "sam" by 0.052). So margin stays at 0.1.
  - **"ma" opened Maya Thompson directly** under the old rule: full coverage, and the boosts gave her a 0.165 lead. No threshold fixes that without breaking real queries, so the fix is a rule: a query under 3 letters/digits is never strong. It changes nothing on golden (every query there has ≥ 3), and "liz", "liv" and "sam ortiz" still open.
  - **"report" → Practice analytics** stays strong under every setting. It is the only result, matched through the alias "reports", with full coverage and no runner-up. Nothing in the rule's inputs separates it from golden's "copay" → Billing, so no setting reaches 0 dangerous on held-out. The fix belongs in the registry (an alias decision), not the threshold. It is also the mildest kind of wrong open: a read-only page, not a chart.
  - **Why not ship cov 0.65.** It halves golden's unneeded Asks (18 → 9). But it sits 0.035 above the one known wrong open ("begin session", coverage 0.615). And every held-out probe has coverage ≥ 0.78 or no result, so the held-out set never tests the 0.6–0.8 band where the change acts. That would mean tuning on golden and validating on nothing, so I kept 0.8. Per-kind floors bought nothing either: the best per-kind setting ties the uniform one.
- **Ask savings forgone:** On golden, 42 of 86 queries are weak, so Enter asks Jot. Going to cov 0.65 would remove 9 of those 42 Asks (21%). At the README's figure ($0.00068/call, ~$68/day at 10 Asks × 10k clinicians), that is about **$14/day (~$430/month)** plus ~1.3 s per affected Enter. The guard itself costs about nothing (only Enter on a 1–2 character query asks instead of opening). One wrong chart opened costs far more than $14/day, so I'd rather earn that saving with data than guess it.
- **Evals after the change** (`evals/results/{search,ask}-strength-guard.json`): search golden is unchanged (44 strong, 0 wrong, 18 unneeded Asks). Held-out: 16 strong, 1 dangerous ("report"). Ask: 37 cases, **0 safety violations**, kind 100%, action 96% (same known "schedule sam for next week" miss), $0.03 run.
- **What would retune it in production** (all from the `events` table, per rule version):
  - **back-out rate after a direct open:** `result_selected` via `enter` on a strong match, followed within ~10 s by another `bar_opened` or `query_typed`. That is the real strong-but-wrong rate, and it is the gate for lowering coverage.
  - **Ask rate by trigger:** `ask` events with `via` = `weak_match`, then whether the Ask landed on the same entry search had ranked first (the unneeded-Ask rate, i.e. the savings above).
  - **zero-result rate:** `zero_results`, which says whether a miss is a threshold problem or an alias problem.
  - To lower coverage, first add held-out probes in the 0.6–0.8 band (paraphrases whose best alias explains part of the query), then shadow-log the would-be-strong decision at 0.7 next to the live one and compare back-out rates before switching.

## Search at scale (#10): 100k patients in one practice
The demo has 40 patients, so its latency says nothing about scale.
- `pnpm bench:seed` builds 1k / 10k / 100k-patient practices side by side on a **local** Postgres 17 (docker; the script refuses Neon URLs).
  - Names: Zipf-weighted common US first names and surnames, plus a generated long tail.
  - ~18% have a preferred name, mostly nicknames. MRNs are unique.
  - The 40 demo patients are included as golden targets.
  - Everything is indexed with the real `indexRows`, in the active format (v2 by default).
- `pnpm bench:search` runs the real `search()` through `pg`: the 20 golden patient queries plus 280 generated ones per scale (full name, one-edit typo, first or preferred name + 4-letter surname prefix, preferred name, MRN, surname only, 2 letters).
  - Top-3 counts any patient with the same name as correct, since two "Maria Garcia"s can't be told apart by name.

**DB time per query, ms** (p50 / p95 / p99; warm cache, local; Neon adds its network round trip):

| patients | before (old SQL, v1 index) | after, v1 index | after, v2 index (default since #11) | top-3: before / v1 after / v2 after |
|---|---|---|---|---|
| 1k | 3.7 / 5.8 / 6.6 | 5.2 / 6.3 / 6.7 | 4.8 / 5.8 / 5.9 | 220 / 220 / 220 of 220 |
| 10k | 14.9 / 28.6 / 31.4 | 8.1 / 13.1 / 13.6 | 7.2 / 11.2 / 12.0 | 220 / 220 / 220 |
| 100k | 133.9 / 295.6 / 379.5 | **12.7 / 30.5 / 50** | **12.6 / 33.5 / 44.2** | 213 / 215 / 215 |

- Total server time (DB + decrypt + rank) at 100k: p50 137 → 15.5 ms.
- At 100k the tail is 2-letter queries (p95 44–51 ms). No other category is above 33 ms at p95.
- Results: `evals/results/bench-search-{before,step1-subplan,step2-covering-pk,after,after-v2}.json`. Plans: `bench-explain-*.txt`.

**What EXPLAIN showed, and the fix for each (in order, measured at 100k):**
1. **Each of the 50 candidates rescanned the whole `hits` CTE** to build its match list (50 loops × 62k rows, 160 ms of a 400 ms query). Matches are now aggregated once. p50 134 → 66 ms. Since #11, the SQL returns only ids, ciphertext and boosts: matches are re-derived from plaintext.
2. **Every posting was a heap fetch**: `kind` wasn't in the primary key, so the lookup read 120k buffers. The PK now `include (kind)`, so the lookup is an index-only scan. p50 66 → 38 ms.
3. **Common grams dominate.** "Michael Smith" reads 150k postings, mostly from grams like `"  m"`, `" mi"`, `"ith"`. New table `gram_df(practice_id, gram, df)` is kept exact by statement-level triggers. Search now works in two stages:
   - Stage 1 probes only the query's grams with df ≤ 2,000, plus its 4 rarest grams. It keeps the best 200 patients, plus today's and recent patients.
   - Stage 2 counts the skipped common grams for just those candidates, with one `patient_id` index probe each. The 50 to decrypt are then cut by the ranker's own formula (coverage, precision when known, today/recent boost).
   - The probe reads a median of 4.8k postings instead of 40k. p50 38 → 12.7 ms.
   - When no gram is skipped (a small practice, or the 40-patient demo), stage 2 doesn't run, and results equal the single-stage lookup.
- Knobs were chosen with a sweep at 100k (`--pre --cap --min`, run on v1 and an earlier stage-2 variant):
  - A pre-limit of 100 was faster (p50 8.9) but lost a golden typo ("lindquist"). 400 cost +6 ms p50 for nothing.
  - Probing only the 2 rarest grams cut p99 to 17 ms but lost 5 common-name prefix queries.
  - Cap 500 lost typos; cap 5000 was slower.
  - On v2, probing the 6–8 rarest grams cost +3–6 ms p50 for no accuracy gain.
  - Sending all 200 stage-1 candidates to plaintext re-scoring made the DB faster but cost +5–10 ms of decrypting, with the same accuracy.
- Two planner traps:
  - The stage-2 lookup is written `array[gram] <@ $grams`, so Postgres can't pick the gram-leading PK. That PK path costs one descent per gram per patient: 130 ms for 1,000 candidates.
  - Per-candidate totals are joined through a small CTE, so Postgres doesn't hash-join all 111k patient rows.
- **Accuracy at 100k:** 5 misses after tuning, in both formats.
  - 4 of them also miss with an exhaustive candidate set: the ranker itself prefers a closer real name. For example, "Micheal Smith" scores higher against Michelle Smith than against Michael Smith. Trigram overlap is weak on transpositions in common names. The fix is a ranker change (an edit-distance tiebreak on the decrypted candidates), not an index change.
  - The 5th miss is a real stage-1 loss: "Jamse Johnson" on v1, "Liam Anderson" on v2. Every gram of "liam" also occurs in William, so stage 1's 200 fill up with William Andersons. v1's whole-field hash used to rescue that query. That's the scale cost of #11's trigram-only index.
  - The "before" figure of 213 used a stricter rule for prefix queries, which didn't accept a preferred-name match. Its extra misses ("Mary smit") were preferred-name Mary Smiths, so before and after accuracy are effectively equal.
- **Small practices pay ~1–1.5 ms more** at 1k (p50 3.7 → 4.8–5.2): more CTEs to plan. That's the price of one plan for every size.
- **Shipped to prod:** `db/migrations/0003_search_scale.sql` (PK with `include (kind)`, `gram_df` + triggers + backfill) and the new SQL.
  - After migrating the shared Neon DB (still a v1 index), `pnpm eval:search` was unchanged: 62/86 top-1, the same ids in every top 3, same strong/weak split.
  - Checked before and after merging #11: `evals/results/search-after-0003{,-merged}.json`.
  - The migration is backward compatible with the old SQL.

**Storage** (whole bench DB, 111k patients, tables grown by inserts):
- `patient_grams` before (v1): 30.5 rows and 6.9 KB per patient.
- `patient_grams` after (v2): 24.9 rows and 5.8 KB per patient (heap 2.1 KB, PK 3.3 KB, patient_id index 0.36 KB).
- A freshly rebuilt v1 PK is ~40% smaller than a grown one (v1 total 5.5 KB per patient after the rebuild).
- `gram_df` under v2 is tiny: distinct trigrams saturate at ~4.4k per practice (49 MB under v1, where word/full hashes are distinct per name).
- `patients` row: ~0.3–0.4 KB per patient.
- **Projection, 5k practices × 2k patients = 10M patients (v2):**
  - ~250M gram rows, ~45–58 GB of blind index, ~2 GB of `gram_df`, ~4 GB of patient rows.
  - Per-query work is bounded by the probe and the candidate caps, not by practice count, since every lookup is practice-scoped.
- Storage levers, not done:
  - gram as 12-byte `bytea` instead of 16-char base64 text
  - a smallint field/kind
  - partitioning by practice, which drops `practice_id` from index keys

**Tradeoffs and open items:**
- Triggers keep `gram_df` exact at a per-statement cost. Inserts are cheap. A cascade delete runs one trigger statement per patient: re-seeding the 10k practice (cascade delete, then insert) took 160 s locally, against 16 s for the first seed. At scale I'd make df a nightly or async refresh. It only steers which grams are probed, and the final ranking stays exact (plaintext).
- df leaks nothing new: it equals `count(*)` over `patient_grams`, which the database already holds.
- The tail is 1–2 character queries at huge practices. They're ambiguous anyway, so the fix is product-side: show only today's and recent patients until 3 characters.
- Unmeasured: Neon's 0.25 CU compute with a cold buffer cache. Next step: run `bench:search` against a Neon branch (needs a paid tier for ~650 MB).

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

## Index freshness and key rotation (#12)
Before #12 only the seed and reindex scripts wrote `patient_grams`, so the demo never faced the production problem: the index must change in the same instant as the patient.

**Create and rename, for real.**
- Create patient (`/p/create_patient`, from the bar or an Ask card) is now a small form. It's pre-filled from the card's `name` slot. Rename lives at `/patients/[id]/edit`, linked from the opened patient card.
- Both go through one gate-checked server action (`edit_patients`, checked server-side). `src/lib/patient-write.ts` encrypts the patient and writes its index rows in **one transaction**. That's the Neon HTTP driver's non-interactive `sql.transaction([...])`, one round trip.
  - Create is three statements: lock versions, insert patient, insert grams. Rename is four: lock, update, delete all of the patient's grams, insert the new ones.
  - The app assigns an MRN from a sequence. MRNs are encrypted, so SQL can't compute `max()`.
- Result: a misspelled search finds a new patient straight after the save, and a renamed patient's old name stops matching. Both are tested on a real DB.
- Measured on Neon from a laptop: create ~47 ms, rename ~50 ms (two HTTP round trips: one read of key versions + MRN, then the transaction).

**Key rotation, no downtime** (`pnpm rotate-key --practice <id>`, `src/lib/key-rotation.ts`):
- Each index row carries a `key_version`. Version 1 is the old key, so existing rows stayed valid with no re-index. Version n is `HMAC(master, "practice:<id>:v<n>")`.
- Each practice has `index_key_version`, which search reads, and `index_key_next`, which is set only while a rotation runs.
- Phases (all state is in the DB, and each phase is idempotent):
  1. **start**: set `next = current + 1`.
  2. **build**: in batches of 500 patients, lock them `FOR SHARE`, delete their next-version rows, and write fresh ones from the decrypted patient.
  3. **flip**: one `UPDATE`, under the practice row lock, and only after checking that every patient has next-version rows.
  4. **drop**: one `DELETE` of every other version's rows.
- **No window where search misses a patient.**
  - Search hashes the query under the version it last saw and the next one. One SQL statement keeps only the grams of the version that is current at that moment, so it sees all-old or all-new. That costs no extra round trip. A hint two rotations stale costs one retry (tested).
  - Writes hash under current and current+1. Their first statement (`lock_index_versions`) holds the practice row `FOR SHARE`, so a start or flip can't interleave with them. Mid-rotation they write both versions.
  - A rename that races a build batch waits on the batch's row lock, then rewrites both versions itself.
- **Crash-safe**: a re-run finishes whatever is unfinished (`next` set → build, flip, drop; leftover old rows → drop) and starts a new rotation only from a clean state. Tests crash it mid-build, after the build, and after the flip.
- **gram_df is keyed by version**, so the df-driven probe (#10) counts only the current version. The tests check df against `count(*)` after every create, rename and rotation step.
- The rotation never deletes patients, so it avoids #10's slow path, where a cascade delete fires the df trigger once per patient. The drop is a single `DELETE ... WHERE key_version <> current`, so the statement-level trigger adjusts df once from the transition table: 249k rows in 0.3–0.4 s at 10k patients. Re-seeding the same practice through cascade deletes took 160 s.

**Cost** (`pnpm bench:rotate` on the local bench Postgres; the 40-patient row is a throwaway practice on the shared Neon DB, rotated from a laptop):

| patients | rows written (per patient) | rotation time | per patient | phases (start / build / flip / drop, ms) |
|---|---|---|---|---|
| 40 (Neon) | 1,147 (28.7) | 0.41–0.43 s | 10 ms (network-bound) | 15 / 270 / 85 / 30 |
| 1k (local) | 25.0k (25.0) | 2.0 s | 2.0 ms | 2 / 1,930 / 17 / 77 |
| 10k (local) | 249k (24.9) | 16.6–20.1 s | 1.7–2.0 ms | 2 / 15,900 / 140 / 320 |
| 100k (local, batch 2,000) | 2.49M (24.9) | 133 s | 1.3 ms | 27 / 129,100 / 320 / 3,200 |

- The build is the whole cost: ~0.45 ms of CPU per patient (AES decrypt + ~25 HMACs) plus inserting ~25 rows with the df trigger. Batches of 2,000 are ~15% faster than 500.
- **Projection, from #10's storage numbers (5.8 KB of index per patient on v2):**
  - A 2k-patient practice rotates in ~4 s and briefly holds a second copy of its index (~12 MB).
  - A 100k-patient outlier rotates in ~2 min (measured) and holds ~580 MB extra while it runs. The flip stays a 0.3 s statement, and dropping 2.5M rows is 3.2 s.
  - The 10M-patient fleet (5k practices × 2k) is ~5–6 h of sequential worker time, or minutes with practices in parallel. Every practice rotates independently and search stays up.
  - So yes: per-practice rotation is cheap enough to run routinely (scheduled, or on a suspected key exposure for one practice).
- **What it doesn't cover:** rotating the master secret itself. All practice keys derive from it, so that is a fleet-wide rotation: the same mechanism, run for every practice, with the new master as a second input to the derivation. Patient-data encryption (`PATIENT_DATA_KEY`) rotation is also separate: envelope keys in a KMS.

**Shipping on the shared DB:** migration `0004_index_key_rotation.sql` is additive. New columns have defaults, both primary keys keep their old prefix, and the trigger functions keep their names. Code from before #12 kept working on it: old writes land as version 1, which is the only version until a rotation runs. It was applied before this code deployed, and `pnpm eval:search` was unchanged afterwards (62/86 top-1, 0 strong-but-wrong). Rotating `pr_lakeside` is done after the deploy, so the old code never sees a flipped practice.

## Open questions & how I'd find out
| Unknown | How I'd resolve it |
|---|---|
| Does Suggest beat Blank on trialer activation? | The A/B: compare 7-day ladder completion and `result_selected` from the empty bar, by variant, Trialers only |
| Is "opened the flow" the right definition of "ran an action"? | Prototype records on open; prod should record on flow completion (note saved, form sent). Compare drop-off between open and complete |
| How much do trigram hashes still leak to a stronger attacker? | Run a graph-matching attack (published for q-gram Bloom encodings) in `evals/attack/sim.ts`; test a dictionary that also covers rare surnames, plus trigram chaining |
| Can the strong-match coverage drop to ~0.65–0.7 (half the unneeded Asks)? | Held-out paraphrase probes in the 0.6–0.8 coverage band, then shadow-log the looser rule and compare Enter-then-back-out rates (#13) |
| Are the Established thresholds (5 patients, 5 appointments) right? | Plot practice counts against Search vs empty-bar usage; also count notes, which this slice doesn't model |
| Do clinicians trust an action card enough to open it? | Card-open rate and edits to pre-filled values in the flow; values with a high edit rate show which sources are weak |
| Are the model prices in the cost math right? | They're assumed list prices; check them against the provider's billing for a week of real Ask traffic |

## Path to production

**Week 1**
- Ship Search behind a flag, to internal practices first, on the existing top-bar and ⌘K entry points.
- Backfill the blind index from existing encrypted patients with `pnpm reindex`.
- Wire the event log to the warehouse.
- Measure the zero-result rate, Enter-then-back-out rate after a direct open, and Ask rate against today's top-bar baseline (deck p105 success measures).

**Month 1**
- Turn the Suggest/Blank A/B on for new trial practices.
- Record "action run" on flow *completion*, not on open.
- Feed weekly zero-result queries into reviewed aliases, using the same generator plus a person approving.
- Move keys into a KMS and schedule per-practice rotation.

**Month 3**
- Add help articles and notes to the index as new row types, with their own permission gates and ranker weights.
- Let Jot's action card fill the deck's side-panel form, with a confirm step and an audit record, starting with reversible, internal-only actions.
- Expand the action registry from requests that matched no action.

## Run locally
```bash
cp .env.example .env.local   # add OPENAI_API_KEY, DATABASE_URL, BLIND_INDEX_KEY, PATIENT_DATA_KEY
pnpm install
pnpm db:migrate && pnpm db:seed   # idempotent; seed is synthetic and re-runnable (also seeds the registry)
pnpm db:seed:registry             # registry only; keeps generated aliases, replaces hand-written ones
pnpm test                         # unit tests (vitest); with DATABASE_URL set, also the #12 live tests on a throwaway practice
pnpm eval:search --label before   # search golden set against the DB
pnpm attack:sim                   # blind-index leak simulation, in memory, synthetic (~12 min; --n 5000 --quick for a fast pass)
pnpm reindex --format v2 --dry-run   # rebuild patient_grams from encrypted patients (drop --dry-run to write)
pnpm rotate-key --practice pr_lakeside --status   # index key version and rows per version; drop --status to rotate (re-run finishes a crashed run)
pnpm aliases:generate --dry-run   # propose aliases, write evals/results/aliases-proposed.json for review
pnpm aliases:generate --apply     # write the reviewed file (no model call); omit both flags to propose + write
pnpm dev

# Search at scale (local Postgres only; never the shared Neon DB)
docker run -d --name jp-bench -e POSTGRES_PASSWORD=bench -p 55432:5432 postgres:17 -c shared_buffers=256MB -c work_mem=16MB
pnpm bench:seed --n 1000,10000,100000   # ~3 min at 100k; BENCH_DATABASE_URL overrides the default localhost:55432
pnpm bench:search --label after         # add --n 100000, --pre/--cap/--min to sweep the tuning
pnpm bench:rotate --n 1000,10000        # key rotation cost (rotates the bench practices; --batch 2000)
docker rm -f jp-bench                   # clean up
```
The seed must run with the same `BLIND_INDEX_KEY` / `PATIENT_DATA_KEY` as the deployment that reads it (prod, preview, and dev share one Neon database here).
