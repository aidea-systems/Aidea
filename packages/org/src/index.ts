/**
 * Implementation of the org module (ADR 0018). See docs/modules/org.md.
 *
 * Other modules do not import from here; they will get an `@bi/org-api`
 * package when the first of them needs to call this module. `apps/api`
 * imports from here at the composition root.
 */

export { orgModule } from './module.js';
export { businessUnitLookup } from './api/business-unit-lookup.js';
export { orgMigrations } from './infrastructure/db/module-migrations.js';
export { businessUnits } from './infrastructure/db/tables/business-units.js';
export { businessUnitModules } from './infrastructure/db/tables/business-unit-modules.js';

export {
  BUSINESS_UNIT_NAME_MAX_LENGTH,
  type BusinessUnit,
  type UpdatableBusinessUnitFields,
} from './domain/business-unit.js';

export {
  type BusinessUnitCursor,
  type BusinessUnitListFilters,
  type BusinessUnitPage,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  findBusinessUnitById,
  listBusinessUnits,
} from './infrastructure/repositories/business-unit-repository.js';

export {
  type CreateBusinessUnitDeps,
  type CreateBusinessUnitError,
  type CreateBusinessUnitInput,
  createBusinessUnit,
} from './services/create-business-unit.js';
export {
  type UpdateBusinessUnitError,
  updateBusinessUnit,
} from './services/update-business-unit.js';
export {
  type DeactivateBusinessUnitError,
  deactivateBusinessUnit,
} from './services/deactivate-business-unit.js';
export {
  type ReactivateBusinessUnitError,
  reactivateBusinessUnit,
} from './services/reactivate-business-unit.js';

export type { ModuleState, SwitchHistoryEntry } from './domain/module-switch.js';
export { InvalidPresetError, type Preset, validatePresets } from './domain/preset.js';
export {
  type GetModuleStatesError,
  type ModuleSwitchDeps,
  getModuleStates,
} from './services/get-module-states.js';
export { type EnableModuleError, enableModule } from './services/enable-module.js';
export { type DisableModuleError, disableModule } from './services/disable-module.js';
export { type ModuleAccessError, checkModuleAccess } from './services/check-module-access.js';
