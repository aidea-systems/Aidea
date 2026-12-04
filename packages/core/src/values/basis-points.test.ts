import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  BASIS_POINTS_MAX,
  type BasisPoints,
  type InvalidBasisPointsError,
  parseBasisPoints,
} from './basis-points.js';
import { type Result, isErr, isOk } from './result.js';

describe('parseBasisPoints', () => {
  it.each([
    ['zero (the tax is not charged)', 0],
    ['one basis point', 1],
    ['3%', 300],
    ['13%', 1300],
    ['25%', 2500],
    ['the maximum, 100%', BASIS_POINTS_MAX],
  ])('accepts %s', (_label, input) => {
    const r = parseBasisPoints(input);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.value).toBe(input);
  });

  it.each([
    ['a negative rate', -1],
    ['a rate over 100%', BASIS_POINTS_MAX + 1],
    ['a fraction of a basis point', 2500.5],
    ['a percent written as a decimal', 0.25],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('rejects %s and returns the input', (_label, input) => {
    const r = parseBasisPoints(input);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error).toEqual({ kind: 'InvalidBasisPoints', input });
  });

  it('returns Result<BasisPoints, InvalidBasisPointsError>', () => {
    expectTypeOf(parseBasisPoints).returns.toEqualTypeOf<
      Result<BasisPoints, InvalidBasisPointsError>
    >();
  });

  it('keeps a plain number from being used as a rate', () => {
    function takesRate(_: BasisPoints): void {}
    // @ts-expect-error - a bare number is not assignable to BasisPoints
    takesRate(2500);
  });
});
