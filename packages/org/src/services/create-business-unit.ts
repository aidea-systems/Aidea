import { type LegalEntityId, type Result, err, getCurrentTenantContext, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { LegalEntityLookup } from '@bi/financial-api';
import type { BusinessUnit } from '../domain/business-unit.js';
import {
  insertBusinessUnit,
  isBusinessUnitLegalEntityFkViolation,
  isBusinessUnitNameUniqueViolation,
} from '../infrastructure/repositories/business-unit-repository.js';

/**
 * What `createBusinessUnit` needs from other modules. The composition
 * root supplies the financial module's implementation; this module only
 * knows the interface from `@bi/financial-api` (ADR 0018).
 */
export type CreateBusinessUnitDeps = {
  legalEntities: LegalEntityLookup;
};

/** `name` must already be trimmed; `metadata` defaults to `{}`. */
export type CreateBusinessUnitInput = {
  legalEntityId: LegalEntityId;
  name: string;
  metadata?: Record<string, unknown>;
};

export type CreateBusinessUnitError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | { kind: 'BusinessUnitNameAlreadyExists'; name: string };

/**
 * Sole sanctioned entry point for creating business units. The flow:
 *
 *   1. Look the legal entity up through `deps.legalEntities`, on this
 *      transaction, so RLS limits it to the caller's tenant. A legal
 *      entity that is missing, inactive or in another tenant is reported
 *      as `LegalEntityNotFound` alike, so the response does not reveal
 *      that it exists. This lookup is also what enforces "same tenant":
 *      the foreign key alone does not, because FK checks bypass RLS.
 *   2. Insert the row. A name already used in this tenant (ignoring
 *      letter case, counting deactivated units) surfaces as
 *      `BusinessUnitNameAlreadyExists`.
 *
 * Tenant context required.
 */
export async function createBusinessUnit(
  db: Database,
  deps: CreateBusinessUnitDeps,
  input: CreateBusinessUnitInput,
): Promise<Result<BusinessUnit, CreateBusinessUnitError>> {
  try {
    type Outcome = Result<BusinessUnit, CreateBusinessUnitError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const legalEntity = await deps.legalEntities.findLegalEntity(tx, input.legalEntityId);
      if (legalEntity === null || !legalEntity.isActive) {
        return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
      }

      const businessUnit = await insertBusinessUnit(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: input.legalEntityId,
        name: input.name,
        metadata: input.metadata ?? {},
      });
      return ok(businessUnit);
    });
  } catch (e: unknown) {
    if (isBusinessUnitNameUniqueViolation(e)) {
      return err({ kind: 'BusinessUnitNameAlreadyExists', name: input.name });
    }
    if (isBusinessUnitLegalEntityFkViolation(e)) {
      // The lookup above covers the normal case. Legal entities are never
      // deleted, so this is not expected to fire; it is here so that a
      // foreign-key failure still reads as a typed error.
      return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
    }
    throw e;
  }
}
