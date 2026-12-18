import type { ModuleDefinition } from '@bi/core';

/** The module's key, as it stands in a business unit's switches and in route paths. */
export const TASKS_MODULE_KEY = 'tasks';

/**
 * The tasks module's entry in the module registry (ADR 0018).
 *
 * Switchable: on or off per business unit. Depends on `org` (where, and
 * who works there) and on nothing else: a task can be about a room or a
 * table without this module knowing either. See docs/modules/tasks.md
 * and ADR 0028.
 */
export const tasksModule: ModuleDefinition = {
  key: TASKS_MODULE_KEY,
  alwaysOn: false,
  dependsOn: ['org'],
};
