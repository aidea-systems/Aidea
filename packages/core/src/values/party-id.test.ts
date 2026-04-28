import { describe, expect, expectTypeOf, it } from 'vitest';
import type { LegalEntityId } from './legal-entity-id.js';
import { type PartyId, parsePartyId, unsafePartyId } from './party-id.js';
import { type Result, isErr, isOk } from './result.js';
import type { InvalidIdError } from './uuid-id.js';

const VALID_V4 = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const VALID_NIL_LIKE = '00000000-0000-0000-0000-0000000000a1';

describe('parsePartyId — accepts canonical UUID forms', () => {
  it.each([
    ['lowercase v4', VALID_V4],
    ['nil-like', VALID_NIL_LIKE],
    ['uppercase', VALID_V4.toUpperCase()],
  ])('parses ok: %s', (_label, input) => {
    const r = parsePartyId(input);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toBe(input);
    }
  });
});

describe('parsePartyId — rejects non-UUID inputs', () => {
  it.each([
    ['empty string', ''],
    ['too short', '6ba7b810-9dad-11d1-80b4-00c04fd430c'],
    ['too long', '6ba7b810-9dad-11d1-80b4-00c04fd430c88'],
    ['no dashes', '6ba7b8109dad11d180b400c04fd430c8'],
    ['non-hex character', '6ba7b810-9dad-11d1-80b4-00c04fd430cZ'],
    ['plain text', 'not-a-uuid'],
  ])('rejects %s', (_label, input) => {
    const r = parsePartyId(input);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({ kind: 'InvalidId', input });
    }
  });
});

describe('parsePartyId — return type', () => {
  it('returns Result<PartyId, InvalidIdError>', () => {
    expectTypeOf(parsePartyId).returns.toEqualTypeOf<Result<PartyId, InvalidIdError>>();
  });
});

describe('PartyId brand', () => {
  function takesPartyId(_: PartyId): void {
    // No-op; type-level only.
  }

  it('rejects bare strings at compile time', () => {
    // @ts-expect-error - bare string is not assignable to PartyId
    takesPartyId('6ba7b810-9dad-11d1-80b4-00c04fd430c8');
  });

  it('is not assignable to LegalEntityId', () => {
    function takesLegalEntityId(_: LegalEntityId): void {
      // No-op.
    }
    const r = parsePartyId(VALID_V4);
    if (isOk(r)) {
      // @ts-expect-error - PartyId is not assignable to LegalEntityId
      takesLegalEntityId(r.value);
    }
  });
});

describe('unsafePartyId', () => {
  it('returns the input branded, without validation', () => {
    const id = unsafePartyId('not-actually-a-uuid');
    expectTypeOf(id).toEqualTypeOf<PartyId>();
    expect(id).toBe('not-actually-a-uuid');
  });
});
