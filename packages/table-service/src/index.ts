/**
 * Implementation of the table-service module: a venue's tables, and
 * what each table has ordered until it pays. See
 * docs/modules/table-service.md and ADR 0023.
 *
 * Other modules must not import from here. apps/api imports this package
 * at the composition root to register the module, run its migrations
 * and serve its routes.
 */

export { TABLE_SERVICE_MODULE_KEY, tableServiceModule } from './module.js';
export { tableServiceMigrations } from './infrastructure/db/module-migrations.js';
export { diningAreas } from './infrastructure/db/tables/dining-areas.js';
export { diningTables } from './infrastructure/db/tables/dining-tables.js';
export { tabs } from './infrastructure/db/tables/tabs.js';
export { tabLines } from './infrastructure/db/tables/tab-lines.js';

// Domain types.
export {
  DINING_AREA_NAME_MAX_LENGTH,
  type DiningArea,
  type UpdatableDiningAreaFields,
} from './domain/dining-area.js';
export {
  DEFAULT_DINING_TABLE_SHAPE,
  DINING_TABLE_LABEL_MAX_LENGTH,
  DINING_TABLE_SEATS_MAX,
  DINING_TABLE_SHAPES,
  TABLE_POSITION_MAX,
  type DiningTable,
  type DiningTableShape,
  type InvalidDiningTableShapeError,
  type InvalidTablePositionError,
  type TablePosition,
  parseDiningTableShape,
  parseTablePosition,
  type UpdatableDiningTableFields,
} from './domain/dining-table.js';
export {
  TAB_LINE_QUANTITY_MAX,
  TAB_REMOVAL_REASON_MAX_LENGTH,
  TAB_REQUEST_MAX_LINES,
  TAB_STATUSES,
  type Tab,
  type TabActor,
  type TabItem,
  type TabLine,
  type TabStatus,
  type TabView,
  whatIsOnTab,
} from './domain/tab.js';

// Reads.
export {
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  type DiningAreaCursor,
  type DiningAreaListFilters,
  type DiningAreaPage,
  findDiningAreaById,
  listDiningAreas,
} from './infrastructure/repositories/dining-area-repository.js';
export {
  type DiningTableCursor,
  type DiningTableListFilters,
  type DiningTablePage,
  findDiningTableById,
  listDiningTables,
} from './infrastructure/repositories/dining-table-repository.js';
export {
  findOpenTabOfTable,
  findTabById,
  listTabLines,
} from './infrastructure/repositories/tab-repository.js';
export {
  type Floor,
  type FloorArea,
  type FloorTable,
  readFloor,
  readTableTab,
} from './services/read-floor.js';

// Services.
export type { TableServiceDeps } from './services/table-service-deps.js';
export type { BusinessUnitGateError } from './services/require-active-business-unit.js';
export {
  type CreateDiningAreaError,
  type CreateDiningAreaInput,
  type DiningAreaLifecycleError,
  type UpdateDiningAreaError,
  createDiningArea,
  deactivateDiningArea,
  reactivateDiningArea,
  updateDiningArea,
} from './services/dining-areas.js';
export {
  type CreateDiningTableError,
  type CreateDiningTableInput,
  type DiningAreaForTableError,
  type DiningTableLifecycleError,
  type UpdateDiningTableError,
  createDiningTable,
  deactivateDiningTable,
  reactivateDiningTable,
  updateDiningTable,
} from './services/dining-tables.js';
export type {
  DiningTableNotFoundError,
  StaffSessionError,
  TabChange,
} from './services/tab-steps.js';
export {
  type AddToTabError,
  type AddToTabInput,
  type AddToTabLineInput,
  addToTab,
} from './services/add-to-tab.js';
export {
  type RemoveFromTabError,
  type RemoveFromTabInput,
  removeFromTab,
} from './services/remove-from-tab.js';
export { type PaidTab, type PayTabError, type PayTabInput, payTab } from './services/pay-tab.js';
