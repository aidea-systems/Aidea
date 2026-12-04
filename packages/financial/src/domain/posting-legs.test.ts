import { type AccountId, isErr, isOk, money, unsafeAccountId } from '@bi/core';
import type { PostTransactionLegInput } from '@bi/financial-api';
import { describe, expect, it } from 'vitest';
import { checkPostingLegs } from './posting-legs.js';

const ACCOUNT: AccountId = unsafeAccountId('00000000-0000-0000-0000-00000000a001');

function leg(
  direction: 'debit' | 'credit',
  amount: bigint,
  currency: 'EUR' | 'USD' = 'EUR',
): PostTransactionLegInput {
  return { accountId: ACCOUNT, direction, amount: money(amount, currency) };
}

describe('checkPostingLegs', () => {
  it('accepts a balanced posting and returns its currency', () => {
    const r = checkPostingLegs([leg('debit', 1250n), leg('credit', 1000n), leg('credit', 250n)]);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.value).toBe('EUR');
  });

  it('refuses fewer than two legs', () => {
    for (const legs of [[], [leg('debit', 100n)]]) {
      const r = checkPostingLegs(legs);
      expect(isErr(r)).toBe(true);
      if (isErr(r)) expect(r.error).toEqual({ kind: 'TooFewLegs', legCount: legs.length });
    }
  });

  it('refuses a zero or negative amount and names the leg', () => {
    for (const bad of [0n, -100n]) {
      const r = checkPostingLegs([leg('debit', 100n), leg('credit', bad)]);
      expect(isErr(r)).toBe(true);
      if (isErr(r)) expect(r.error).toEqual({ kind: 'NonPositiveLegAmount', lineNumber: 2 });
    }
  });

  it('refuses legs in more than one currency', () => {
    const r = checkPostingLegs([leg('debit', 100n, 'EUR'), leg('credit', 100n, 'USD')]);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error).toEqual({ kind: 'MixedCurrencies', currencies: ['EUR', 'USD'] });
  });

  it('refuses debits that do not equal credits', () => {
    const r = checkPostingLegs([leg('debit', 100n), leg('credit', 99n)]);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({
        kind: 'UnbalancedTransaction',
        totalDebit: money(100n, 'EUR'),
        totalCredit: money(99n, 'EUR'),
      });
    }
  });

  it('refuses two legs on the same side even when the amounts match', () => {
    const r = checkPostingLegs([leg('debit', 100n), leg('debit', 100n)]);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('UnbalancedTransaction');
  });
});
