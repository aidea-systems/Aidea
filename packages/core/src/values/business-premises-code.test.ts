import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type BusinessPremisesCode,
  type InvalidBusinessPremisesCodeError,
  parseBusinessPremisesCode,
} from './business-premises-code.js';
import { type Result, isErr, isOk } from './result.js';

describe('parseBusinessPremisesCode', () => {
  it.each([
    ['letters and digits', 'POSL1', 'POSL1'],
    ['digits only', '1', '1'],
    ['lower case, kept as typed', 'posl1', 'posl1'],
    ['mixed case, kept as typed', 'PoslovnicaA2', 'PoslovnicaA2'],
    ['exactly 20 characters', 'A'.repeat(20), 'A'.repeat(20)],
    ['surrounding whitespace, removed', '  POSL1\t', 'POSL1'],
  ])('accepts %s', (_label, input, expected) => {
    const r = parseBusinessPremisesCode(input);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.value).toBe(expected);
  });

  it.each([
    ['empty', ''],
    ['whitespace only', '   '],
    ['21 characters', 'A'.repeat(21)],
    ['a space inside', 'POSL 1'],
    ['a hyphen', 'POSL-1'],
    ['an underscore', 'POSL_1'],
    ['a slash (the receipt number separator)', 'POSL/1'],
    ['a Croatian letter', 'ŠANK1'],
  ])('rejects %s and returns the raw input', (_label, input) => {
    const r = parseBusinessPremisesCode(input);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error).toEqual({ kind: 'InvalidBusinessPremisesCode', input });
  });

  it('returns Result<BusinessPremisesCode, InvalidBusinessPremisesCodeError>', () => {
    expectTypeOf(parseBusinessPremisesCode).returns.toEqualTypeOf<
      Result<BusinessPremisesCode, InvalidBusinessPremisesCodeError>
    >();
  });

  it('keeps a plain string from being used as a code', () => {
    function takesCode(_: BusinessPremisesCode): void {}
    // @ts-expect-error - a bare string is not assignable to BusinessPremisesCode
    takesCode('POSL1');
  });
});
