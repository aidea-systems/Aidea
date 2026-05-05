# ADR 0009: No deletes for tenant-scoped entities; use `is_active`

**Status:** Accepted
**Date:** 2026-04-25

## Context

Several entities in our domain (LegalEntity, Party, Account, BankAccount, and most others to come) represent things that exist in the customer's business world. Customers stop using them - a supplier you no longer work with, a bank account you closed, a chart-of-accounts entry you've replaced - but the historical data referencing them remains valid and must not break.

Approaches considered:

- **Hard delete.** Remove the row entirely. Breaks any historical reference. Impossible once Transactions reference an entity. Loses audit trail.
- **Soft delete with `deleted_at` timestamp.** Row remains but is treated as gone. Adds a nullable filter to every query. Encourages "is this gone or just hidden?" ambiguity in the UI.
- **Deactivation with `is_active` boolean.** Row remains, marked inactive. Default queries filter for active rows; explicit methods show inactive rows when needed. Reactivation is symmetric and meaningful.

## Decision

Tenant-scoped business entities do not support deletion. They have an `is_active boolean not null default true` column. "Deletion" in the UI maps to setting `is_active = false`.

Specifically:

- LegalEntity, Party, Account, BankAccount, and CashRegister follow this pattern. LOB-module entities (shops, projects, menu items, etc.) follow the same pattern when those modules are built.
- Repository methods filter `is_active = true` by default. Methods that intentionally include inactive rows are named explicitly: `findIncludingInactive`, `listAllRegardlessOfStatus`, etc.
- Reactivation is supported and is a normal operation, not a special workflow.
- Genuine right-to-erasure scenarios (GDPR Article 17 requests) are handled by a dedicated, audited operation that's distinct from normal deactivation. They are rare and require explicit purpose; not part of standard CRUD.

Entities this does **not** apply to:

- **Transactions and TransactionLegs** are immutable once posted; they don't have `is_active`. Reversal is the corresponding operation.
- **Invoices** have a richer lifecycle (draft, issued, paid, cancelled, written_off); the lifecycle states already encode "no longer active" without needing `is_active`.
- **SourceRecords** are append-only audit data; they're never deleted or deactivated.
- **Periods** have their own state machine (open, closed, locked); no `is_active` needed.
- The accompanying column is deactivated_at timestamptz null. When is_active flips to false, deactivated_at is set to now(); when it flips back to true, deactivated_at is reset to null. This preserves "when did this stop being active" without requiring a separate audit log.
- List endpoints filter to is_active = true by default. Including inactive rows requires an explicit ?include_inactive=true query parameter.

**Operational sub-rows are not entities and are not subject to this rule.** A row that exists purely to carry one operational fact about a parent entity — without independent identity, audit significance, or referential consequences from elsewhere in the domain — can be hard-deleted. The motivating example is `app.party_tax_ids`: a row exists to record one tax ID kind+value pair for a Party. Removing such a row when correcting a typo is the right operation; soft-deleting it would leave a permanently-invisible row referencing a stale value with no way to ever clean it up. Distinguishing criteria: the row carries no `is_active` column, has no inbound foreign keys, no Transactions reference it, and the parent entity already provides the audit trail for "when did this set of tax IDs change." Sub-rows that fail any of these tests are entities and follow the no-deletes rule. As of session 1.2c, `party_tax_ids` is the only sub-row in this category; future sub-rows must be classified explicitly when introduced.




## Alternatives considered

- **Soft delete via `deleted_at`.** Rejected. Two nullable filters in the schema (`deleted_at` plus often `archived_at`) creates more places to forget filters. Boolean is clearer.
- **Per-entity ad-hoc fields** (some `is_active`, some `archived_at`, some `status='deleted'`). Rejected. Inconsistency across entities is its own bug class.

## Consequences

**Positive:**
- Historical references never break.
- One pattern to remember and review for.
- Audit trail of who deactivated what (via `updated_at` and a separate audit log if needed).
- Reactivation is symmetric and obvious.

**Negative:**
- Inactive rows accumulate. For high-cardinality entities (lots of suppliers added then deactivated) this will eventually require archival. Not an MVP concern.
- Default filter on every query - easy to forget when writing ad-hoc SQL or service-mode queries (which bypass RLS). Repository methods encode the default; raw SQL and service-mode helpers must remember.

**Neutral:**
- Does not affect the immutable entities (Transaction, SourceRecord) which have their own correctness models.
