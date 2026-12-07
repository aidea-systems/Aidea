import type { TaxClassLookup } from '@bi/financial-api';
import { findTaxClassById } from '../infrastructure/repositories/tax-class-repository.js';

/**
 * The financial module's implementation of `TaxClassLookup` from
 * `@bi/financial-api`. The composition root hands this to modules that
 * refer to tax classes; they never import it themselves.
 *
 * Runs on the caller's transaction, so RLS scopes it to the caller's
 * tenant: a tax class in another tenant is simply not found.
 */
export const taxClassLookup: TaxClassLookup = {
  async findTaxClass(tx, id) {
    const taxClass = await findTaxClassById(tx, id);
    if (taxClass === null) return null;
    return {
      id: taxClass.id,
      legalEntityId: taxClass.legalEntityId,
      name: taxClass.name,
      vatRateBp: taxClass.vatRateBp,
      consumptionTaxRateBp: taxClass.consumptionTaxRateBp,
      isActive: taxClass.isActive,
    };
  },
};
