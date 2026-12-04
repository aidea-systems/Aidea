/**
 * Module switches: which switchable modules are on for a business unit.
 * See "Module switch" in docs/modules/org.md.
 */

/** A stored switch: one row of `app.business_unit_modules`. */
export type ModuleSwitch = {
  readonly moduleKey: string;
  readonly isEnabled: boolean;
  readonly metadata: Record<string, unknown>;
};

/**
 * What a client needs to know about one module for one business unit.
 * Always-on modules are reported with `enabled: true`.
 */
export type ModuleState = {
  readonly key: string;
  readonly alwaysOn: boolean;
  readonly enabled: boolean;
  readonly dependsOn: readonly string[];
};

/**
 * One change to a switch, stored in `metadata.switch_history`.
 * `occurredAt` is an ISO timestamp string, as in `LifecycleHistoryEntry`.
 * `by` is the acting user's id (`SYSTEM_ACTOR_ID` for system work).
 */
export type SwitchHistoryEntry = {
  readonly event: 'enable' | 'disable';
  readonly reason: string | null;
  readonly by: string;
  readonly occurredAt: string;
};

/**
 * Pure helper: a new metadata object with the entry appended to
 * `metadata.switch_history`. Mirrors `buildMetadataWithLifecycleEntry`.
 */
export function buildMetadataWithSwitchEntry(
  metadata: Record<string, unknown>,
  entry: SwitchHistoryEntry,
): Record<string, unknown> {
  const existing = metadata.switch_history;
  const history = Array.isArray(existing) ? existing : [];
  return { ...metadata, switch_history: [...history, entry] };
}
