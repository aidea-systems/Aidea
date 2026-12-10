import type { TaxClassLookup } from '@bi/financial-api';
import type { BusinessUnitLookup } from '@bi/org-api';

/**
 * Everything accommodation needs from outside itself, supplied by the
 * composition root (ADR 0018): `org` and `financial` through their
 * `-api` packages, and a clock.
 *
 * Each service names the part it uses (`Pick<AccommodationDeps, ...>`),
 * so a test wires only what the service under test touches.
 */
export type AccommodationDeps = {
  /** The server's time. "Today" at a venue comes from here, never from a client. */
  clock: () => Date;
  businessUnits: BusinessUnitLookup;
  /** The rates of a tax class, for the guest's bill. */
  taxClasses: TaxClassLookup;
};
