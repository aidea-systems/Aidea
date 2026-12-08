import type { BusinessUnitLookup } from '@bi/org-api';
import { findBusinessUnitById } from '../infrastructure/repositories/business-unit-repository.js';

/**
 * The org module's implementation of `BusinessUnitLookup` from
 * `@bi/org-api`. The composition root hands this to modules that work
 * inside a business unit; they never import it themselves.
 *
 * Runs on the caller's transaction, so RLS scopes it to the caller's
 * tenant: a business unit in another tenant is simply not found.
 */
export const businessUnitLookup: BusinessUnitLookup = {
  async findBusinessUnit(tx, id) {
    const unit = await findBusinessUnitById(tx, id);
    if (unit === null) return null;
    return {
      id: unit.id,
      legalEntityId: unit.legalEntityId,
      name: unit.name,
      isActive: unit.isActive,
      businessDayStartHour: unit.businessDayStartHour,
      timeZone: unit.timeZone,
    };
  },
};
