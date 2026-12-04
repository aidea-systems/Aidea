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
  deactivateBusinessUnitRow,
  findBusinessUnitById,
  replaceBusinessUnitMetadata,
} from '../infrastructure/repositories/business-unit-repository.js';

export type DeactivateBusinessUnitError = { kind: 'BusinessUnitNotFound'; id: BusinessUnitId };

/**
 * Deactivate a business unit per ADR 0013.
 *
 * Idempotent: deactivating an already-inactive unit leaves `is_active`
 * and the original `deactivated_at` untouched. A `reason`, when given, is
 * appended to `metadata.lifecycle_history` either way, so the attempt is
 * on record even when the state did not move. Already inactive and no
 * reason is a true no-op: no UPDATE is issued.
 *
 * Deactivation does not yet affect anything else; see "Deferred" under
 * BusinessUnit in docs/modules/org.md.
 */
export async function deactivateBusinessUnit(
  db: Database,
  id: BusinessUnitId,
  reason?: string,
): Promise<Result<BusinessUnit, DeactivateBusinessUnitError>> {
  type Outcome = Result<BusinessUnit, DeactivateBusinessUnitError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const businessUnit = await findBusinessUnitById(tx, id);
    if (businessUnit === null) {
      return err({ kind: 'BusinessUnitNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = businessUnit.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(businessUnit);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'deactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(businessUnit.metadata, historyEntry);

    if (stateChange) {
      await deactivateBusinessUnitRow(tx, id, newMetadata);
    } else {
      await replaceBusinessUnitMetadata(tx, id, newMetadata);
    }

    const refreshed = await findBusinessUnitById(tx, id);
    if (refreshed === null) {
      throw new Error(`deactivateBusinessUnit: business unit ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
