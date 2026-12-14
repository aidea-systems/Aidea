import type { AccountLookup, TaxClassLookup } from '@bi/financial-api';
import type { BusinessUnitLookup, StaffDirectory } from '@bi/org-api';
import type { ReceiptIssuing } from '@bi/till-api';
import type { GuestRegistrationPort } from '../domain/guest-registration.js';

/**
 * Everything accommodation needs from outside itself, supplied by the
 * composition root (ADR 0018): `org`, `financial` and `till` through
 * their `-api` packages, and a clock.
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
  /** For checking the account the tourist tax is owed to, when the settings name it. */
  accounts: AccountLookup;
  /** The till, which issues the invoice when a bill is paid (ADR 0025, decision 1). */
  receipts: ReceiptIssuing;
  /** Who works at a venue, for giving a room to clean to someone. */
  staff: StaffDirectory;
  /**
   * Where a stay's guests are reported (ADR 0027, decision 6). Only a
   * simulator exists: a guest it reports was reported to nobody.
   */
  guestRegistration: GuestRegistrationPort;
};
