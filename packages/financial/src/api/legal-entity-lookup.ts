import type { LegalEntityLookup } from '@bi/financial-api';
import { findLegalEntityById } from '../infrastructure/repositories/legal-entity-repository.js';

/**
 * The financial module's implementation of `LegalEntityLookup` from
 * `@bi/financial-api`. The composition root hands this to modules that
 * reference legal entities; they never import it themselves.
 *
 * Runs on the caller's transaction, so RLS scopes it to the caller's
 * tenant: a legal entity in another tenant is simply not found.
 */
export const legalEntityLookup: LegalEntityLookup = {
  async findLegalEntity(tx, id) {
    const legalEntity = await findLegalEntityById(tx, id);
    if (legalEntity === null) return null;
    return {
      id: legalEntity.id,
      name: legalEntity.name,
      oib: legalEntity.oib,
      isActive: legalEntity.isActive,
    };
  },
};
