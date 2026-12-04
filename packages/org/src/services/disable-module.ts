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

export type DisableModuleError =
  | { kind: 'BusinessUnitNotFound'; id: BusinessUnitId }
  | { kind: 'UnknownModule'; moduleKey: string }
  | { kind: 'ModuleAlwaysOn'; moduleKey: string }
  | { kind: 'DependentModulesEnabled'; moduleKey: string; dependents: string[] };

/**
 * Switch a module off for a business unit. See "Module switch" in
 * docs/modules/org.md for the rules.
 *
 * Allowed for an inactive business unit: turning things off is never
 * blocked by the unit's own state. Refused while a module that depends on
 * this one is still on. Nothing is deleted; the switch row stays with
 * `is_enabled = false`.
 *
 * Idempotent, like `enableModule`: repeating without a reason changes
 * nothing, repeating with one only grows the history.
 */
export async function disableModule(
  db: Database,
  deps: ModuleSwitchDeps,
  id: BusinessUnitId,
  moduleKey: string,
  reason?: string,
): Promise<Result<ModuleState[], DisableModuleError>> {
  type Outcome = Result<ModuleState[], DisableModuleError>;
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

    const switches = await findModuleSwitches(tx, id);
    const states = moduleStatesFor(deps.modules, switches);
    const enabled = new Set(states.filter((s) => s.enabled).map((s) => s.key));

    const dependents = deps.modules
      .dependentsOf(moduleKey)
      .map((d) => d.key)
      .filter((key) => enabled.has(key));
    if (dependents.length > 0) {
      return err({ kind: 'DependentModulesEnabled', moduleKey, dependents });
    }

    const existing = switches.find((s) => s.moduleKey === moduleKey);
    if (existing?.isEnabled !== true && reason === undefined) {
      return ok(states);
    }

    const entry: SwitchHistoryEntry = {
      event: 'disable',
      reason: reason ?? null,
      by: ctx.userId,
      occurredAt: new Date().toISOString(),
    };
    await writeModuleSwitch(tx, {
      tenantId: ctx.tenantId,
      businessUnitId: id,
      moduleKey,
      isEnabled: false,
      metadata: buildMetadataWithSwitchEntry(existing?.metadata ?? {}, entry),
    });

    return ok(moduleStatesFor(deps.modules, await findModuleSwitches(tx, id)));
  });
}
