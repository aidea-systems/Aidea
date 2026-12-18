import { describe, expect, it } from 'vitest';
import { type TaskLink, hasDuplicateKind, isWellFormedTaskLink } from './task-link.js';

const ROOM: TaskLink = {
  moduleKey: 'accommodation',
  kind: 'room',
  refId: '550e8400-e29b-41d4-a716-446655440000',
  label: '204',
};

describe('isWellFormedTaskLink', () => {
  it('accepts a module key, a kind, an id and a label or none', () => {
    expect(isWellFormedTaskLink(ROOM)).toBe(true);
    expect(isWellFormedTaskLink({ ...ROOM, label: null })).toBe(true);
    expect(
      isWellFormedTaskLink({ ...ROOM, moduleKey: 'table-service', kind: 'dining-table' }),
    ).toBe(true);
  });

  it.each([
    ['a module key that is not one', { moduleKey: 'Accommodation' }],
    ['an empty module key', { moduleKey: '' }],
    ['a kind with a space', { kind: 'guest room' }],
    ['a kind that is too long', { kind: 'k'.repeat(41) }],
    ['an id that is not a UUID', { refId: '204' }],
    ['an empty label', { label: '' }],
    ['a label that is not trimmed', { label: ' 204' }],
    ['a label that is too long', { label: 'x'.repeat(61) }],
  ])('refuses %s', (_what, change) => {
    expect(isWellFormedTaskLink({ ...ROOM, ...change })).toBe(false);
  });
});

describe('hasDuplicateKind', () => {
  it('finds two links of one module and kind, and nothing else', () => {
    const stay: TaskLink = { ...ROOM, kind: 'reservation', label: 'R-00042' };
    expect(hasDuplicateKind([])).toBe(false);
    expect(hasDuplicateKind([ROOM, stay])).toBe(false);
    expect(
      hasDuplicateKind([ROOM, { ...ROOM, refId: '550e8400-e29b-41d4-a716-446655440001' }]),
    ).toBe(true);
    // The same kind in another module is another kind.
    expect(hasDuplicateKind([ROOM, { ...ROOM, moduleKey: 'table-service' }])).toBe(false);
  });
});
