import {
  type BusinessPremisesCode,
  type LegalEntityId,
  type Result,
  err,
  getCurrentTenantContext,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { BusinessPremises, PremisesAddress } from '../domain/business-premises.js';
import {
  insertBusinessPremises,
  isBusinessPremisesCodeUniqueViolation,
} from '../infrastructure/repositories/business-premises-repository.js';
import { findLegalEntityById } from '../infrastructure/repositories/legal-entity-repository.js';

/**
 * `name` and every part of `address` must already be trimmed and within
 * their length limits; `address.country` is two upper-case letters. The
 * HTTP layer guarantees this; the DB CHECKs fail loudly for a caller
 * that does not. `metadata` defaults to `{}`.
 */
export type CreateBusinessPremisesInput = {
  legalEntityId: LegalEntityId;
  code: BusinessPremisesCode;
  name: string;
  address: PremisesAddress;
  metadata?: Record<string, unknown>;
};

export type CreateBusinessPremisesError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | {
      kind: 'BusinessPremisesCodeAlreadyExists';
      legalEntityId: LegalEntityId;
      code: BusinessPremisesCode;
    };

/**
 * Sole sanctioned entry point for creating business premises. See
 * docs/domain-model.md "BusinessPremises".
 *
 *   1. The legal entity must exist and be active in the caller's
 *      tenant. Missing, inactive and foreign are all reported as
 *      `LegalEntityNotFound`. This lookup under RLS is also what
 *      enforces "same tenant"; the foreign key alone does not.
 *   2. Insert. A code already used in that legal entity (ignoring
 *      letter case, counting deactivated premises) becomes
 *      `BusinessPremisesCodeAlreadyExists`.
 *
 * This records a premises the taxpayer has registered with the tax
 * authority; it does not register one.
 */
export async function createBusinessPremises(
  db: Database,
  input: CreateBusinessPremisesInput,
): Promise<Result<BusinessPremises, CreateBusinessPremisesError>> {
  try {
    type Outcome = Result<BusinessPremises, CreateBusinessPremisesError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const legalEntity = await findLegalEntityById(tx, input.legalEntityId);
      if (legalEntity === null || !legalEntity.isActive) {
        return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
      }

      const premises = await insertBusinessPremises(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: input.legalEntityId,
        code: input.code,
        name: input.name,
        address: input.address,
        metadata: input.metadata ?? {},
      });
      return ok(premises);
    });
  } catch (e: unknown) {
    if (isBusinessPremisesCodeUniqueViolation(e)) {
      return err({
        kind: 'BusinessPremisesCodeAlreadyExists',
        legalEntityId: input.legalEntityId,
        code: input.code,
      });
    }
    throw e;
  }
}
