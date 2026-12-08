import { describe, expect, it } from 'vitest';
import { SOURCE_KINDS, TRANSACTION_STATUSES } from '../infrastructure/db/tables/transactions.js';
import { parseSourceKind, parseTransactionStatus } from './transaction.js';

describe('parseTransactionStatus', () => {
  it.each([
    ['posted', 'posted'],
    ['reversed', 'reversed'],
  ] as const)('parses %s', (input, expected) => {
    expect(parseTransactionStatus(input)).toBe(expected);
  });

  it.each([
    ['empty string', ''],
    ['unknown value', 'cancelled'],
    // 'draft' is reserved-future but not yet in the closed set.
    ['draft (reserved-future)', 'draft'],
    ['number', 0],
    ['null', null],
    ['undefined', undefined],
    ['object', { kind: 'posted' }],
  ])('throws on %s', (_label, input) => {
    expect(() => parseTransactionStatus(input)).toThrow(/Transaction\.status/);
  });

  it('TRANSACTION_STATUSES contains the Phase 2 set', () => {
    expect(TRANSACTION_STATUSES).toEqual(['posted', 'reversed']);
  });
});

describe('parseSourceKind', () => {
  it.each([
    'invoice_issued',
    'invoice_received',
    'payment_received',
    'payment_sent',
    'adjustment',
    'opening_balance',
    'period_close',
    'fx_revaluation',
    'reversal',
    'system',
  ] as const)('parses %s', (input) => {
    expect(parseSourceKind(input)).toBe(input);
  });

  it.each([
    ['empty string', ''],
    ['unknown value', 'invoice_cancelled'],
    ['mixed case', 'Invoice_Issued'],
    ['number', 0],
    ['null', null],
  ])('throws on %s', (_label, input) => {
    expect(() => parseSourceKind(input)).toThrow(/Transaction\.source_kind/);
  });

  it('SOURCE_KINDS is exactly the set the database CHECK allows', () => {
    // Paired with transactions_source_kind_check (migration 0015,
    // recreated by 0019 to add module_document).
    expect(SOURCE_KINDS).toEqual([
      'invoice_issued',
      'invoice_received',
      'payment_received',
      'payment_sent',
      'adjustment',
      'opening_balance',
      'period_close',
      'fx_revaluation',
      'reversal',
      'system',
      'module_document',
    ]);
  });
});
