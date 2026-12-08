// Money equality in tests uses the `equals` function, not `expect().toEqual()`.
// `equals` is the contract under test, and structural matchers on objects
// containing bigint have been historically flaky across Vitest versions.

import { describe, expect, it } from 'vitest';
import {
  add,
  equals,
  isNegative,
  isPositive,
  isZero,
  money,
  multiply,
  negate,
  sub,
  toDebugString,
} from './money.js';
import { isErr, isOk } from './result.js';

describe('money constructor', () => {
  it('builds a Money with the given amount and currency', () => {
    const m = money(100n, 'EUR');
    expect(m.amount).toBe(100n);
    expect(m.currency).toBe('EUR');
  });
});

describe('add', () => {
  it('sums same-currency amounts', () => {
    const r = add(money(100n, 'EUR'), money(50n, 'EUR'));
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(equals(r.value, money(150n, 'EUR'))).toBe(true);
    }
  });

  it('returns CurrencyMismatch on different currencies', () => {
    const r = add(money(100n, 'EUR'), money(50n, 'USD'));
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({ kind: 'CurrencyMismatch', left: 'EUR', right: 'USD' });
    }
  });
});

describe('sub', () => {
  it('subtracts same-currency amounts', () => {
    const r = sub(money(100n, 'EUR'), money(30n, 'EUR'));
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(equals(r.value, money(70n, 'EUR'))).toBe(true);
    }
  });

  it('produces negative results when right exceeds left', () => {
    const r = sub(money(30n, 'EUR'), money(100n, 'EUR'));
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(equals(r.value, money(-70n, 'EUR'))).toBe(true);
    }
  });

  it('returns CurrencyMismatch on different currencies', () => {
    const r = sub(money(100n, 'EUR'), money(50n, 'USD'));
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({ kind: 'CurrencyMismatch', left: 'EUR', right: 'USD' });
    }
  });
});

describe('multiply', () => {
  it('multiplies the amount by a whole number and keeps the currency', () => {
    // Three coffees at 1,80.
    expect(multiply(money(180n, 'EUR'), 3n)).toEqual(money(540n, 'EUR'));
    expect(multiply(money(180n, 'USD'), 1n)).toEqual(money(180n, 'USD'));
  });

  it('is total: zero and negative factors, and amounts beyond the safe integer range', () => {
    expect(multiply(money(180n, 'EUR'), 0n)).toEqual(money(0n, 'EUR'));
    // A returned item: the same price, taken back.
    expect(multiply(money(180n, 'EUR'), -2n)).toEqual(money(-360n, 'EUR'));
    expect(multiply(money(9_007_199_254_740_993n, 'EUR'), 1000n)).toEqual(
      money(9_007_199_254_740_993_000n, 'EUR'),
    );
  });
});

describe('negate', () => {
  it('flips the sign of a positive amount', () => {
    expect(equals(negate(money(100n, 'EUR')), money(-100n, 'EUR'))).toBe(true);
  });

  it('flips the sign of a negative amount', () => {
    expect(equals(negate(money(-50n, 'USD')), money(50n, 'USD'))).toBe(true);
  });

  it('is total at zero (bigint has no signed zero, so amount stays 0n)', () => {
    const result = negate(money(0n, 'EUR'));
    expect(result.amount).toBe(0n);
    expect(result.currency).toBe('EUR');
  });
});

describe('equals', () => {
  it('is reflexive', () => {
    const m = money(100n, 'EUR');
    expect(equals(m, m)).toBe(true);
  });

  it('is symmetric and structural', () => {
    const a = money(100n, 'EUR');
    const b = money(100n, 'EUR');
    expect(equals(a, b)).toBe(true);
    expect(equals(b, a)).toBe(true);
  });

  it('returns false across currencies (no error, total)', () => {
    expect(equals(money(100n, 'EUR'), money(100n, 'USD'))).toBe(false);
  });

  it('returns false on amount mismatch', () => {
    expect(equals(money(100n, 'EUR'), money(101n, 'EUR'))).toBe(false);
  });
});

describe('sign predicates partition', () => {
  it('positive amount: isPositive true, others false', () => {
    const m = money(100n, 'EUR');
    expect(isPositive(m)).toBe(true);
    expect(isNegative(m)).toBe(false);
    expect(isZero(m)).toBe(false);
  });

  it('negative amount: isNegative true, others false', () => {
    const m = money(-100n, 'EUR');
    expect(isPositive(m)).toBe(false);
    expect(isNegative(m)).toBe(true);
    expect(isZero(m)).toBe(false);
  });

  it('zero amount: isZero true, others false', () => {
    const m = money(0n, 'EUR');
    expect(isPositive(m)).toBe(false);
    expect(isNegative(m)).toBe(false);
    expect(isZero(m)).toBe(true);
  });
});

describe('toDebugString', () => {
  it('formats a positive amount with two decimals', () => {
    expect(toDebugString(money(100n, 'EUR'))).toBe('1.00 EUR');
  });

  it('formats a negative amount with leading minus and absolute decimals', () => {
    expect(toDebugString(money(-50n, 'USD'))).toBe('-0.50 USD');
  });

  it('formats zero', () => {
    expect(toDebugString(money(0n, 'EUR'))).toBe('0.00 EUR');
  });

  it('formats sub-unit amounts with leading zero', () => {
    expect(toDebugString(money(1n, 'EUR'))).toBe('0.01 EUR');
  });

  it('formats large major values', () => {
    expect(toDebugString(money(123456789n, 'EUR'))).toBe('1234567.89 EUR');
  });
});

describe('very large bigint values (no precision loss)', () => {
  it('add carries 10^30 minor units plus one through without loss', () => {
    const huge = money(10n ** 30n, 'EUR');
    const r = add(huge, money(1n, 'EUR'));
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(equals(r.value, money(10n ** 30n + 1n, 'EUR'))).toBe(true);
    }
  });
});
