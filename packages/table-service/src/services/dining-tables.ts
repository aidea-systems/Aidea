import {
  type BusinessUnitId,
  type DiningAreaId,
  type DiningTableId,
  type LifecycleHistoryEntry,
  type Result,
  type TabId,
  buildMetadataWithLifecycleEntry,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import {
  DEFAULT_DINING_TABLE_SHAPE,
  type DiningTable,
  type DiningTableShape,
  type TablePosition,
  type UpdatableDiningTableFields,
} from '../domain/dining-table.js';
import { lockDiningAreaById } from '../infrastructure/repositories/dining-area-repository.js';
import {
  findDiningTableById,
  insertDiningTable,
  isDiningTableLabelUniqueViolation,
  lockDiningTableById,
  updateDiningTableFields,
  writeDiningTableLifecycle,
} from '../infrastructure/repositories/dining-table-repository.js';
import { findOpenTabOfTable } from '../infrastructure/repositories/tab-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TableServiceDeps } from './table-service-deps.js';

/**
 * The services for a venue's tables (docs/modules/table-service.md,
 * "DiningTable"). Simple data with no money in it, so they share one
 * file.
 *
 * Every one requires an active business unit of the caller's tenant
 * and is scoped to it: a table or an area of another unit is not found.
 */

type FloorDeps = Pick<TableServiceDeps, 'businessUnits' | 'clock'>;

export type DiningAreaForTableError =
  | { kind: 'DiningAreaNotFound'; id: DiningAreaId }
  | { kind: 'DiningAreaInactive'; id: DiningAreaId };

/**
 * The area a table is about to stand in: of this unit, and active.
 * Its row is locked, so that it cannot be deactivated before this
 * transaction has put the table into it.
 */
async function requireActiveArea(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: DiningAreaId,
): Promise<Result<null, DiningAreaForTableError>> {
  const area = await lockDiningAreaById(tx, businessUnitId, id);
  if (area === null) return err({ kind: 'DiningAreaNotFound', id });
  if (!area.isActive) return err({ kind: 'DiningAreaInactive', id });
  return ok(null);
}

/**
 * `label` must already be trimmed. `sortOrder` defaults to 0, `shape`
 * to square, `metadata` to `{}`. Without a `position` the table is not
 * on a plan.
 */
export type CreateDiningTableInput = {
  businessUnitId: BusinessUnitId;
  diningAreaId: DiningAreaId;
  label: string;
  seats: number;
  sortOrder?: number;
  shape?: DiningTableShape;
  position?: TablePosition | null;
  metadata?: Record<string, unknown>;
};

export type CreateDiningTableError =
  | BusinessUnitGateError
  | DiningAreaForTableError
  | { kind: 'DiningTableLabelAlreadyExists'; label: string };

/**
 * Create a table in an active area of a business unit. The label must
 * be free in that unit (ignoring letter case, counting deactivated
 * tables).
 */
export async function createDiningTable(
  db: Database,
  deps: Pick<TableServiceDeps, 'businessUnits'>,
  input: CreateDiningTableInput,
): Promise<Result<DiningTable, CreateDiningTableError>> {
  try {
    type Outcome = Result<DiningTable, CreateDiningTableError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const area = await requireActiveArea(tx, unit.value.id, input.diningAreaId);
      if (!isOk(area)) return err(area.error);

      const table = await insertDiningTable(tx, {
        tenantId: ctx.tenantId,
        businessUnitId: unit.value.id,
        diningAreaId: input.diningAreaId,
        label: input.label,
        seats: input.seats,
        sortOrder: input.sortOrder ?? 0,
        shape: input.shape ?? DEFAULT_DINING_TABLE_SHAPE,
        position: input.position ?? null,
        metadata: input.metadata ?? {},
      });
      return ok(table);
    });
  } catch (e: unknown) {
    if (isDiningTableLabelUniqueViolation(e)) {
      return err({ kind: 'DiningTableLabelAlreadyExists', label: input.label });
    }
    throw e;
  }
}

export type UpdateDiningTableError =
  | BusinessUnitGateError
  | DiningAreaForTableError
  | { kind: 'DiningTableNotFound'; id: DiningTableId }
  | { kind: 'CannotUpdateInactiveDiningTable'; id: DiningTableId }
  | { kind: 'DiningTableLabelAlreadyExists'; label: string };

/**
 * Change a table's area, label, seats, order, shape, position on the
 * plan or metadata (ADR 0013). A new area must be an active area of the
 * same unit. A table can be moved and renamed while it has an open tab:
 * the tab is of the table, not of its label.
 */
export async function updateDiningTable(
  db: Database,
  deps: Pick<TableServiceDeps, 'businessUnits'>,
  businessUnitId: BusinessUnitId,
  id: DiningTableId,
  fields: Partial<UpdatableDiningTableFields>,
): Promise<Result<DiningTable, UpdateDiningTableError>> {
  try {
    type Outcome = Result<DiningTable, UpdateDiningTableError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const table = await findDiningTableById(tx, businessUnitId, id);
      if (table === null) return err({ kind: 'DiningTableNotFound', id });
      if (!table.isActive) return err({ kind: 'CannotUpdateInactiveDiningTable', id });

      if (fields.diningAreaId !== undefined && fields.diningAreaId !== table.diningAreaId) {
        const area = await requireActiveArea(tx, businessUnitId, fields.diningAreaId);
        if (!isOk(area)) return err(area.error);
      }

      await updateDiningTableFields(tx, id, fields);

      const refreshed = await findDiningTableById(tx, businessUnitId, id);
      if (refreshed === null) {
        throw new Error(`updateDiningTable: table ${id} disappeared mid-transaction`);
      }
      return ok(refreshed);
    });
  } catch (e: unknown) {
    if (isDiningTableLabelUniqueViolation(e) && fields.label !== undefined) {
      return err({ kind: 'DiningTableLabelAlreadyExists', label: fields.label });
    }
    throw e;
  }
}

export type DiningTableLifecycleError =
  | BusinessUnitGateError
  | { kind: 'DiningTableNotFound'; id: DiningTableId }
  | { kind: 'DiningTableHasOpenTab'; id: DiningTableId; tabId: TabId }
  | { kind: 'DiningAreaInactive'; id: DiningAreaId };

async function changeDiningTableLifecycle(
  db: Database,
  deps: FloorDeps,
  businessUnitId: BusinessUnitId,
  id: DiningTableId,
  event: 'deactivate' | 'reactivate',
  reason: string | undefined,
): Promise<Result<DiningTable, DiningTableLifecycleError>> {
  type Outcome = Result<DiningTable, DiningTableLifecycleError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    // The table's row, as for every write to its tab: nothing can be
    // put on the table while it is being taken out of use.
    const current = await lockDiningTableById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'DiningTableNotFound', id });

    const target = event === 'reactivate';
    const stateChange = current.isActive !== target;
    const reasonValue: string | null = reason ?? null;
    if (!stateChange && reasonValue === null) return ok(current);

    if (stateChange && event === 'deactivate') {
      const openTab = await findOpenTabOfTable(tx, id);
      if (openTab !== null) {
        return err({ kind: 'DiningTableHasOpenTab', id, tabId: openTab.id });
      }
    }
    if (stateChange && event === 'reactivate') {
      // An active table stands in an active area, always.
      const area = await requireActiveArea(tx, businessUnitId, current.diningAreaId);
      if (!isOk(area)) {
        if (area.error.kind === 'DiningAreaNotFound') {
          // dining_tables_area_in_business_unit_fk says it exists.
          throw new Error(`dining table ${id}: its area is missing`);
        }
        return err(area.error);
      }
    }

    const entry: LifecycleHistoryEntry = {
      event,
      reason: reasonValue,
      occurredAt: deps.clock().toISOString(),
    };
    const metadata = buildMetadataWithLifecycleEntry(current.metadata, entry);
    await writeDiningTableLifecycle(tx, id, stateChange ? target : null, metadata);

    const refreshed = await findDiningTableById(tx, businessUnitId, id);
    if (refreshed === null) {
      throw new Error(`dining table ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}

/**
 * Deactivate a table. Refused while it has an open tab. Idempotent
 * (ADR 0013): a repeat without a reason changes nothing; one with a
 * reason only records it.
 */
export function deactivateDiningTable(
  db: Database,
  deps: FloorDeps,
  businessUnitId: BusinessUnitId,
  id: DiningTableId,
  reason?: string,
): Promise<Result<DiningTable, DiningTableLifecycleError>> {
  return changeDiningTableLifecycle(db, deps, businessUnitId, id, 'deactivate', reason);
}

/** Reactivate a table. Its area must be active. Idempotent like `deactivateDiningTable`. */
export function reactivateDiningTable(
  db: Database,
  deps: FloorDeps,
  businessUnitId: BusinessUnitId,
  id: DiningTableId,
  reason?: string,
): Promise<Result<DiningTable, DiningTableLifecycleError>> {
  return changeDiningTableLifecycle(db, deps, businessUnitId, id, 'reactivate', reason);
}
