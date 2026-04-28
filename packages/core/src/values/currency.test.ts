import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  CURRENCY_EXPONENTS,
  type Currency,
  getMinorUnitExponent,
  parseCurrency,
} from './currency.js';
import { isErr, isOk } from './result.js';

const ALL_CODES = ['EUR', 'USD', 'GBP', 'CHF', 'HRK'] as const;

describe('parseCurrency', () => {
  it.each(ALL_CODES)('parses %s', (code) => {
    const r = parseCurrency(code);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toBe(code);
    }
  });

  it.each([
    ['eur'], // case folding rejected
    ['EUR '], // trailing whitespace rejected
    [' EUR'], // leading whitespace rejected
    [''], // empty string rejected
    ['XXX'], // unknown ISO 4217 code rejected
    ['ЕUR'], // Cyrillic Е (U+0415) + Latin UR — visual lookalike for EUR
  ])('rejects %j', (input) => {
    const r = parseCurrency(input);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({ kind: 'InvalidCurrency', input });
    }
  });

  it('preserves the raw input on error (no normalization)', () => {
    const raw = '  eur  ';
    const r = parseCurrency(raw);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error.input).toBe(raw);
    }
  });
});

describe('getMinorUnitExponent', () => {
  it.each(ALL_CODES)('returns 2 for %s', (code) => {
    expect(getMinorUnitExponent(code)).toBe(2);
  });
});

describe('Currency type', () => {
  it('is the closed enumeration of supported codes', () => {
    expectTypeOf<Currency>().toEqualTypeOf<'EUR' | 'USD' | 'GBP' | 'CHF' | 'HRK'>();
  });
});

describe('CURRENCY_EXPONENTS table', () => {
  it('exposes the exponents for every supported currency', () => {
    expect(CURRENCY_EXPONENTS).toEqual({ EUR: 2, USD: 2, GBP: 2, CHF: 2, HRK: 2 });
  });
});
