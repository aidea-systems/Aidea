import type { Currency, LegalEntityId, Oib, PartyId } from '@bi/core';
import type {
  LegalEntityFiscalYearStart,
  LegalEntityVatId,
} from '../infrastructure/db/tables/legal-entities.js';

/**
 * Domain shape of a LegalEntity. Carries branded IDs and parsed value
 * objects (Oib, Currency); the row→domain mapper in
 * `legal-entity-repository.ts` calls the parsers and treats parse failure
 * as an infrastructure invariant violation (throw, not Result) — the DB
 * CHECK constraints make those failures "shouldn't happen" cases.
 *
 * `tenantId` is a plain string; the TenantId brand is deferred to a
 * future session (see docs/backlog.md).
 */
export type LegalEntity = {
  readonly id: LegalEntityId;
  readonly tenantId: string;
  readonly name: string;
  readonly oib: Oib;
  readonly vatId: LegalEntityVatId | null;
  readonly fiscalYearStart: LegalEntityFiscalYearStart;
  readonly defaultCurrency: Currency;
  readonly basePartyId: PartyId;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};
