import { describe, expect, it } from 'vitest';
import { bigintToSafeNumber } from '../src/http/serialize/bigint.js';

describe('bigintToSafeNumber', () => {
  it('round-trips zero', () => {
    expect(bigintToSafeNumber(0n, 'x')).toBe(0);
  });

  it('round-trips Number.MAX_SAFE_INTEGER', () => {
    const max = BigInt(Number.MAX_SAFE_INTEGER);
    expect(bigintToSafeNumber(max, 'x')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('round-trips Number.MIN_SAFE_INTEGER', () => {
    const min = BigInt(Number.MIN_SAFE_INTEGER);
    expect(bigintToSafeNumber(min, 'x')).toBe(Number.MIN_SAFE_INTEGER);
  });

  it('throws above Number.MAX_SAFE_INTEGER, naming the field', () => {
    const tooLarge = BigInt(Number.MAX_SAFE_INTEGER) + 1n;
    expect(() => bigintToSafeNumber(tooLarge, 'openingBalance')).toThrow(/openingBalance/);
  });

  it('throws below Number.MIN_SAFE_INTEGER', () => {
    const tooSmall = BigInt(Number.MIN_SAFE_INTEGER) - 1n;
    expect(() => bigintToSafeNumber(tooSmall, 'openingBalance')).toThrow(/safe-integer range/);
  });
});
