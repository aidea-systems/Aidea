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
- `(source_system, external_id)` is a unique key - re-ingesting the same data is a no-op (idempotency).
- Raw payload is stored in `jsonb` (or blob for non-JSON sources). Never truncated, never "cleaned up."
- The link from a SourceRecord to its resulting entity (Invoice, Transaction, etc.) is explicit and bidirectional.
- SourceRecords that fail normalization go to a review queue, not discarded.
- Deleting a SourceRecord that's linked to an internal entity is forbidden - it would break the audit chain.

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
- Raw payloads may contain PII that wasn't sanitized - must be considered in GDPR posture.

**Neutral:**
- Adapters become thinner (they normalize but always preserve). The normalization rules live in one place and are re-runnable.

## Field-set clarifications (added 2026-05-07, Session 1.6)

The original 2026-04-24 text covered the principle but left several decisions implicit. Session 1.6 (the SourceRecord stub for the manual ingestion path) made the following explicit. None of these are new policy — they tighten language that was loose before.

- **`legal_entity_id` is part of the field set.** The original ADR did not list fields; `docs/domain-model.md` did. The asymmetry is now closed: every `SourceRecord` carries `legal_entity_id` (which entity this data pertains to, inferred at ingestion time).

- **`(source_system, external_id)` uniqueness is tenant-scoped.** ADR 0010 establishes the tenant-scoped table convention; SourceRecord follows it. The unique key is `(tenant_id, source_system, external_id)`. The original "is a unique key" phrasing is sharpened: cross-tenant duplicates do not collide. Without tenant-scoping, the existence of an `external_id` would leak across tenants.

- **Append-only applies to all SourceRecords, not only linked ones.** The original "deleting a SourceRecord that's linked to an internal entity is forbidden" extended only to records that became internal entities. The clarification: deletion is forbidden for **all** SourceRecords, including operator typos via the manual-entry path that have no internal-entity link. This aligns with ADR 0009's explicit carve-out ("SourceRecords are append-only audit data; never deleted or deactivated"). Correction is achieved by ingesting a fresh corrected record; the typo'd row is preserved. Phase 4's `reconciliation_status: 'superseded'` is the eventual escape hatch for marking the corrected record as the canonical replacement.

- **`source_record_type` is open-text, not closed-enum.** The conventional values listed inline (`bank_transaction`, `pos_receipt`, `erp_invoice_export`, `erp_payment_export`) are recommendations, not the enforced set. The DB CHECK constrains format only (`^[a-z][a-z0-9_]*$`) — lowercase snake_case starting with a letter — to catch typos without locking the value space. Adapter-specific types (e.g., `iso20022_camt054`, `erp_invoice_export_v2`) are admissible without a schema change.

- **`source_system` is closed-enum.** Only the values currently defined in the SOURCE_SYSTEMS const (1.6: `'manual_entry'`) are valid. Future adapters add their value via the ADR 0012 migration-coupling pattern in the same change set as the adapter's first ingestion code path.

- **Manual ingestion: `processed_at = received_at`.** Manual entries have no async normalization stage — preservation equals processing for the manual path. Both columns are set to the same `now()` at ingestion. Future adapters with deferred normalization will set `processed_at` later when normalization completes; the column stays nullable to support that future state.

- **Field-set in 1.6 covers the "adapter half" only.** The matching/reconciliation cluster (`matched_entity_type`, `matched_entity_id`, `match_confidence`, `reconciliation_status`) is deferred to Phase 4 and lands via a future migration alongside the matching code. Closed-enum CHECKs on `match_confidence` (`exact|fuzzy|manual|unmatched`) and `reconciliation_status` (`matched|pending_review|conflict|ignored|superseded`) follow ADR 0012 at that point. The `processing_errors` jsonb column ships in 1.6 (manual entries always store `[]`); typed shape is defined in domain code, not in the DB.

- **`payload_hash` ships in 1.6.** SHA-256 hex over canonical-JSON-stringified `raw_payload` (deterministic across object key permutations; see `@bi/core/utils/canonical-json.ts`). Computed at ingestion, indexed via `source_records_tenant_payload_hash_idx`, exposed via `?payloadHash=` for duplicate-detection queries.

- **`created_by` follows the Period precedent.** Non-null `uuid` with no FK; accepts a real `auth.users.id` for user-initiated ingestion or the `SYSTEM_ACTOR_ID` sentinel for system-originated ingestion (seed, future scheduled adapters). See ADR 0010.
