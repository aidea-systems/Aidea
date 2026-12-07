import {
  type BasisPoints,
  type LegalEntityId,
  type Result,
  err,
  getCurrentTenantContext,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { TaxClass } from '../domain/tax-class.js';
import { findLegalEntityById } from '../infrastructure/repositories/legal-entity-repository.js';
import {
  insertTaxClass,
  isTaxClassNameUniqueViolation,
} from '../infrastructure/repositories/tax-class-repository.js';

/**
 * `name` must already be trimmed. Both rates are required: what a class
 * charges is always stated, never assumed. Pass a rate of 0 for a tax
 * that does not apply. `metadata` defaults to `{}`.
 */
export type CreateTaxClassInput = {
  legalEntityId: LegalEntityId;
  name: string;
  vatRateBp: BasisPoints;
  consumptionTaxRateBp: BasisPoints;
  metadata?: Record<string, unknown>;
};

export type CreateTaxClassError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | { kind: 'TaxClassNameAlreadyExists'; legalEntityId: LegalEntityId; name: string };

/**
 * Sole sanctioned entry point for creating tax classes. See
 * docs/domain-model.md "TaxClass".
 *
 *   1. The legal entity must exist and be active in the caller's
 *      tenant. Missing, inactive and foreign are all reported as
 *      `LegalEntityNotFound`, so the answer does not reveal that it
 *      exists. This lookup under RLS is also what enforces "same
 *      tenant"; the foreign key alone does not.
 *   2. Insert. A name already used in that legal entity (ignoring
 *      letter case, counting deactivated classes) becomes
 *      `TaxClassNameAlreadyExists`.
 *
 * Tenant context required.
 */
export async function createTaxClass(
  db: Database,
  input: CreateTaxClassInput,
): Promise<Result<TaxClass, CreateTaxClassError>> {
  try {
    type Outcome = Result<TaxClass, CreateTaxClassError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const legalEntity = await findLegalEntityById(tx, input.legalEntityId);
      if (legalEntity === null || !legalEntity.isActive) {
        return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
      }

      const taxClass = await insertTaxClass(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: input.legalEntityId,
        name: input.name,
        vatRateBp: input.vatRateBp,
        consumptionTaxRateBp: input.consumptionTaxRateBp,
        metadata: input.metadata ?? {},
      });
      return ok(taxClass);
    });
  } catch (e: unknown) {
    if (isTaxClassNameUniqueViolation(e)) {
      return err({
        kind: 'TaxClassNameAlreadyExists',
        legalEntityId: input.legalEntityId,
        name: input.name,
      });
    }
    throw e;
  }
}
