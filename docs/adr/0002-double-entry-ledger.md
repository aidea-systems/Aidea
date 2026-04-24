# ADR 0002: Double-entry bookkeeping as the ledger model

**Status:** Accepted
**Date:** 2026-04-24

## Context

The financial core needs to record money movements for multi-LOB businesses. The naive shape is single-entry ("add 1000 to revenue"), which is simpler for CRUD but breaks down the moment you try to answer questions like "is this revenue recognized or just invoiced?" or "why don't my bank balance and my ledger agree?"

## Decision

Implement a full double-entry ledger. Every financial fact is recorded as a Transaction with two or more TransactionLegs whose debits and credits balance per currency.

Key invariants:

- Every posted Transaction has ≥2 legs.
- `sum(debits) = sum(credits)` per currency per Transaction.
- Posted Transactions are immutable. Corrections are made by posting a reversing Transaction plus a new correct one.
- Every leg references an Account (chart-of-accounts classification) and optionally tags for dimensional reporting.

This matches standard accounting practice, is compatible with every ERP/accounting system we'll integrate with, and makes accrual vs cash basis a query-time distinction rather than a model choice.

## Alternatives considered

- **Single-entry ledger.** Rejected. Seems simpler for the first two weeks; becomes a nightmare the first time someone asks a nontrivial financial question. Every single-entry system eventually reinvents double-entry badly.
- **Event-sourced ledger with projection-computed balances.** Interesting but overkill. Double-entry itself is already a form of append-only event log; the projection step (balance queries) is standard SQL.
- **Adopt an existing ledger library (e.g., tigerbeetle, ledger-rs).** Considered. Tigerbeetle is excellent but positions us as a custom host for it, adds a non-Postgres dependency, and we don't need its performance characteristics. We can revisit if we hit scaling limits.

## Consequences

**Positive:**
- Accrual and cash basis both supported by construction.
- Audit trail is inherent.
- Every financial question has a correct answer derivable from the ledger.
- Integrations with accounting/ERP systems map naturally (they speak double-entry too).

**Negative:**
- Higher cognitive load for developers unfamiliar with accounting. Onboarding requires reading `docs/domain-model.md` carefully.
- UI for direct Transaction editing is constrained — users see higher-level entities (Invoice, Payment) and the system generates the posting.

**Neutral:**
- Test infrastructure must verify the balance invariant continuously. The invariant itself is a feature.
