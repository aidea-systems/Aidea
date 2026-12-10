import { type LifecycleHistoryEntry, buildMetadataWithLifecycleEntry } from '@bi/core';

/**
 * What a deactivate or reactivate call has to write, worked out the
 * same way for a room type, a room and a rate plan (ADR 0013):
 *
 *   - `null`: nothing. The row already is in that state and no reason
 *     was given.
 *   - otherwise the new `metadata`, with the event appended to its
 *     lifecycle history, and `isActive`: the state to move to, or
 *     `null` when the row already is in it and only the reason is
 *     recorded.
 *
 * `moves` says whether the state changes, so the caller can run the
 * checks that only a real change needs.
 */
export function planLifecycleChange(
  current: { isActive: boolean; metadata: Record<string, unknown> },
  event: 'deactivate' | 'reactivate',
  reason: string | undefined,
  now: Date,
): { moves: boolean; isActive: boolean | null; metadata: Record<string, unknown> } | null {
  const target = event === 'reactivate';
  const moves = current.isActive !== target;
  if (!moves && reason === undefined) return null;
  const entry: LifecycleHistoryEntry = {
    event,
    reason: reason ?? null,
    occurredAt: now.toISOString(),
  };
  return {
    moves,
    isActive: moves ? target : null,
    metadata: buildMetadataWithLifecycleEntry(current.metadata, entry),
  };
}
