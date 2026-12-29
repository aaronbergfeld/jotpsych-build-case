# Patient search uses a keyed blind index of name trigrams, scored by overlap

Patient names, preferred names, and MRNs stay encrypted at rest, so the index can't hold plaintext. We store an HMAC (with a server-side key) of each normalized, padded trigram of those fields, one row per (patient, field, gram). A query is cut into trigrams the same way, and patients are scored by how many grams they share with it, weighted by field. That gives ranking and typo tolerance, which an "every piece must match" hash lookup can't. Preferred name and MRN go through the same path.

## Considered Options
- **Must-match-every-piece hash lookup** (the current approach, per the case material): no ranking, no tolerance for misspellings.
- **Decrypt names into a plaintext search engine** (Postgres `pg_trgm`, Elastic, Typesense): best quality, but it puts PHI in a second store with its own access control and retention.
- **Blind index with overlap scoring** (chosen): keeps names encrypted, and works in plain Postgres.

## Consequences
- Trigram frequencies leak a little (common grams are guessable). The key is per environment; per-practice keys would limit how far a leak spreads.
- Re-keying means rebuilding the index.
- Ranking is approximate. Exact-match and today's-patient boosts are applied after the overlap score.
