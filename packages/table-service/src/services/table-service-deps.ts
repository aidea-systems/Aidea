import type { ArticleLookup } from '@bi/catalog-api';
import type { BusinessUnitLookup, StaffSessionLookup } from '@bi/org-api';
import type { ReceiptIssuing } from '@bi/till-api';

/**
 * Everything table service needs from outside itself, supplied by the
 * composition root (ADR 0018): the other modules through the interfaces
 * in their `-api` packages, and a clock.
 *
 * Each service names the part it uses (`Pick<TableServiceDeps, ...>`),
 * so a test wires only what the service under test touches.
 */
export type TableServiceDeps = {
  /** The server's time. When something was put on a tab comes from here, never from a client. */
  clock: () => Date;
  businessUnits: BusinessUnitLookup;
  staffSessions: StaffSessionLookup;
  articles: ArticleLookup;
  /** The till, for the receipt of a table that pays. */
  receipts: ReceiptIssuing;
};
