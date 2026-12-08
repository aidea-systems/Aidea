import type { ArticleLookup } from '@bi/catalog-api';
import type {
  AccountLookup,
  CashRegisterLookup,
  LedgerPosting,
  LegalEntityLookup,
  TaxClassLookup,
} from '@bi/financial-api';
import type { BusinessUnitLookup, StaffSessionLookup } from '@bi/org-api';
import type { FiscalizationPort } from '../domain/fiscalization.js';

/**
 * Everything the till needs from outside itself, supplied by the
 * composition root (ADR 0018): the other modules through the interfaces
 * in their `-api` packages, the fiscalization port, and a clock.
 *
 * Each service names the part it uses (`Pick<TillDeps, ...>`), so a
 * test wires only what the service under test touches.
 */
export type TillDeps = {
  /** The server's time. A receipt's time of issue comes from here, never from a client. */
  clock: () => Date;
  businessUnits: BusinessUnitLookup;
  staffSessions: StaffSessionLookup;
  legalEntities: LegalEntityLookup;
  accounts: AccountLookup;
  cashRegisters: CashRegisterLookup;
  taxClasses: TaxClassLookup;
  articles: ArticleLookup;
  ledger: LedgerPosting;
  fiscalization: FiscalizationPort;
};
