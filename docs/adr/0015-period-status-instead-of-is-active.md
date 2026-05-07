# ADR 0015: Period uses status, not `is_active`

**Status:** Accepted
**Date:** 2026-05-06

## Context

ADR 0009 mandates `is_active boolean not null default true` (paired with `deactivated_at`) for tenant-scoped business entities. ADR 0009 itself names Period as a carve-out — *"Periods have their own state machine (open, closed, locked); no `is_active` needed."* This ADR documents the carve-out's mechanics so the decision is reviewable in one place rather than implied by the absence of `is_active` from the migration.

Period's lifecycle is fundamentally different from "row is currently in use vs operator has retired it." A period is a window of time the operator declares closed for posting (no new Transactions accepted without authorization) and eventually locked (truly final — e.g., after tax filing). The transitions are monotonic and irreversible within Phase 1: open → closed → locked, never backward. Reactivation isn't a normal operation here.

Mapping `is_active` onto this would be a category error — "active period" means "still receiving postings," but a closed period that's been locked is also a meaningful state distinct from "deactivated." The status enum captures the actual semantic.

## Decision

Period uses a `status text not null default 'open'` column with closed-enum values `'open' | 'closed' | 'locked'`, paired with dedicated audit columns for each transition:

- `closed_at timestamptz`, `closed_by uuid` — populated when status leaves 'open'.
- `locked_at timestamptz`, `locked_by uuid` — populated only when status reaches 'locked'.

DB-level invariants in migration 0012:
- `periods_status_check` constrains the closed value set, paired with `PeriodStatus` in `@bi/financial/domain/period.ts` per ADR 0012.
- `periods_closed_consistency_check` ensures `closed_at` and `closed_by` are populated when `status IN ('closed', 'locked')` (locked passes through closed).
- `periods_locked_consistency_check` ensures `locked_at` and `locked_by` are populated when `status = 'locked'`.

Application invariants:
- Transitions are monotonic: open → closed → locked. There is no reopen or unlock path in 1.5; both are backlogged for Phase 6 alongside closing-entries reversal semantics, which the reopen path will need to interact with.
- Operator-supplied `reason` on close/lock is appended to `metadata.status_history` (parallel to `metadata.lifecycle_history` for `is_active`-style entities). When called on an already-target-state row with a `reason`, the service appends a no-op history entry so the operator's intent is auditable, but does not move state-machine columns. Without a `reason`, it's a true no-op.
- The close-order constraint — cannot close a Period while any contained finer-kind Period is still open — is enforced at the service layer in 1.5. A DB trigger for defense-in-depth is on the backlog.

`notes text` is editable in any status, including `locked`. Notes are operator annotations, not ledger data; locking the ledger and locking annotations are different concerns.

No DELETE is granted on `app.periods`. ADR 0009's spirit — no hard deletes via the application path — applies even though Period uses `status` rather than `is_active`.

## Alternatives considered

- **Add `is_active` alongside `status`.** Rejected. Mapping "deactivated period" to either `closed` or `locked` would muddle the operational meaning; an "inactive but neither closed nor locked" state has no clear business semantic.
- **Numeric state values (0/1/2).** Rejected. Text reads more clearly in queries and audit logs; the migration-coupling pattern (ADR 0012) already handles closed-text-enum maintenance for the rest of the codebase.
- **Postgres `enum` type.** Rejected per the same convention as `account_type` and `currency`: text + CHECK is the codebase's pattern, with TS unions paired by the ADR 0012 migration-coupling comment block.
- **Lighter documentation (CLAUDE.md subsection or backlog entry).** Considered. Rejected because Phase 6 will append closing-entries generation, the `closing_transactions uuid[]` column, and the `reopenPeriod` operation to this same decision; the resulting decision tree benefits from a stable referenceable home.

## Consequences

**Positive:**
- Status transitions and their audit columns are first-class schema elements, not encoded inside a metadata jsonb blob.
- The close-vs-lock distinction is a permanent, queryable difference (closed periods can be authorized for late posts; locked cannot).
- Period's deviation from ADR 0009 is documented rather than implicit.

**Negative:**
- Period code paths cannot share lifecycle-history helpers with `is_active`-style entities — a parallel `buildMetadataWithStatusHistory` helper exists. Bounded; the two helpers don't drift because their event shapes are intentionally different.
- HTTP routes can't reuse the `registerLifecycleRoutes` helper — the deactivate/reactivate binary doesn't fit Period's three-state machine. Period's close/lock routes are inline. If a second monotonic-state entity arrives (SourceRecord's pending → matched/conflict/ignored is a non-monotonic alternative; future sessions may produce a true second consumer), an analogous `registerStatusMachineRoutes` helper might be worth extracting.

**Forward-looking:**
- Phase 6 will add `reopenPeriod` (closed → open with closing-entries reversal), `lockPeriod` callers that auto-generate period-close Transactions, and a `closing_transactions uuid[]` column on `app.periods` referencing those Transactions. Each will append to this ADR.
- `metadata.status_history` (alongside `metadata.lifecycle_history` from ADR 0013) will migrate to the dedicated audit-log entity when that lands. The migration will drain both jsonb arrays into audit-log rows in a single change set; that's already on the backlog.
