import type { Currency } from '@bi/core';

/**
 * Counterparty bank account info on a Party. Stored inside the
 * `parties.bank_accounts` jsonb array. Used to send outgoing payments
 * to and to match incoming-payment references against.
 *
 * Distinct from the (forthcoming) `BankAccount` entity: `BankAccount`
 * represents *our own* bank accounts where money sits; `BankAccountInfo`
 * represents the counterparty's account details we need for transacting
 * with them. For self-Parties the `parties.bank_accounts` array mirrors
 * our `BankAccount` rows; the canonical representation of our accounts
 * is `BankAccount`.
 *
 * `iban` is currently a raw string. An `Iban` brand lands in Session 1.4
 * alongside the `BankAccount` entity; existing callers that have an IBAN
 * as `string` continue to work, and the brand is applied at boundaries
 * (HTTP request validation, adapter ingestion).
 *
 * `isPrimary` because most parties have one main account but may keep
 * fallbacks; the primary flag drives default-selection in payment UIs.
 */
export type BankAccountInfo = {
  readonly iban: string;
  readonly swift: string | null;
  readonly bankName: string;
  readonly currency: Currency;
  readonly isPrimary: boolean;
};
