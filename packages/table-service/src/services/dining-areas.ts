import {
  type BusinessUnitId,
  type DiningAreaId,
  type LifecycleHistoryEntry,
  type Result,
  buildMetadataWithLifecycleEntry,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { DiningArea, UpdatableDiningAreaFields } from '../domain/dining-area.js';
import {
  findDiningAreaById,
  insertDiningArea,
  isDiningAreaNameUniqueViolation,
  lockDiningAreaById,
  updateDiningAreaFields,
  writeDiningAreaLifecycle,
} from '../infrastructure/repositories/dining-area-repository.js';
import { countActiveTablesInArea } from '../infrastructure/repositories/dining-table-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TableServiceDeps } from './table-service-deps.js';

/**
 * The services for a venue's dining areas (docs/modules/
 * table-service.md, "DiningArea"). Simple data with no money in it, so
 * the four of them share one file.
 *
 * Every one requires an active business unit of the caller's tenant
 * and is scoped to it: an area of another unit is not found.
 */

type FloorDeps = Pick<TableServiceDeps, 'businessUnits' | 'clock'>;

/** `name` must already be trimmed. `sortOrder` defaults to 0, `metadata` to `{}`. */
export type CreateDiningAreaInput = {
  businessUnitId: BusinessUnitId;
  name: string;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

export type CreateDiningAreaError =
  | BusinessUnitGateError
  | { kind: 'DiningAreaNameAlreadyExists'; name: string };

/**
 * Create a dining area in a business unit. The name must be free in
 * that unit (ignoring letter case, counting deactivated areas).
 */
export async function createDiningArea(
  db: Database,
  deps: Pick<TableServiceDeps, 'businessUnits'>,
  input: CreateDiningAreaInput,
): Promise<Result<DiningArea, CreateDiningAreaError>> {
  try {
    type Outcome = Result<DiningArea, CreateDiningAreaError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const area = await insertDiningArea(tx, {
        tenantId: ctx.tenantId,
        businessUnitId: unit.value.id,
        name: input.name,
        sortOrder: input.sortOrder ?? 0,
        metadata: input.metadata ?? {},
      });
      return ok(area);
    });
  } catch (e: unknown) {
    if (isDiningAreaNameUniqueViolation(e)) {
      return err({ kind: 'DiningAreaNameAlreadyExists', name: input.name });
    }
    throw e;
  }
}

export type UpdateDiningAreaError =
  | BusinessUnitGateError
  | { kind: 'DiningAreaNotFound'; id: DiningAreaId }
  | { kind: 'CannotUpdateInactiveDiningArea'; id: DiningAreaId }
  | { kind: 'DiningAreaNameAlreadyExists'; name: string };

/** Change an area's name, order or metadata (ADR 0013). An empty change returns the area as it is. */
export async function updateDiningArea(
  db: Database,
  deps: Pick<TableServiceDeps, 'businessUnits'>,
  businessUnitId: BusinessUnitId,
  id: DiningAreaId,
  fields: Partial<UpdatableDiningAreaFields>,
): Promise<Result<DiningArea, UpdateDiningAreaError>> {
  try {
    type Outcome = Result<DiningArea, UpdateDiningAreaError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const area = await findDiningAreaById(tx, businessUnitId, id);
      if (area === null) return err({ kind: 'DiningAreaNotFound', id });
      if (!area.isActive) return err({ kind: 'CannotUpdateInactiveDiningArea', id });

      await updateDiningAreaFields(tx, id, fields);

      const refreshed = await findDiningAreaById(tx, businessUnitId, id);
      if (refreshed === null) {
        throw new Error(`updateDiningArea: area ${id} disappeared mid-transaction`);
      }
      return ok(refreshed);
    });
  } catch (e: unknown) {
    if (isDiningAreaNameUniqueViolation(e) && fields.name !== undefined) {
      return err({ kind: 'DiningAreaNameAlreadyExists', name: fields.name });
    }
    throw e;
  }
}

export type DiningAreaLifecycleError =
  | BusinessUnitGateError
  | { kind: 'DiningAreaNotFound'; id: DiningAreaId }
  | { kind: 'DiningAreaHasActiveTables'; id: DiningAreaId; activeTables: number };

async function changeDiningAreaLifecycle(
  db: Database,
  deps: FloorDeps,
  businessUnitId: BusinessUnitId,
  id: DiningAreaId,
  event: 'deactivate' | 'reactivate',
  reason: string | undefined,
): Promise<Result<DiningArea, DiningAreaLifecycleError>> {
  type Outcome = Result<DiningArea, DiningAreaLifecycleError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    // Locked, so that a table cannot be put into the area while it is
    // being deactivated: creating and moving a table lock it too.
    const current = await lockDiningAreaById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'DiningAreaNotFound', id });

    const target = event === 'reactivate';
    const stateChange = current.isActive !== target;
    const reasonValue: string | null = reason ?? null;
    if (!stateChange && reasonValue === null) return ok(current);

    if (stateChange && event === 'deactivate') {
      const activeTables = await countActiveTablesInArea(tx, id);
      if (activeTables > 0) {
        return err({ kind: 'DiningAreaHasActiveTables', id, activeTables });
      }
    }

    const entry: LifecycleHistoryEntry = {
      event,
      reason: reasonValue,
      occurredAt: deps.clock().toISOString(),
    };
    const metadata = buildMetadataWithLifecycleEntry(current.metadata, entry);
    await writeDiningAreaLifecycle(tx, id, stateChange ? target : null, metadata);

    const refreshed = await findDiningAreaById(tx, businessUnitId, id);
    if (refreshed === null) {
      throw new Error(`dining area ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}

/**
 * Deactivate an area. Refused while an active table stands in it.
 * Idempotent (ADR 0013): a repeat without a reason changes nothing; one
 * with a reason only records it.
 */
export function deactivateDiningArea(
  db: Database,
  deps: FloorDeps,
  businessUnitId: BusinessUnitId,
  id: DiningAreaId,
  reason?: string,
): Promise<Result<DiningArea, DiningAreaLifecycleError>> {
  return changeDiningAreaLifecycle(db, deps, businessUnitId, id, 'deactivate', reason);
}

/** Reactivate an area. Idempotent like `deactivateDiningArea`. */
export function reactivateDiningArea(
  db: Database,
  deps: FloorDeps,
  businessUnitId: BusinessUnitId,
  id: DiningAreaId,
  reason?: string,
): Promise<Result<DiningArea, DiningAreaLifecycleError>> {
  return changeDiningAreaLifecycle(db, deps, businessUnitId, id, 'reactivate', reason);
}
