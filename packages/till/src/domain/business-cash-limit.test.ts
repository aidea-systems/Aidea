import { money } from '@bi/core';
import { describe, expect, it } from 'vitest';
import { BUSINESS_CASH_LIMIT, cashOverBusinessLimit } from './business-cash-limit.js';

/** Zakon o fiskalizaciji, čl. 30 st. 3 t. 1: cash between two businesses, up to 700.00 EUR a receipt. */
describe('cash from a business', () => {
  it('is allowed up to 700.00 EUR for one receipt, and to the cent', () => {
    expect(cashOverBusinessLimit(money(1n, 'EUR'), 'cash')).toBeNull();
    expect(cashOverBusinessLimit(money(69_999n, 'EUR'), 'cash')).toBeNull();
    expect(cashOverBusinessLimit(money(70_000n, 'EUR'), 'cash')).toBeNull();
  });

  it('is over the limit from 700.01 EUR, and the answer is the limit', () => {
    expect(cashOverBusinessLimit(money(70_001n, 'EUR'), 'cash')).toEqual(money(70_000n, 'EUR'));
    expect(cashOverBusinessLimit(money(250_000n, 'EUR'), 'cash')).toBe(BUSINESS_CASH_LIMIT);
  });

  it('never limits a card, and does not judge a currency the limit is not in', () => {
    expect(cashOverBusinessLimit(money(250_000n, 'EUR'), 'card')).toBeNull();
    expect(cashOverBusinessLimit(money(250_000n, 'USD'), 'cash')).toBeNull();
  });
});
