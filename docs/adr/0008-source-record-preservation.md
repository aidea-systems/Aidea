# ADR 0008: Preserve every external record verbatim as a SourceRecord

**Status:** Accepted
**Date:** 2026-04-24

## Context

Our financial ledger is a **canonical mirror** of the customer's financial reality, not the legal system of record (that's their ERP / POS / Fiskalizacija provider). Data flows in from multiple external systems via adapters, gets normalized, and becomes internal entities like Invoice, Payment, Transaction.

When discrepancies appear ("the bank says 990 EUR but our ledger shows 1000 EUR"), someone has to be able to trace back to the original source. When our normalization logic has a bug, we need to reprocess without re-fetching from external systems.

Options considered:

- **Store only normalized data.** Original payloads are discarded after processing.
- **Store raw payloads in an audit log alongside normalized data.**
- **Preserve every external record verbatim as a first-class entity (SourceRecord).**

## Decision

Every piece of data entering the system from an external source is preserved as a first-class `SourceRecord` entity. The raw payload is stored exactly as received, with metadata about its origin, when it arrived, and what internal entity (if any) it became.

Rules:

- Every adapter's first action on ingesting data is to write a SourceRecord. Normalization happens second.
- `(source_system, external_id)` is a unique key — re-ingesting the same data is a no-op (idempotency).
- Raw payload is stored in `jsonb` (or blob for non-JSON sources). Never truncated, never "cleaned up."
- The link from a SourceRecord to its resulting entity (Invoice, Transaction, etc.) is explicit and bidirectional.
- SourceRecords that fail normalization go to a review queue, not discarded.
- Deleting a SourceRecord that's linked to an internal entity is forbidden — it would break the audit chain.

## Alternatives considered

- **Discard raw data after normalization.** Rejected: makes debugging, audit, and reprocessing impossible. Storage is cheap; preservation is valuable.
- **Store raw data in a separate audit log.** Considered but makes querying "where did this number come from" harder. Making SourceRecord a first-class entity keeps queries simple.

## Consequences

**Positive:**
- "Why does your system show this?" → click-through to the original source. Always.
- Reprocessing after normalization bug fixes is possible.
- Reconciliation queries ("show me the 4 bank transactions that didn't match invoices") become natural.
- Idempotent ingestion via `(source_system, external_id)`.

**Negative:**
- Storage grows. Not a problem for MVP; eventually requires archival for old raw payloads.
- Raw payloads may contain PII that wasn't sanitized — must be considered in GDPR posture.

**Neutral:**
- Adapters become thinner (they normalize but always preserve). The normalization rules live in one place and are re-runnable.
