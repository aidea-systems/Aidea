# ADR 0016: Transaction number generation strategy

**Status:** Accepted
**Date:** 2026-05-08

## Context

Every Transaction in the financial ledger carries a `transaction_number` that, paired with `year_of_effective_date`, forms the human-readable identifier visible to operators and bookkeepers ("2026-001247"). Croatian accounting practice and law assume this number exists, that it's sequentially assigned within a (legal entity, year) scope, and that it's stable once posted.

Two design questions interact:

1. **How is `transaction_number` assigned?** Sequential within `(legal_entity_id, year_of_effective_date)`. Reset per year. Gaps are tolerated (deletion-by-reversal preserves existing numbers; if a posting fails after assignment, the number is "lost"). Concurrent posters must not collide on the same number.

2. **Is the year computed or supplied?** Computed. `year_of_effective_date` is a STORED generated column (`extract(year from effective_date)::int`) — Postgres derives it; INSERT/UPDATE cannot specify it directly. The pairing exists at both the application layer (used by the human-readable formatter) and the schema layer (backs the `transactions_le_year_number_unique` index).

The 2.1 schema (migration 0015) lands the column, the unique index, and the generated column, but does not assign numbers — the service that does (Phase 2.2's `postTransaction`) lands later. Settling the assignment strategy here so the 2.1 schema reads as supporting it, and so the 2.2 implementation has an unambiguous reference.

## Decision

### Advisory transaction lock per `(legal_entity_id, year)`

The posting service acquires a Postgres advisory transaction lock keyed on `(legal_entity_id, year_of_effective_date)`, then computes the next number, then INSERTs:

```
SELECT pg_advisory_xact_lock(
  hashtextextended(legal_entity_id::text || ':' || year::text, 0)
);

SELECT COALESCE(MAX(transaction_number), 0) + 1
FROM app.transactions
WHERE legal_entity_id = $1
  AND year_of_effective_date = $2;

INSERT INTO app.transactions (
  ..., transaction_number, effective_date, ...
) VALUES (
  ..., :next_number, :effective_date, ...
);
```

The lock is xact-scoped — released automatically at COMMIT or ROLLBACK. No explicit unlock call. Two posters racing for the same `(LE, year)` slot serialize on the lock; the second one reads the first one's just-inserted MAX after the first one commits.

The unique index `transactions_le_year_number_unique` is the defense-in-depth backstop: it makes the impossible-by-locking-but-fingers-crossed case of two posters somehow obtaining the same number a clean SQL error rather than silent data corruption.

### Hash key construction

`hashtextextended(legal_entity_id::text || ':' || year::text, 0)` produces a `bigint` hash that the single-key form of `pg_advisory_xact_lock(bigint)` accepts. The hash collision probability for our keyspace (a few hundred LegalEntities × ~50 years per LE = at most ~50,000 distinct keys) against the bigint hash space (2^64) is astronomically below operational concern.

### Year derivation

Year comes from the generated column `year_of_effective_date`. Service code reads it from the row about to be written:

```
const year = effectiveDate.getUTCFullYear();
```

This matches the SQL-side `extract(year from effective_date)::int` because Drizzle's `date(..., { mode: 'date' })` driver returns `Date` instances at UTC midnight; the calendar date and the year both fall on the same day in both representations.

## Alternatives considered

- **Per-LE-per-year sequence (`CREATE SEQUENCE app.transactions_<le>_<year>_seq`).** Sequences are convenient for monotonic numbers, but creating one per (LE, year) requires dynamic DDL — either at LE create time (proliferates sequences and ties their lifecycle to LE rows in non-portable ways) or lazily (race conditions during creation; needs its own lock). Rejected.

- **`SELECT MAX(...) FOR UPDATE` row lock.** The lock granularity is wrong: there's no specific row to lock. We'd be locking *every* row in the table that matches the WHERE clause, which scales poorly and serializes more than necessary. Rejected.

- **Application-level mutex (in-process or Redis).** Doesn't scale across processes or instances; a Redis dependency is more infrastructure for a problem Postgres already solves. Rejected.

- **`pg_advisory_xact_lock(int4, int4)` two-key form.** Considered. The two-argument form takes two `int4` values without hashing. We chose the single-key `pg_advisory_xact_lock(bigint)` form with `hashtextextended(legal_entity_id::text || ':' || year::text, 0)` because UUIDs don't fit cleanly into int32 (we'd have to hash anyway, or split the UUID into halves with awkward semantics) and the hash collision risk for our keyspace is astronomically low.

- **Client-generated numbers with optimistic insert + retry.** Each poster computes a candidate number, INSERTs, catches the unique violation, and retries. Works but produces unbounded retry cycles under high contention; a real customer's accountant doing batch posting could hit this. Rejected.

- **Skip `transaction_number` entirely; use UUIDs externally.** Rejected. Croatian accounting law and operator practice assume the human-readable per-LE-per-year number; surfacing a UUID would alienate every bookkeeper.

## Consequences

**Positive:**
- Lock granularity matches the semantic exactly: serialize within `(LE, year)`, parallelize across other slots.
- Lock release is automatic (xact-scoped); no leak path on application crashes.
- The unique index is a hard backstop: even if the lock somehow doesn't apply (a future bug), the worst-case outcome is a clean SQL error, not a duplicate number.
- Gap-tolerant by construction. Reversal-by-new-Transaction preserves existing numbers; failed posts leave gaps without breaking subsequent numbering.
- One paragraph of code in the posting service; no new infrastructure.

**Negative:**
- Lock contention scales with concurrent posting volume per `(LE, year)`. Not an issue at typical bookkeeper cadences (1 posting per minute would never observe contention); will need attention if a future adapter posts thousands of bank-statement-derived Transactions in a burst against the same year. Mitigation: batch ingestion paths can group by year and serialize within the batch.
- Numbers are visible-and-sequential: a customer reading "2026-000247" learns we have at least 247 entries that year. Not a privacy concern (per-LE, scoped to the customer's own data).

**Forward-looking:**
- The 2.2 `postTransaction` service implements this strategy. The 2.1 schema is ready; the implementation reference lives here.
- For Phase 4 batch adapters (bank ingestion, ERP imports), the per-batch ordering should pre-sort by `effective_date` before posting, so number assignment matches calendar order within the batch.

## Note on `0013_source_records.sql:97-100`

The forward-looking comment in migration 0013 anticipated a `transactions.source_record_id` composite-FK target. This forward-looking comment in 0013 was accurate when written; the `source_record_id` decision in this ADR supersedes it. Migration 0013 is append-only; this ADR carries the clarification.

The composite-FK target on `source_records.(id, legal_entity_id)` provided by 0013's `source_records_id_legal_entity_unique` index is consumed by **Invoice** and **Payment** in their respective Phase 2 sessions, not by Transaction directly. SourceRecord-to-Transaction lineage runs through Invoice/Payment: an Invoice references its originating SourceRecord; the Invoice posts a Transaction; the Transaction's `source_id` (interpreted via `source_kind = 'invoice_issued'`) references the Invoice. SourceRecord and Transaction are not directly linked.

Future readers reaching the 0013 comment should treat it as a historical artifact: it documents the planning state at 1.6, which this ADR refined.
