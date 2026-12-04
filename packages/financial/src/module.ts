import type { ModuleDefinition } from '@bi/core';

/**
 * The financial module's entry in the module registry (ADR 0018).
 *
 * Always on: the ledger is what every other module posts to and what the
 * owner's overview reads. It depends on nothing, and its migrations also
 * create the `app` schema and the control-plane tables, so it is first in
 * every ordering.
 */
export const financialModule: ModuleDefinition = {
  key: 'financial',
  alwaysOn: true,
  dependsOn: [],
};
