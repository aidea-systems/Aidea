import type { CashRegisterLookup } from '@bi/financial-api';
import { findBusinessPremisesById } from '../infrastructure/repositories/business-premises-repository.js';
import { findCashRegisterById } from '../infrastructure/repositories/cash-register-repository.js';

/**
 * The financial module's implementation of `CashRegisterLookup` from
 * `@bi/financial-api`. The composition root hands this to modules that
 * sell from a register; they never import it themselves.
 *
 * Runs on the caller's transaction, so RLS scopes it to the caller's
 * tenant: a register in another tenant is simply not found.
 */
export const cashRegisterLookup: CashRegisterLookup = {
  async findCashRegister(tx, id) {
    const register = await findCashRegisterById(tx, id);
    if (register === null) return null;
    const premises = await findBusinessPremisesById(tx, register.businessPremisesId);
    if (premises === null) {
      // A register cannot exist without its premises (a foreign key), and
      // both are in one tenant. Not finding it is a broken invariant.
      throw new Error(
        `cashRegisterLookup: premises ${register.businessPremisesId} of cash register ${register.id} not found`,
      );
    }
    return {
      id: register.id,
      legalEntityId: register.legalEntityId,
      code: register.code,
      name: register.name,
      currency: register.currency,
      linkedAccountId: register.linkedAccountId,
      isActive: register.isActive,
      businessPremisesId: premises.id,
      premisesCode: premises.code,
      premisesName: premises.name,
      premisesAddress: {
        street: premises.address.street,
        postalCode: premises.address.postalCode,
        city: premises.address.city,
        country: premises.address.country,
      },
      premisesIsActive: premises.isActive,
    };
  },
};
