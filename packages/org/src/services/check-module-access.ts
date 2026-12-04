import { type BusinessUnitId, type Result, err, ok } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { BusinessUnit } from '../domain/business-unit.js';
import { findModuleSwitch } from '../infrastructure/repositories/business-unit-module-repository.js';
import { findBusinessUnitById } from '../infrastructure/repositories/business-unit-repository.js';
import type { ModuleSwitchDeps } from './get-module-states.js';

export type ModuleAccessError =
  | { kind: 'BusinessUnitNotFound'; id: BusinessUnitId }
  | { kind: 'ModuleNotEnabled'; id: BusinessUnitId; moduleKey: string };

/**
 * The check behind the API's module guard: the business unit must exist
 * in the caller's tenant, and the module must be on for it. Returns the
 * business unit so the caller does not have to load it again.
 *
 * Takes a transaction rather than opening one, so a caller can run it
 * inside the transaction that does the work.
 *
 * An inactive business unit passes: its history stays readable. Blocking
 * new activity on an inactive unit is each module's own write rule.
 *
 * Throws for a module key that is not registered. That is a guard
 * configured with a module that does not exist, a programming error, not
 * something a request can cause.
 */
export async function checkModuleAccess(
  tx: TenantTx,
  deps: ModuleSwitchDeps,
  id: BusinessUnitId,
  moduleKey: string,
): Promise<Result<BusinessUnit, ModuleAccessError>> {
  const definition = deps.modules.get(moduleKey);
  if (definition === undefined) {
    throw new Error(`checkModuleAccess: "${moduleKey}" is not a registered module`);
  }

  const businessUnit = await findBusinessUnitById(tx, id);
  if (businessUnit === null) {
    return err({ kind: 'BusinessUnitNotFound', id });
  }
  if (definition.alwaysOn) {
    return ok(businessUnit);
  }

  const moduleSwitch = await findModuleSwitch(tx, id, moduleKey);
  if (moduleSwitch?.isEnabled !== true) {
    return err({ kind: 'ModuleNotEnabled', id, moduleKey });
  }
  return ok(businessUnit);
}
