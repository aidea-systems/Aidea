/**
 * Lifecycle event history per ADR 0013 — entity-agnostic shape used by
 * the deactivate/reactivate services across multiple entities.
 *
 * Stored inside the entity's `metadata.lifecycle_history` jsonb array.
 * `occurredAt` is an ISO timestamp string (the JSON-friendly choice for
 * jsonb storage; deserialization back to Date is the consumer's call).
 *
 * Stopgap until the dedicated audit-log entity lands (per
 * `docs/domain-model.md` "Things explicitly not included yet"). When
 * that lands, the lifecycle services migrate to writing audit rows
 * instead of metadata; this type definition then either moves to the
 * audit module or is deleted entirely.
 *
 * Extracted to an entity-neutral module in Session 1.3b once Account
 * became the second consumer alongside Party, and moved from
 * `@bi/financial` to `@bi/core` on 2026-12-04 when the `org` module
 * became the first consumer outside the financial module.
 */
export type LifecycleHistoryEntry = {
  readonly event: 'deactivate' | 'reactivate';
  readonly reason: string | null;
  readonly occurredAt: string;
};

/**
 * Pure helper: returns a new `metadata` object with the given lifecycle
 * entry appended to `metadata.lifecycle_history`. The existing array
 * (if any) is preserved by reference and a fresh array with the appended
 * entry is materialized; absent or non-array values get initialized as
 * a single-entry array.
 *
 * Read-modify-write in JS keeps the lifecycle services free of
 * jsonb-concat SQL fragments and consistent with ADR 0013's
 * replace-not-merge rule for jsonb writes.
 */
export function buildMetadataWithLifecycleEntry(
  metadata: Record<string, unknown>,
  entry: LifecycleHistoryEntry,
): Record<string, unknown> {
  const existing = metadata.lifecycle_history;
  const history = Array.isArray(existing) ? existing : [];
  return { ...metadata, lifecycle_history: [...history, entry] };
}
