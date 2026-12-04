import type { ModuleDefinition } from '@bi/core';

/**
 * The org module's entry in the module registry (ADR 0018).
 *
 * Always on: every operational module works inside a business unit, and
 * the per-unit switches live here. Depends on `financial` because a
 * business unit belongs to a legal entity.
 */
export const orgModule: ModuleDefinition = {
  key: 'org',
  alwaysOn: true,
  dependsOn: ['financial'],
};
