import type { BusinessUnitId, LegalEntityId, TimeZone } from '@bi/core';
import type { TenantTx } from '@bi/db';

/**
 * What another module is allowed to know about a business unit.
 *
 * `businessDayStartHour` (0 to 23) and `timeZone` are what a module
 * needs to turn a moment into the unit's business day, with
 * `businessDateOf` from `@bi/core`.
 */
export type BusinessUnitSummary = {
  readonly id: BusinessUnitId;
  readonly legalEntityId: LegalEntityId;
  readonly name: string;
  readonly isActive: boolean;
  readonly businessDayStartHour: number;
  readonly timeZone: TimeZone;
};

/**
 * Read access to business units for modules that depend on `org`.
 *
 * A module that stores something per business unit uses this to learn
 * the unit's legal entity and whether the unit is active, instead of
 * reading org's tables itself (ADR 0018). The caller passes its own open
 * tenant transaction, so the lookup sees what the caller's write will
 * see and stays inside the caller's tenant under RLS.
 *
 * Whether a module is switched on for the unit is not answered here:
 * the API's module guard has already settled that before a module's
 * code runs.
 *
 * The implementation lives in `@bi/org` and is supplied by the
 * composition root.
 */
export type BusinessUnitLookup = {
  /**
   * The business unit with this id, or `null` when there is none visible
   * to `tx`'s tenant. Inactive units are returned with `isActive: false`;
   * whether that is acceptable is the caller's rule.
   */
  findBusinessUnit(tx: TenantTx, id: BusinessUnitId): Promise<BusinessUnitSummary | null>;
};
