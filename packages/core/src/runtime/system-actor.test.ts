import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR_ID, isSystemActor } from './system-actor.js';

describe('SYSTEM_ACTOR_ID', () => {
  // The value is a documented contract baked into ADR 0010 and referenced
  // throughout audit columns and future RLS shapes. Failing this test means
  // someone changed the constant — likely accidentally — and that change
  // needs a deliberate decision and a migration story.
  it('is the canonical sentinel UUID', () => {
    expect(SYSTEM_ACTOR_ID).toBe('00000000-0000-0000-0000-000000000001');
  });
});

describe('isSystemActor', () => {
  it('returns true for the sentinel', () => {
    expect(isSystemActor(SYSTEM_ACTOR_ID)).toBe(true);
  });

  it('returns false for a different valid UUID', () => {
    expect(isSystemActor('00000000-0000-0000-0000-000000000002')).toBe(false);
  });

  it('returns false for the empty string', () => {
    expect(isSystemActor('')).toBe(false);
  });
});
