import { type BusinessUnitId, type Result, err, getCurrentTenantContext, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type ModuleState,
  type SwitchHistoryEntry,
  buildMetadataWithSwitchEntry,
} from '../domain/module-switch.js';
import {
  findModuleSwitches,
  writeModuleSwitch,
} from '../infrastructure/repositories/business-unit-module-repository.js';
import { lockBusinessUnitById } from '../infrastructure/repositories/business-unit-repository.js';
import { type ModuleSwitchDeps, moduleStatesFor } from './get-module-states.js';

export type EnableModuleError =
  | { kind: 'BusinessUnitNotFound'; id: BusinessUnitId }
  | { kind: 'BusinessUnitInactive'; id: BusinessUnitId }
  | { kind: 'UnknownModule'; moduleKey: string }
  | { kind: 'ModuleAlwaysOn'; moduleKey: string }
  | { kind: 'DependenciesNotEnabled'; moduleKey: string; missing: string[] };

/**
 * Switch a module on for a business unit. See "Module switch" in
 * docs/modules/org.md for the rules.
 *
 * The business unit row is locked first, so the dependency check below
 * cannot be invalidated by a concurrent switch change on the same unit.
 *
 * Idempotent: switching on a module that is already on changes nothing,
 * unless a `reason` is given, in which case only the history grows.
 * Returns the unit's full module list after the change.
 */
export async function enableModule(
  db: Database,
  deps: ModuleSwitchDeps,
  id: BusinessUnitId,
  moduleKey: string,
  reason?: string,
): Promise<Result<ModuleState[], EnableModuleError>> {
  type Outcome = Result<ModuleState[], EnableModuleError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();

    const businessUnit = await lockBusinessUnitById(tx, id);
    if (businessUnit === null) {
      return err({ kind: 'BusinessUnitNotFound', id });
    }
    const definition = deps.modules.get(moduleKey);
    if (definition === undefined) {
      return err({ kind: 'UnknownModule', moduleKey });
    }
    if (definition.alwaysOn) {
      return err({ kind: 'ModuleAlwaysOn', moduleKey });
    }
    if (!businessUnit.isActive) {
      return err({ kind: 'BusinessUnitInactive', id });
    }

    const switches = await findModuleSwitches(tx, id);
    const states = moduleStatesFor(deps.modules, switches);
    const enabled = new Set(states.filter((s) => s.enabled).map((s) => s.key));

    const missing = definition.dependsOn.filter((key) => !enabled.has(key));
    if (missing.length > 0) {
      return err({ kind: 'DependenciesNotEnabled', moduleKey, missing });
    }

    const existing = switches.find((s) => s.moduleKey === moduleKey);
    if (existing?.isEnabled === true && reason === undefined) {
      return ok(states);
    }

    const entry: SwitchHistoryEntry = {
      event: 'enable',
      reason: reason ?? null,
      by: ctx.userId,
      occurredAt: new Date().toISOString(),
    };
    await writeModuleSwitch(tx, {
      tenantId: ctx.tenantId,
      businessUnitId: id,
      moduleKey,
      isEnabled: true,
      metadata: buildMetadataWithSwitchEntry(existing?.metadata ?? {}, entry),
    });

    return ok(moduleStatesFor(deps.modules, await findModuleSwitches(tx, id)));
  });
}
