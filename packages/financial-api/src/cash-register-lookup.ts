import type {
  AccountId,
  BusinessPremisesCode,
  BusinessPremisesId,
  CashRegisterCode,
  CashRegisterId,
  Currency,
  LegalEntityId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';

/**
 * What another module is allowed to know about a cash register,
 * together with the business premises it is in.
 *
 * `code` and `premisesCode` are the third and second part of a receipt
 * number (`1234/POSL1/2`). `linkedAccountId` is the ledger account the
 * register's cash is posted to, or `null` when none has been set.
 * `premisesIsActive` is reported separately because a register can be
 * active inside premises that have been closed.
 *
 * `premisesName` and `premisesAddress` are what a receipt printed from
 * the register says of the place it was issued at (ADR 0022, "Printing a
 * receipt"). They are the premises' words as they are now, not as they
 * were when some receipt was issued.
 */
export type CashRegisterSummary = {
  readonly id: CashRegisterId;
  readonly legalEntityId: LegalEntityId;
  readonly code: CashRegisterCode;
  readonly name: string;
  readonly currency: Currency;
  readonly linkedAccountId: AccountId | null;
  readonly isActive: boolean;
  readonly businessPremisesId: BusinessPremisesId;
  readonly premisesCode: BusinessPremisesCode;
  readonly premisesName: string;
  readonly premisesAddress: PremisesAddressSummary;
  readonly premisesIsActive: boolean;
};

/** Where business premises are: the four parts the financial core holds. `country` is as it was entered. */
export type PremisesAddressSummary = {
  readonly street: string;
  readonly postalCode: string;
  readonly city: string;
  readonly country: string;
};

/**
 * Read access to cash registers for other modules.
 *
 * A module that sells from a register (the till) uses this to learn the
 * fiscal identity a receipt needs, the currency, and where cash goes in
 * the ledger, instead of reading the financial module's tables itself
 * (ADR 0018). The caller passes its own open tenant transaction.
 *
 * The implementation lives in `@bi/financial` and is supplied by the
 * composition root.
 */
export type CashRegisterLookup = {
  /**
   * The cash register with this id, or `null` when there is none
   * visible to `tx`'s tenant. Inactive registers and registers in
   * inactive premises are returned; whether that is acceptable is the
   * caller's rule.
   */
  findCashRegister(tx: TenantTx, id: CashRegisterId): Promise<CashRegisterSummary | null>;
};
