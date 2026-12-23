import {
  type BusinessUnitId,
  type MinibarItemId,
  type Money,
  type Result,
  type TaxClassId,
  err,
  getCurrentTenantContext,
  isOk,
  isPositive,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { BusinessUnitSummary } from '@bi/org-api';
import type { MinibarItem, UpdatableMinibarItemFields } from '../domain/minibar.js';
import {
  insertMinibarItem,
  isMinibarItemNameUniqueViolation,
  listMinibarItemRows,
  lockMinibarItemById,
  writeMinibarItem,
} from '../infrastructure/repositories/minibar-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import { planLifecycleChange } from './lifecycle.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * What a venue's minibar offers (docs/modules/accommodation.md, "The
 * minibar"). Names must arrive trimmed and within their limit. A change
 * moves no charge already on a bill: a charge copies the name and the
 * price.
 */

export type MinibarItemNotFoundError = { kind: 'MinibarItemNotFound'; id: MinibarItemId };
type NameTaken = { kind: 'MinibarItemNameAlreadyExists'; name: string };

export type CreateMinibarItemError = BusinessUnitGateError | NameTaken | { kind: 'InvalidAmount' };

/** Add an item. Without a `sortOrder` it goes after the last. */
export async function createMinibarItem(
  db: Database,
  deps: Pick<AccommodationDeps, 'businessUnits'>,
  input: { businessUnitId: BusinessUnitId; name: string; price: Money; sortOrder?: number },
): Promise<Result<MinibarItem, CreateMinibarItemError>> {
  if (!isPositive(input.price)) return err({ kind: 'InvalidAmount' });
  type Outcome = Result<MinibarItem, CreateMinibarItemError>;
  try {
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
      if (!isOk(unit)) return err(unit.error);
      return ok(
        await insertMinibarItem(tx, {
          ...input,
          tenantId: getCurrentTenantContext().tenantId,
          legalEntityId: unit.value.legalEntityId,
        }),
      );
    });
  } catch (e: unknown) {
    if (!isMinibarItemNameUniqueViolation(e)) throw e;
    return err({ kind: 'MinibarItemNameAlreadyExists', name: input.name });
  }
}

/** An active venue and one of its items, locked. */
async function openItem(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'businessUnits'>,
  businessUnitId: BusinessUnitId,
  id: MinibarItemId,
): Promise<
  Result<
    { unit: BusinessUnitSummary; item: MinibarItem },
    BusinessUnitGateError | MinibarItemNotFoundError
  >
> {
  const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
  if (!isOk(unit)) return err(unit.error);
  const item = await lockMinibarItemById(tx, businessUnitId, id);
  return item === null ? err({ kind: 'MinibarItemNotFound', id }) : ok({ unit: unit.value, item });
}

export type UpdateMinibarItemError =
  | CreateMinibarItemError
  | MinibarItemNotFoundError
  | { kind: 'CannotUpdateInactiveMinibarItem'; id: MinibarItemId };

/** Change an item's name, price or place (ADR 0013). */
export async function updateMinibarItem(
  db: Database,
  deps: Pick<AccommodationDeps, 'businessUnits'>,
  input: {
    businessUnitId: BusinessUnitId;
    id: MinibarItemId;
    fields: Partial<UpdatableMinibarItemFields>;
  },
): Promise<Result<MinibarItem, UpdateMinibarItemError>> {
  const { businessUnitId, id, fields } = input;
  if (fields.price !== undefined && !isPositive(fields.price)) {
    return err({ kind: 'InvalidAmount' });
  }
  type Outcome = Result<MinibarItem, UpdateMinibarItemError>;
  try {
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const opened = await openItem(tx, deps, businessUnitId, id);
      if (!isOk(opened)) return err(opened.error);
      const { item } = opened.value;
      if (!item.isActive) return err({ kind: 'CannotUpdateInactiveMinibarItem', id });
      return ok(Object.keys(fields).length === 0 ? item : await writeMinibarItem(tx, id, fields));
    });
  } catch (e: unknown) {
    if (!isMinibarItemNameUniqueViolation(e)) throw e;
    return err({ kind: 'MinibarItemNameAlreadyExists', name: fields.name ?? '' });
  }
}

export type SetMinibarItemTaxClassError =
  | BusinessUnitGateError
  | MinibarItemNotFoundError
  | { kind: 'TaxClassNotFound'; id: TaxClassId }
  | { kind: 'TaxClassInactive'; id: TaxClassId };

/** Give an item a tax class of its own, or with `null` the minibar's of the bill settings. */
export async function setMinibarItemTaxClass(
  db: Database,
  deps: Pick<AccommodationDeps, 'businessUnits' | 'taxClasses'>,
  input: { businessUnitId: BusinessUnitId; id: MinibarItemId; taxClassId: TaxClassId | null },
): Promise<Result<MinibarItem, SetMinibarItemTaxClassError>> {
  const { businessUnitId, id, taxClassId } = input;
  type Outcome = Result<MinibarItem, SetMinibarItemTaxClassError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const opened = await openItem(tx, deps, businessUnitId, id);
    if (!isOk(opened)) return err(opened.error);
    if (taxClassId !== null) {
      const taxClass = await deps.taxClasses.findTaxClass(tx, taxClassId);
      if (taxClass === null || taxClass.legalEntityId !== opened.value.unit.legalEntityId) {
        return err({ kind: 'TaxClassNotFound', id: taxClassId });
      }
      if (!taxClass.isActive) return err({ kind: 'TaxClassInactive', id: taxClassId });
    }
    return ok(await writeMinibarItem(tx, id, { taxClassId }));
  });
}

export type MinibarItemLifecycleError = BusinessUnitGateError | MinibarItemNotFoundError;

function changeLifecycle(event: 'deactivate' | 'reactivate') {
  return (
    db: Database,
    deps: Pick<AccommodationDeps, 'businessUnits' | 'clock'>,
    input: { businessUnitId: BusinessUnitId; id: MinibarItemId; reason?: string },
  ): Promise<Result<MinibarItem, MinibarItemLifecycleError>> =>
    withTenantTx(db, async (tx): Promise<Result<MinibarItem, MinibarItemLifecycleError>> => {
      const opened = await openItem(tx, deps, input.businessUnitId, input.id);
      if (!isOk(opened)) return err(opened.error);
      const { item } = opened.value;
      const plan = planLifecycleChange(item, event, input.reason, deps.clock());
      if (plan === null) return ok(item);
      return ok(
        await writeMinibarItem(tx, item.id, {
          metadata: plan.metadata,
          ...(plan.isActive === null ? {} : { isActive: plan.isActive }),
        }),
      );
    });
}

/** Switch an item off: it is no longer offered. Idempotent (ADR 0013). */
export const deactivateMinibarItem = changeLifecycle('deactivate');
/** Offer an item again. Idempotent (ADR 0013). */
export const reactivateMinibarItem = changeLifecycle('reactivate');

/** A venue's items in their order; with `includeInactive`, those switched off too. */
export const listMinibarItems = (
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  options: { includeInactive?: boolean } = {},
): Promise<MinibarItem[]> => listMinibarItemRows(tx, businessUnitId, options);
