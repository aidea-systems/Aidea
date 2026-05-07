import { describe, expect, it } from 'vitest';
import type { PeriodKind } from '../infrastructure/db/tables/periods.js';
import {
  type PeriodStatusHistoryEntry,
  buildMetadataWithStatusHistory,
  comparePeriodKindSpecificity,
  parsePeriodKind,
  parsePeriodStatus,
} from './period.js';

describe('parsePeriodKind', () => {
  it.each([
    ['month', 'month'],
    ['quarter', 'quarter'],
    ['year', 'year'],
  ] as const)('parses %s', (input, expected) => {
    expect(parsePeriodKind(input)).toBe(expected);
  });

  it.each([
    ['empty string', ''],
    ['unknown value', 'fortnight'],
    ['number', 0],
    ['null', null],
    ['undefined', undefined],
    ['object', { kind: 'month' }],
  ])('throws on %s', (_label, input) => {
    expect(() => parsePeriodKind(input)).toThrow(/Period\.period_kind/);
  });
});

describe('parsePeriodStatus', () => {
  it.each([
    ['open', 'open'],
    ['closed', 'closed'],
    ['locked', 'locked'],
  ] as const)('parses %s', (input, expected) => {
    expect(parsePeriodStatus(input)).toBe(expected);
  });

  it.each([
    ['empty string', ''],
    ['unknown value', 'pending'],
    ['number', 1],
    ['null', null],
  ])('throws on %s', (_label, input) => {
    expect(() => parsePeriodStatus(input)).toThrow(/Period\.status/);
  });
});

describe('comparePeriodKindSpecificity — most-specific-wins ordering', () => {
  // month < quarter < year: month is the most specific (smallest range).
  it('month is more specific than quarter', () => {
    expect(comparePeriodKindSpecificity('month', 'quarter')).toBe(-1);
  });
  it('month is more specific than year', () => {
    expect(comparePeriodKindSpecificity('month', 'year')).toBe(-1);
  });
  it('quarter is more specific than year', () => {
    expect(comparePeriodKindSpecificity('quarter', 'year')).toBe(-1);
  });
  it('year is less specific than quarter', () => {
    expect(comparePeriodKindSpecificity('year', 'quarter')).toBe(1);
  });
  it('year is less specific than month', () => {
    expect(comparePeriodKindSpecificity('year', 'month')).toBe(1);
  });
  it('quarter is less specific than month', () => {
    expect(comparePeriodKindSpecificity('quarter', 'month')).toBe(1);
  });
  it.each<[PeriodKind, PeriodKind]>([
    ['month', 'month'],
    ['quarter', 'quarter'],
    ['year', 'year'],
  ])('returns 0 for self-comparison: %s vs %s', (a, b) => {
    expect(comparePeriodKindSpecificity(a, b)).toBe(0);
  });
});

describe('buildMetadataWithStatusHistory', () => {
  const entry: PeriodStatusHistoryEntry = {
    event: 'close',
    from: 'open',
    to: 'closed',
    reason: 'month-end close',
    occurredAt: '2026-02-01T10:00:00.000Z',
    by: '00000000-0000-0000-0000-000000000001',
  };

  it('initializes status_history when metadata has no prior history', () => {
    const result = buildMetadataWithStatusHistory({}, entry);
    expect(result).toEqual({ status_history: [entry] });
  });

  it('appends to existing status_history array, preserving order', () => {
    const existingEntry: PeriodStatusHistoryEntry = {
      event: 'create',
      from: 'open',
      to: 'open',
      reason: null,
      occurredAt: '2026-01-01T00:00:00.000Z',
      by: '00000000-0000-0000-0000-000000000001',
    };
    const result = buildMetadataWithStatusHistory({ status_history: [existingEntry] }, entry);
    expect(result.status_history).toEqual([existingEntry, entry]);
  });

  it('preserves unrelated metadata keys', () => {
    const result = buildMetadataWithStatusHistory({ origin: 'seed' }, entry);
    expect(result.origin).toBe('seed');
    expect(result.status_history).toEqual([entry]);
  });

  it('initializes when status_history is present but not an array', () => {
    // Defensive: if a future bug stored a non-array under the key, the
    // helper recovers rather than crashing.
    const result = buildMetadataWithStatusHistory({ status_history: 'corrupted' }, entry);
    expect(result.status_history).toEqual([entry]);
  });
});
