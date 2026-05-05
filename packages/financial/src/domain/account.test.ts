import { describe, expect, it } from 'vitest';
import type { AccountType, NormalBalance } from '../infrastructure/db/tables/accounts.js';
import { normalBalanceFor, parseAccountType, parseNormalBalance } from './account.js';

describe('parseAccountType', () => {
  it.each([
    ['asset', 'asset'],
    ['liability', 'liability'],
    ['equity', 'equity'],
    ['revenue', 'revenue'],
    ['expense', 'expense'],
  ] as const)('parses %s', (input, expected) => {
    expect(parseAccountType(input)).toBe(expected);
  });

  it.each([
    ['empty string', ''],
    ['unknown value', 'asset_v2'],
    ['number', 0],
    ['null', null],
    ['undefined', undefined],
    ['object', { kind: 'asset' }],
  ])('throws on %s', (_label, input) => {
    expect(() => parseAccountType(input)).toThrow(/Account\.account_type/);
  });
});

describe('parseNormalBalance', () => {
  it.each([
    ['debit', 'debit'],
    ['credit', 'credit'],
  ] as const)('parses %s', (input, expected) => {
    expect(parseNormalBalance(input)).toBe(expected);
  });

  it.each([
    ['empty string', ''],
    ['unknown value', 'neutral'],
    ['number', 1],
    ['null', null],
  ])('throws on %s', (_label, input) => {
    expect(() => parseNormalBalance(input)).toThrow(/Account\.normal_balance/);
  });
});

describe('normalBalanceFor — coupling matches the DB CHECK partition', () => {
  // The DB CHECK accounts_type_balance_coupling_check (migration 0007) and
  // this switch must agree on the partition. Each case is asserted explicitly
  // so a future divergence (e.g., someone "updating" one side without the
  // other) is caught here.
  it.each([
    ['asset', 'debit'],
    ['expense', 'debit'],
    ['liability', 'credit'],
    ['equity', 'credit'],
    ['revenue', 'credit'],
  ] as const satisfies ReadonlyArray<readonly [AccountType, NormalBalance]>)(
    'normalBalanceFor(%s) = %s',
    (accountType, expected) => {
      expect(normalBalanceFor(accountType)).toBe(expected);
    },
  );

  it('return type is NormalBalance', () => {
    const r = normalBalanceFor('asset');
    // Compile-time: the value must satisfy NormalBalance.
    const _check: NormalBalance = r;
    void _check;
    // Runtime guard.
    expect(['debit', 'credit']).toContain(r);
  });
});
