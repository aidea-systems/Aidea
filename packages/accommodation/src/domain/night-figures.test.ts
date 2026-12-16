import { type BasisPoints, money, parseBasisPoints } from '@bi/core';
import { describe, expect, it } from 'vitest';
import { nightFigures } from './night-figures.js';

const bp = (value: number): BasisPoints => {
  const parsed = parseBasisPoints(value);
  if (parsed.kind !== 'ok') throw new Error('rate');
  return parsed.value;
};
const accommodation = { vatRateBp: bp(1300), consumptionTaxRateBp: bp(0) };
const eur = (cents: bigint) => money(cents, 'EUR');

describe('nightFigures', () => {
  it('adds the night’s prices up and takes the VAT out once, as a bill does', () => {
    const night = nightFigures({
      prices: [eur(11300n), eur(11300n), eur(5650n)],
      available: 24,
      roomRates: accommodation,
    });
    // 282.50 with 13 % VAT in it: 250.00 without.
    expect(night).toEqual({ roomsSold: 3, available: 24, roomRevenue: eur(25000n) });
  });

  it('has the counts and no revenue without the room’s rates, with two currencies, or with no stay', () => {
    expect(nightFigures({ prices: [eur(11300n)], available: 24, roomRates: null })).toEqual({
      roomsSold: 1,
      available: 24,
      roomRevenue: null,
    });
    expect(
      nightFigures({
        prices: [eur(11300n), money(9000n, 'USD')],
        available: 24,
        roomRates: accommodation,
      }).roomRevenue,
    ).toBeNull();
    expect(nightFigures({ prices: [], available: 24, roomRates: accommodation })).toEqual({
      roomsSold: 0,
      available: 24,
      roomRevenue: null,
    });
  });
});
