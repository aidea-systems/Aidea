import { money } from '@bi/core';
import { describe, expect, it } from 'vitest';
import { isValidAdjustmentBp, nightlyRate } from './rate-plan.js';

describe('the price of a night under a rate plan', () => {
  it('is the room type’s price when the plan adjusts nothing', () => {
    expect(nightlyRate(money(11800n, 'EUR'), 0)).toEqual(money(11800n, 'EUR'));
    expect(nightlyRate(money(0n, 'EUR'), 2200)).toEqual(money(0n, 'EUR'));
  });

  it('moves the price up and down by whole percentages', () => {
    // 118.00 with half board, +22 %.
    expect(nightlyRate(money(11800n, 'EUR'), 2200)).toEqual(money(14396n, 'EUR'));
    // 164.00 non-refundable, -12 %.
    expect(nightlyRate(money(16400n, 'EUR'), -1200)).toEqual(money(14432n, 'EUR'));
    expect(nightlyRate(money(10000n, 'USD'), 30000)).toEqual(money(40000n, 'USD'));
    expect(nightlyRate(money(10000n, 'EUR'), -9000)).toEqual(money(1000n, 'EUR'));
  });

  it('rounds to the cent, half away from zero', () => {
    // 99.99 × 1.15 = 114.9885 -> 114.99
    expect(nightlyRate(money(9999n, 'EUR'), 1500)).toEqual(money(11499n, 'EUR'));
    // 0.05 × 0.9 = 0.045 -> 0.05 (the half goes up)
    expect(nightlyRate(money(5n, 'EUR'), -1000)).toEqual(money(5n, 'EUR'));
    // 0.04 × 1.1 = 0.044 -> 0.04
    expect(nightlyRate(money(4n, 'EUR'), 1000)).toEqual(money(4n, 'EUR'));
    // 1.25 × 1.0002 = 1.25025 -> 1.25
    expect(nightlyRate(money(125n, 'EUR'), 2)).toEqual(money(125n, 'EUR'));
  });

  it('does not lose precision on a large price', () => {
    const large = money(9_007_199_254_740_993n, 'EUR');
    expect(nightlyRate(large, 1).amount).toBe(9_008_099_974_666_467n);
  });

  it('refuses a negative price and an adjustment out of range', () => {
    expect(() => nightlyRate(money(-1n, 'EUR'), 0)).toThrow(/never negative/);
    expect(() => nightlyRate(money(100n, 'EUR'), -9001)).toThrow(/out of range/);
    expect(() => nightlyRate(money(100n, 'EUR'), 30001)).toThrow(/out of range/);
    expect(() => nightlyRate(money(100n, 'EUR'), 12.5)).toThrow(/out of range/);
  });
});

describe('an adjustment a rate plan may have', () => {
  it('is a whole number of basis points from -9000 to 30000', () => {
    expect([-9000, 0, 1500, 30000].every(isValidAdjustmentBp)).toBe(true);
    expect([-9001, 30001, 0.5, Number.NaN].some(isValidAdjustmentBp)).toBe(false);
  });
});
