# ADR 0013: Update operation conventions

**Status:** Accepted
**Date:** 2026-04-29

## Context

Session 1.2 introduces the first update operation in the codebase (`updateParty`). Every business entity from this point forward will need updates, and the convention chosen now propagates across LegalEntity, Party, Account, BankAccount, Invoice, Payment, and beyond. Settling the convention in one ADR — before any update code lands — produces consistency and prevents per-entity drift.

Several decisions interact:

- **What's mutable vs immutable.** Some fields on every entity are immutable after creation (id, tenantId, foreign keys to parent entities, type discriminators, audit timestamps). Others change frequently (display names, contact details, jsonb metadata). The set of mutable fields must be encoded somewhere; the question is whether at the type layer or as runtime checks.

- **HTTP method semantics.** PATCH is idempotent by HTTP convention. Our service-layer operations should match — calling `updateParty` twice with the same input produces the same final state.

- **jsonb merge vs replace.** When a partial update touches a jsonb field (`metadata`, `addresses`, `contacts`), does the new value replace the existing one entirely or merge with it? Each approach has implications for idempotency and for what callers must send.

- **Deactivation as state transition vs field update.** Setting `is_active = false` and `deactivated_at = now()` is conceptually different from changing a display name. Bundling them into the same operation invites "deactivate this and rename it in one call," which is a category error.

## Decision

### Updatable fields are constrained at the type layer

Each entity exposes a public `Updatable<Entity>Fields` type listing exactly the fields that can be mutated via the update operation. The service signature uses `Partial<Updatable<Entity>Fields>`:

```ts
type UpdatablePartyFields = {
  displayName: string;
  addresses: readonly Address[];
  contacts: readonly Contact[];
  bankAccounts: readonly BankAccountInfo[];
  metadata: Record<string, unknown>;
  // Notably absent: id, tenantId, legalEntityId, type, isActive, deactivatedAt, createdAt, updatedAt, taxIds
};

function updateParty(
  id: PartyId,
  fields: Partial<UpdatablePartyFields>,
): Promise<Result<Party, UpdatePartyError>>;
```

Attempting to update `legalEntityId` is a compile error, not a runtime check. The set of mutable fields is reviewable as a single declaration per entity, and the type system enforces it across all callers (service layer, HTTP handlers, tests).

`taxIds` is intentionally not in `UpdatablePartyFields` — tax IDs have their own lifecycle operations (`addPartyTaxId`, `removePartyTaxId`) once Session 1.2c implements them, because they have referential consequences (uniqueness, OIB validation) that bundling into a generic update would obscure.

### jsonb fields use replace semantics, not merge

When a field appears in the partial update with a jsonb value (`addresses`, `contacts`, `metadata`), the new value replaces the existing field entirely. There is no merge. Calling `updateParty(id, { addresses: [a1] })` followed by `updateParty(id, { addresses: [a2] })` results in `addresses = [a2]`, not `[a1, a2]`.

This preserves idempotency: the same call twice produces the same final state. Merge semantics would break idempotency in the presence of concurrent updates and require callers to think about ordering.

The cost: callers performing a partial change to a jsonb field must read the current state, modify, and write back the full new value. This is an explicit trade-off; we'd rather force callers to be explicit about the new state than risk silent merge surprises.

For arrays specifically (addresses, contacts, bankAccounts), this means callers append/remove/reorder client-side and send the full new array. Future operations on individual array elements (`addPartyAddress`, `removePartyAddress`) can be added per-entity if a real consumer needs finer granularity; we don't pre-build them.

### Deactivation is a separate operation, not a field update

`is_active` and `deactivated_at` are not in `UpdatablePartyFields`. Lifecycle transitions are explicit operations:

```ts
function deactivateParty(id: PartyId, reason?: string): Promise<Result<Party, DeactivatePartyError>>;
function reactivateParty(id: PartyId, reason?: string): Promise<Result<Party, ReactivatePartyError>>;
```

This separation captures three properties:
- Lifecycle transitions have audit semantics (we want to know *when* deactivation happened) that field updates don't.
- Combining "deactivate this and change its display name in one call" is a category error — they're distinct intents.
- Reactivation is sometimes a privileged operation in ways that field updates aren't.

### Deactivate/reactivate are idempotent

`deactivateParty` on an already-inactive Party returns `ok(party)` with the existing `deactivatedAt` preserved; the operation is a no-op. Same for reactivate on an already-active Party.

This matches HTTP POST-to-/deactivate idempotency expectations: calling twice with the same intent doesn't fail the second time. The first call's timestamp is preserved; subsequent calls don't overwrite it.

The `reason` parameter, if provided, is appended to a lifecycle history in `metadata.lifecycle_history` (an append-only array of `{ event, reason, occurredAt }` objects). Even no-op calls append to this history when a reason is provided, because the *attempt* is auditable even if the state didn't change. When the dedicated audit-log entity lands (per `docs/domain-model.md` "Things explicitly not included yet"), this lifecycle history migrates to it.

### Update operation errors are tagged plain objects

Per ADR 0011. Common kinds:

```ts
type UpdatePartyError =
  | { kind: 'PartyNotFound'; id: PartyId }
  | { kind: 'CannotUpdateSelfParty'; id: PartyId };

type DeactivatePartyError =
  | { kind: 'PartyNotFound'; id: PartyId }
  | { kind: 'CannotDeactivateSelfParty'; id: PartyId };
```

Self-Parties forbid both `updateParty` and `deactivateParty` directly. Self-Party lifecycle is owned by the parent LegalEntity's lifecycle; cascading deactivation lands in a future `deactivateLegalEntity` operation (backlog).

### Schema migrations that move data between representations include verification before destructive steps

When a migration extracts data from one representation to another (jsonb to normalized table, single column to multi-column, etc.), the migration includes a verification step that asserts the new representation is complete before dropping the old one. Pattern:

```sql
-- 1. Create new representation
CREATE TABLE app.party_tax_ids (...);

-- 2. Backfill
INSERT INTO app.party_tax_ids (...) SELECT ... FROM app.parties WHERE ...;

-- 3. Verify count match before destruction
DO $$
DECLARE
  source_count int;
  target_count int;
BEGIN
  SELECT COALESCE(SUM(jsonb_array_length(tax_ids)), 0) INTO source_count FROM app.parties;
  SELECT COUNT(*) INTO target_count FROM app.party_tax_ids;
  IF source_count <> target_count THEN
    RAISE EXCEPTION 'Backfill verification failed: source=% target=%', source_count, target_count;
  END IF;
END $$;

-- 4. Drop old representation
ALTER TABLE app.parties DROP COLUMN tax_ids;
```

The verification protects against silent data loss when the migration runs against unexpected production data shapes. There's no production data today; the convention exists so the next jsonb-to-normalized migration (likely `addresses` or `contacts` later) inherits the safety pattern.

## Alternatives considered

**Full-replace PUT-style updates.** Rejected. Forces callers to send the full entity state on every change, increases payload size, and makes "update one field without reading first" impossible. The PATCH-style partial update with explicit `Updatable<Entity>Fields` gets the safety benefits without the round-trip cost.

**Operation-style updates (`renameParty`, `setPartyDisplayName`, etc.).** Rejected as the default pattern. Most expressive but doesn't compose with HTTP PATCH cleanly and produces N service operations for what's conceptually one. Reserved for cases where an operation has unique semantics — `addPartyTaxId` justifies a dedicated operation because tax IDs have validation, uniqueness, and audit consequences that don't fit into a generic update.

**Runtime-checked mutability instead of type-layer.** Rejected. Runtime checks catch the bug at runtime (in tests, hopefully); type-layer enforcement catches it at compile time. Same end, much earlier signal.

**jsonb merge semantics.** Considered for `metadata` specifically (where merge feels natural for "add a new key"). Rejected because mixing merge and replace across fields creates a per-field rule that's easy to misremember. Uniform replace is simpler and correct; callers wanting merge behavior do it client-side and send the full new object.

**Bundled deactivate-via-`isActive`-field-update.** Rejected. Bundling lifecycle into field updates loses audit semantics, creates ambiguity around `deactivated_at` (does the partial update set it? unset it?), and invites "deactivate AND rename" calls that are category errors.

**Failure on already-inactive deactivate (non-idempotent).** Rejected. POST-to-/deactivate twice with the same intent failing the second time is a usability anti-pattern. Idempotency is the HTTP convention and matches user expectations.

## Consequences

**Positive:**
- Update semantics are uniform across entities; reading one entity's update operation tells you how all of them work.
- Compile-time enforcement of immutable fields catches mistakes at the earliest possible point.
- Idempotency is preserved naturally; callers don't need to worry about ordering or partial-state surprises.
- Lifecycle transitions are explicit and auditable.
- Migration safety pattern propagates to future schema reshapes without per-migration reinvention.

**Negative:**
- Callers performing partial jsonb-field changes must read-modify-write. Slight overhead in HTTP scenarios where the read could have been skipped; acceptable cost for the safety.
- Each entity needs a dedicated `Updatable<Entity>Fields` type. Boilerplate scales linearly with entity count; mitigated by being a single declaration per entity reviewable in one place.
- Lifecycle history in `metadata.lifecycle_history` is a stopgap until the audit-log entity lands. Risk of drift if migration to the audit log doesn't happen cleanly; flag in backlog.

**Neutral:**
- The convention is project-wide from this ADR onward. Existing code (just `LegalEntity`, which has no update operation) is not retrofitted; the ADR governs new operations.
- ADR 0013 supplements ADR 0011 (tagged errors) and ADR 0009 (no hard deletes); doesn't replace them.
