import { type Currency, type Result, err, money, ok } from '@bi/core';
import type { PostTransactionError, PostTransactionLegInput } from '@bi/financial-api';

/** The posting errors that can be decided from the legs alone. */
export type PostingLegsError = Extract<
  PostTransactionError,
  { kind: 'TooFewLegs' | 'NonPositiveLegAmount' | 'MixedCurrencies' | 'UnbalancedTransaction' }
>;

/**
 * The posting rules that need no database: at least two legs, every
 * amount positive, one currency, debits equal credits. Returns the
 * currency the legs share, which becomes the Transaction's.
 *
 * Checked in that order, so the first error reported is the most basic
 * one. `lineNumber` counts from 1.
 *
 * The balance rule is also enforced by the database trigger
 * `transaction_legs_balance_check` at COMMIT. This check exists so that
 * a caller gets a typed error before anything is written, instead of a
 * failed commit of its whole transaction.
 */
export function checkPostingLegs(
  legs: readonly PostTransactionLegInput[],
): Result<Currency, PostingLegsError> {
  const first = legs[0];
  if (first === undefined || legs.length < 2) {
    return err({ kind: 'TooFewLegs', legCount: legs.length });
  }

  for (const [index, leg] of legs.entries()) {
    if (leg.amount.amount <= 0n) {
      return err({ kind: 'NonPositiveLegAmount', lineNumber: index + 1 });
    }
  }

  const currencies = [...new Set(legs.map((leg) => leg.amount.currency))];
  if (currencies.length > 1) {
    return err({ kind: 'MixedCurrencies', currencies });
  }
  const currency = first.amount.currency;

  let totalDebit = 0n;
  let totalCredit = 0n;
  for (const leg of legs) {
    if (leg.direction === 'debit') {
      totalDebit += leg.amount.amount;
    } else {
      totalCredit += leg.amount.amount;
    }
  }
  if (totalDebit !== totalCredit) {
    return err({
      kind: 'UnbalancedTransaction',
      totalDebit: money(totalDebit, currency),
      totalCredit: money(totalCredit, currency),
    });
  }

  return ok(currency);
}
