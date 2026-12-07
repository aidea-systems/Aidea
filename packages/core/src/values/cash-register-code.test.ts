import { describe, expect, expectTypeOf, it } from 'vitest';
import type { BusinessPremisesCode } from './business-premises-code.js';
import {
  type CashRegisterCode,
  type InvalidCashRegisterCodeError,
  parseCashRegisterCode,
} from './cash-register-code.js';
import { type Result, isErr, isOk } from './result.js';

describe('parseCashRegisterCode', () => {
  it.each([
    ['a single digit', '1', '1'],
    ['several digits', '12', '12'],
    ['a zero inside', '10', '10'],
    ['exactly 20 digits', '1'.repeat(20), '1'.repeat(20)],
    ['surrounding whitespace, removed', ' 2 ', '2'],
  ])('accepts %s', (_label, input, expected) => {
    const r = parseCashRegisterCode(input);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.value).toBe(expected);
  });

  it.each([
    ['empty', ''],
    ['a leading zero', '01'],
    ['zero', '0'],
    ['21 digits', '1'.repeat(21)],
    ['a letter', '1A'],
    ['a sign', '-1'],
    ['a decimal', '1.0'],
    ['a space inside', '1 2'],
  ])('rejects %s and returns the raw input', (_label, input) => {
    const r = parseCashRegisterCode(input);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error).toEqual({ kind: 'InvalidCashRegisterCode', input });
  });

  it('returns Result<CashRegisterCode, InvalidCashRegisterCodeError>', () => {
    expectTypeOf(parseCashRegisterCode).returns.toEqualTypeOf<
      Result<CashRegisterCode, InvalidCashRegisterCodeError>
    >();
  });

  it('is a different type from a business premises code', () => {
    function takesPremisesCode(_: BusinessPremisesCode): void {}
    const r = parseCashRegisterCode('1');
    if (isOk(r)) {
      // @ts-expect-error - the two parts of a receipt number are not interchangeable
      takesPremisesCode(r.value);
    }
  });
});
