import { describe, expect, it } from 'vitest';
import { LEG_DIRECTIONS } from '../infrastructure/db/tables/transaction-legs.js';
import { parseLegDirection } from './transaction-leg.js';

describe('parseLegDirection', () => {
  it.each([
    ['debit', 'debit'],
    ['credit', 'credit'],
  ] as const)('parses %s', (input, expected) => {
    expect(parseLegDirection(input)).toBe(expected);
  });

  it.each([
    ['empty string', ''],
    ['unknown value', 'transfer'],
    ['mixed case', 'Debit'],
    ['number', 0],
    ['null', null],
    ['undefined', undefined],
  ])('throws on %s', (_label, input) => {
    expect(() => parseLegDirection(input)).toThrow(/TransactionLeg\.direction/);
  });

  it('LEG_DIRECTIONS contains the canonical accounting partition', () => {
    expect(LEG_DIRECTIONS).toEqual(['debit', 'credit']);
  });
});
