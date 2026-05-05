import { type Currency, isErr, parseCurrency } from '@bi/core';

/**
 * Lift a `text` column carrying a Currency code into the typed `Currency`
 * brand, throwing if the value is outside the closed set. The DB CHECK
 * (`legal_entities_default_currency_check`, `accounts_currency_check`,
 * future bank-accounts and transactions checks) guarantees that all stored
 * values are members of the closed set; a parse failure here is therefore
 * a programmer error (logical replication or hand-written INSERT bypassed
 * the CHECK), not a domain outcome — hence the throw rather than `Result`.
 *
 * Used by row→domain mappers across the financial module. Extracted in
 * Session 1.3a once accounts became the third consumer (after
 * `legal_entities.default_currency` and `parties.bank_accounts[].currency`).
 *
 * `field` and `rowId` are passed through into the error message so the
 * stack trace at the throw site names the offending column and row.
 */
export function parseCurrencyFromDb(raw: string, field: string, rowId: string): Currency {
  const result = parseCurrency(raw);
  if (isErr(result)) {
    throw new Error(
      `${field} (row ${rowId}): parseCurrency failed (kind=${result.error.kind}, input=${JSON.stringify(raw)})`,
    );
  }
  return result.value;
}
