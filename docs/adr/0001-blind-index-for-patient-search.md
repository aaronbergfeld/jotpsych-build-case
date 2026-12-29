# Patient search uses a keyed blind index of name trigrams, scored by overlap

Patient names, preferred names, and MRNs stay encrypted at rest, so the index can't hold plaintext. We store an HMAC (with a server-side key) of each normalized, padded trigram of those fields, one row per (patient, field, gram). A query is cut into trigrams the same way, and patients are scored by how many grams they share with it, weighted by field. That gives ranking and typo tolerance, which an "every piece must match" hash lookup can't. Preferred name and MRN go through the same path.

## Considered Options
- **Must-match-every-piece hash lookup** (the current approach, per the case material): no ranking, no tolerance for misspellings.
- **Decrypt names into a plaintext search engine** (Postgres `pg_trgm`, Elastic, Typesense): best quality, but it puts PHI in a second store with its own access control and retention.
- **Blind index with overlap scoring** (chosen): keeps names encrypted, and works in plain Postgres.

## Consequences
- Trigram frequencies leak (common grams are guessable). Measured below; the index format changed because of it.
- Keys are derived per practice from one secret. Re-keying means rebuilding the index (`pnpm reindex`).
- Ranking is approximate. Exact-match and today's-patient boosts are applied after the overlap score.

## Update (issue #11): what the index leaks, and index format v2

**Question.** Someone gets a dump of `patient_grams` (+ `patients.gram_counts`) but no keys. What can they learn? `pnpm attack:sim` answers it offline, with synthetic data only. It builds a 20k-patient practice with census-shaped first and last names (Zipf head of common US names, a generated long tail, and ~10% of surnames / ~8% of first names in no public list). It indexes them with the real `indexRows`, and gives three attackers only (patient, field, kind, hash) rows plus public name statistics:
- **passive**: frequency analysis only. It rank-aligns `full`/`word`/`tri` hash counts to expected counts. Each word hash's trigram signature gives the word's exact length, so it aligns within each length, labels trigram hashes by voting, then reconstructs each patient's name from the decoded grams and the name length (row count), and bootstraps.
- **chosen25**: the same, plus it inserted 25 patients with common names (any staff account that can create patients, plus read access to the index table).
- **oracle**: knows gram -> hash for every dictionary gram. That's a leaked key, or mass insertion. It's the upper bound.

**Findings (20k patients, % of patients whose name is recovered; full results in `evals/results/attack-sim.json`):**
- v1 (tri + word + full, 96-bit): passive 5% of surnames / 24% of first names / 1% full names. Among common names (top 100), that's 21% surnames and 48% first names. chosen25 reaches 15% / 39% / 6%, and 62% / 75% for common names. oracle reaches 90% / 93% / 83%.
- By kind: the **`word` hashes carry most of the passive leak**. Word-only gets 5% / 23%. Tri-only gets 1% / 2%. Repeated `full` hashes alone recover almost nothing (0.1%), because few full names repeat inside one practice, but they add exact confirmation on top of words.
- **Practice size matters.** A per-practice frequency population of 500 to 2,000 patients (a typical behavioral-health practice) leaks about a quarter as much to the passive attacker as 20k does (surname 1.2–1.4% vs 5.3%, first name 5–6% vs 24%). The chosen-plaintext attacker barely cares about size (10–12% vs 15% of surnames), because it doesn't rely on frequencies.
- **Per-practice keys** stop cross-practice joins. With one global key, 100% of the people who are patients at two practices link by full-name hash, and the two practices share 90% of trigram hashes. With per-practice keys, both are 0. They also stop the attacker pooling all practices into one big frequency population. They **don't** stop frequency analysis inside one practice, or a chosen-plaintext attacker inside that practice.
- **Mitigations** (each leak vs the golden patient queries, plus candidate-set growth in a 20k practice; see the README table):
  - (a) **Dropping `word` + `full`** cuts the passive leak ~4–12x (surname 5.3 -> 1.2%, first name 23.6 -> 2.0%) and chosen25 ~2.5–4x (15.1 / 39.1 / 6.4% -> 6.1 / 8.9 / 1.6%). It costs nothing in quality, because search now re-scores decrypted candidates from plaintext (`verifyMatches`). Dropping only `full` changes nothing.
  - (b) **Truncating HMACs** to 8–16 bits barely moves any attacker. A name has 6–10 trigrams, so even with 256 buckets, a wrong dictionary name rarely matches all of a patient's buckets. The oracle still recovers about 88%. Meanwhile candidate sets and scanned rows grow (12-bit: 1.2x; 8-bit: 3.5x candidates, 4.4x rows, ~10 false positives in the top 50). Truncating `full` hashes is worse: colliding exact-match hashes jump the SQL candidate order (6 false positives in the top 50 at 16 bits). Bloom-style collisions only start to hide names at a false-positive rate that also destroys candidate filtering.
  - (c) **Padding** per-field trigram rows with dummies hides name length (and `gram_counts` becomes meaningless). It helps little, because the trigram content itself identifies the name, and dummies with 96-bit hashes are trivially spotted (each appears once).
  - (d) Combinations add nothing over (a).

**Decision: index format v2 (now the default; `BLIND_INDEX_FORMAT=v1` restores v1).**
- Trigram hashes only (no `word`, no `full`), still 96-bit and per-practice keyed.
- No `gram_counts`.
- Search treats the index as a candidate generator. The SQL still ranks up to 50 candidates by shared trigrams, and the server decrypts them and computes shared trigrams, whole-word hits, exact match and field length from plaintext. Ranking inputs are identical to v1 (unit-tested against v1's index counts), and golden patient queries stay 20/20 top-1.
- The event log's "does this query contain a patient name" check now finds candidates by trigrams and compares words after decryption.
- v2 also writes ~17% fewer index rows (25.6 vs 30.7 per patient).

**Residual risk (v2):**
- Trigram frequencies still leak common names to a patient frequency attacker (passive ~1–2%; chosen25 ~6% of surnames and ~33% of common surnames). Anyone who can compute hashes (key holder, or someone able to insert many patients and read the index) recovers ~90% of dictionary names. The blind index protects against a *database-only* leak. It is not encryption, and it is no stronger than the key and the access control around the index.
- The simulated passive attacker is a lower bound. Published attacks on q-gram Bloom-filter encodings use graph matching and do better. Rare names outside public lists are safe from dictionary attacks, but not from trigram chaining once enough trigram hashes are labeled.

**What production needs:**
- Keys in a KMS/HSM (`BLIND_INDEX_KEY` derivation happens in the service, never logged or shipped to clients). Per-practice keys stay (derived, so there's nothing extra to store), with a per-practice key version so one practice can be rotated alone.
- Rotation means a re-index. That's decrypt + rehash, linear in patients: in this repo `pnpm reindex` with `--keep-old` writes the new rows next to the old ones, so search keeps working across the deploy, then a second run drops them. At ~15 rows per patient, a 10k-patient practice is ~150k rows: seconds per practice, run as a background job per practice.
- Access control: `patient_grams` readable only by the search service role. No analyst, BI or support access, and no inclusion in analytics exports. The patient-create audit log should flag bulk or odd-name creation (the chosen-plaintext path).
- Keep `patient_grams` out of logs and query telemetry. The event log already hashes queries with a separate purpose key.

## Update (issue #12): fresh on every write, and rotatable per practice

- **Writes keep the index exact.** Creating or renaming a patient encrypts the row and rewrites its index rows in one transaction (`src/lib/patient-write.ts`, via the Neon HTTP driver's `sql.transaction`). A rename deletes every old gram of that patient, in every key version. Search reads its own writes; tests cover a typo search right after a create, and the old name not matching after a rename.
- **Key versions.** `patient_grams.key_version` and `gram_df.key_version` (migration 0004). Version 1 is the original derivation, `HMAC(master, "practice:<id>")`, so nothing was re-indexed to adopt this. Version n > 1 is `HMAC(master, "practice:<id>:v<n>")`. A practice has `index_key_version`, which search reads, and `index_key_next`, which is set only during a rotation.
- **Rotation without downtime** (`pnpm rotate-key --practice <id>`): start (set next), build the next version's rows in locked batches, flip with one `UPDATE` (only once every patient has rows), drop the old rows with one `DELETE`.
  - Writes take the practice row `FOR SHARE` first (`lock_index_versions`) and write both versions mid-rotation.
  - Search filters to the current version inside its one statement, using query grams hashed under the last-seen version and the next one. It sees a complete old index or a complete new one, never a mix, and pays no extra round trip.
  - State lives in `practices`, so a crash at any phase is finished by re-running the command.
- **Cost:** ~2 ms per patient on local Postgres; ~25 rows per patient (v2). A 2k-patient practice rotates in ~4 s, and a 10k one in ~17–20 s. The extra storage is one copy of that practice's index, held until the drop. That's cheap enough to rotate routinely, or to rotate one practice on suspicion of exposure (README "Index freshness and key rotation").
- **Still open:** rotating the master secret means rotating every practice, with the new master as a second input to the derivation. The per-practice key is derived each time, never stored, so there's no key table to protect. A KMS would hold the master (and could hold per-practice wrapped keys if derivation isn't enough).
