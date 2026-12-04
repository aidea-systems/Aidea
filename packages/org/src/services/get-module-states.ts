import { type BusinessUnitId, type ModuleRegistry, type Result, err, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { ModuleState, ModuleSwitch } from '../domain/module-switch.js';
import { findModuleSwitches } from '../infrastructure/repositories/business-unit-module-repository.js';
import { findBusinessUnitById } from '../infrastructure/repositories/business-unit-repository.js';

/**
 * What the module-switch operations need from outside this module: the
 * registry of every module, supplied by the composition root.
 */
export type ModuleSwitchDeps = {
  modules: ModuleRegistry;
};

/**
 * Pure: every registered module, in registry order, with whether it is on
 * given a unit's switch rows. Always-on modules are on. A switchable
 * module is on only when it has a row saying so. Rows for keys that are
 * no longer registered are ignored.
 */
export function moduleStatesFor(
  registry: ModuleRegistry,
  switches: readonly ModuleSwitch[],
): ModuleState[] {
  const enabled = new Set(switches.filter((s) => s.isEnabled).map((s) => s.moduleKey));
  return registry.ordered.map((definition) => ({
    key: definition.key,
    alwaysOn: definition.alwaysOn,
    enabled: definition.alwaysOn || enabled.has(definition.key),
    dependsOn: definition.dependsOn,
  }));
}

export type GetModuleStatesError = { kind: 'BusinessUnitNotFound'; id: BusinessUnitId };

/** Every module and whether it is on for the business unit. */
export async function getModuleStates(
  db: Database,
  deps: ModuleSwitchDeps,
  id: BusinessUnitId,
): Promise<Result<ModuleState[], GetModuleStatesError>> {
  type Outcome = Result<ModuleState[], GetModuleStatesError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const businessUnit = await findBusinessUnitById(tx, id);
    if (businessUnit === null) {
      return err({ kind: 'BusinessUnitNotFound', id });
    }
    return ok(moduleStatesFor(deps.modules, await findModuleSwitches(tx, id)));
  });
}
