import { type Currency, isOk, parseCurrency } from '@bi/core';

/**
 * Lift a currency column into `Currency`. The DB CHECKs allow only the
 * supported codes, so a miss is an invariant violation and throws.
 */
export function parseCurrencyFromDb(raw: string, column: string): Currency {
  const parsed = parseCurrency(raw);
  if (!isOk(parsed)) {
    throw new Error(`accommodation: ${column} holds an unsupported currency "${raw}"`);
  }
  return parsed.value;
}
