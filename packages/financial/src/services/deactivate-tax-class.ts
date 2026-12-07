import {
  type LifecycleHistoryEntry,
  type Result,
  type TaxClassId,
  buildMetadataWithLifecycleEntry,
  err,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { TaxClass } from '../domain/tax-class.js';
import {
  deactivateTaxClassRow,
  findTaxClassById,
  replaceTaxClassMetadata,
} from '../infrastructure/repositories/tax-class-repository.js';

export type DeactivateTaxClassError = { kind: 'TaxClassNotFound'; id: TaxClassId };

/**
 * Deactivate a tax class per ADR 0013.
 *
 * Idempotent: deactivating an already-inactive class leaves `is_active`
 * and the original `deactivated_at` untouched. A `reason`, when given,
 * is appended to `metadata.lifecycle_history` either way, so the
 * attempt is on record even when the state did not move. Already
 * inactive and no reason is a true no-op: no UPDATE is issued.
 *
 * Deactivation does not yet affect anything else: nothing refers to a
 * tax class. The module that first does defines what it means there
 * (see "Deferred" under TaxClass in docs/domain-model.md).
 */
export async function deactivateTaxClass(
  db: Database,
  id: TaxClassId,
  reason?: string,
): Promise<Result<TaxClass, DeactivateTaxClassError>> {
  type Outcome = Result<TaxClass, DeactivateTaxClassError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const taxClass = await findTaxClassById(tx, id);
    if (taxClass === null) {
      return err({ kind: 'TaxClassNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = taxClass.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(taxClass);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'deactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(taxClass.metadata, historyEntry);

    if (stateChange) {
      await deactivateTaxClassRow(tx, id, newMetadata);
    } else {
      await replaceTaxClassMetadata(tx, id, newMetadata);
    }

    const refreshed = await findTaxClassById(tx, id);
    if (refreshed === null) {
      throw new Error(`deactivateTaxClass: tax class ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
