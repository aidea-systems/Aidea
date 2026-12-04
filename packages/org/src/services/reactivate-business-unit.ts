import {
  type BusinessUnitId,
  type LifecycleHistoryEntry,
  type Result,
  buildMetadataWithLifecycleEntry,
  err,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { BusinessUnit } from '../domain/business-unit.js';
import {
  findBusinessUnitById,
  reactivateBusinessUnitRow,
  replaceBusinessUnitMetadata,
} from '../infrastructure/repositories/business-unit-repository.js';

export type ReactivateBusinessUnitError = { kind: 'BusinessUnitNotFound'; id: BusinessUnitId };

/**
 * Reactivate a business unit per ADR 0013. Mirrors
 * `deactivateBusinessUnit`: idempotent, a `reason` is always recorded,
 * and already active with no reason is a true no-op.
 */
export async function reactivateBusinessUnit(
  db: Database,
  id: BusinessUnitId,
  reason?: string,
): Promise<Result<BusinessUnit, ReactivateBusinessUnitError>> {
  type Outcome = Result<BusinessUnit, ReactivateBusinessUnitError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const businessUnit = await findBusinessUnitById(tx, id);
    if (businessUnit === null) {
      return err({ kind: 'BusinessUnitNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = !businessUnit.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(businessUnit);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'reactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(businessUnit.metadata, historyEntry);

    if (stateChange) {
      await reactivateBusinessUnitRow(tx, id, newMetadata);
    } else {
      await replaceBusinessUnitMetadata(tx, id, newMetadata);
    }

    const refreshed = await findBusinessUnitById(tx, id);
    if (refreshed === null) {
      throw new Error(`reactivateBusinessUnit: business unit ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
