import type { BasisPoints, LegalEntityId, TaxClassId } from '@bi/core';
import type { TenantTx } from '@bi/db';

/**
 * What another module is allowed to know about a tax class. The two
 * rate fields have the names `splitTaxInclusive` in `@bi/core` expects,
 * so a summary can be handed to it as it is.
 */
export type TaxClassSummary = {
  readonly id: TaxClassId;
  readonly legalEntityId: LegalEntityId;
  readonly name: string;
  readonly vatRateBp: BasisPoints;
  readonly consumptionTaxRateBp: BasisPoints;
  readonly isActive: boolean;
};

/**
 * Read access to tax classes for other modules.
 *
 * A module that sells something refers to a tax class and uses this to
 * check that the class belongs to the right legal entity and is active,
 * and to read its rates, instead of reading the financial module's
 * tables itself (ADR 0018). The caller passes its own open tenant
 * transaction.
 *
 * The implementation lives in `@bi/financial` and is supplied by the
 * composition root.
 */
export type TaxClassLookup = {
  /**
   * The tax class with this id, or `null` when there is none visible to
   * `tx`'s tenant. Inactive classes are returned with `isActive: false`;
   * whether that is acceptable is the caller's rule.
   */
  findTaxClass(tx: TenantTx, id: TaxClassId): Promise<TaxClassSummary | null>;
};
