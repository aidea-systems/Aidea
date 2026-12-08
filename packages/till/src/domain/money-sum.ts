import { type Currency, type Money, add, isOk, money } from '@bi/core';

/**
 * Sum amounts of one currency. An amount in another currency here is a
 * bug in the caller, not something a user can cause: throw.
 */
export function sumOf(currency: Currency, amounts: readonly Money[]): Money {
  let total = money(0n, currency);
  for (const amount of amounts) {
    const next = add(total, amount);
    if (!isOk(next)) {
      throw new Error(`sumOf: expected ${currency}, got an amount in ${amount.currency}`);
    }
    total = next.value;
  }
  return total;
}
