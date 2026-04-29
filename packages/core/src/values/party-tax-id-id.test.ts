import { describe, expect, expectTypeOf, it } from 'vitest';
import type { PartyId } from './party-id.js';
import { type PartyTaxIdId, parsePartyTaxIdId, unsafePartyTaxIdId } from './party-tax-id-id.js';
import { type Result, isErr, isOk } from './result.js';
import type { InvalidIdError } from './uuid-id.js';

const VALID_V4 = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const VALID_NIL_LIKE = '00000000-0000-0000-0000-0000000000a1';

describe('parsePartyTaxIdId — accepts canonical UUID forms', () => {
  it.each([
    ['lowercase v4', VALID_V4],
    ['nil-like', VALID_NIL_LIKE],
    ['uppercase', VALID_V4.toUpperCase()],
  ])('parses ok: %s', (_label, input) => {
    const r = parsePartyTaxIdId(input);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toBe(input);
    }
  });
});

describe('parsePartyTaxIdId — rejects non-UUID inputs', () => {
  it.each([
    ['empty string', ''],
    ['too short', '6ba7b810-9dad-11d1-80b4-00c04fd430c'],
    ['too long', '6ba7b810-9dad-11d1-80b4-00c04fd430c88'],
    ['no dashes', '6ba7b8109dad11d180b400c04fd430c8'],
    ['non-hex character', '6ba7b810-9dad-11d1-80b4-00c04fd430cZ'],
    ['plain text', 'not-a-uuid'],
  ])('rejects %s', (_label, input) => {
    const r = parsePartyTaxIdId(input);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({ kind: 'InvalidId', input });
    }
  });
});

describe('parsePartyTaxIdId — return type', () => {
  it('returns Result<PartyTaxIdId, InvalidIdError>', () => {
    expectTypeOf(parsePartyTaxIdId).returns.toEqualTypeOf<Result<PartyTaxIdId, InvalidIdError>>();
  });
});

describe('PartyTaxIdId brand', () => {
  function takesPartyTaxIdId(_: PartyTaxIdId): void {
    // No-op; type-level only.
  }

  it('rejects bare strings at compile time', () => {
    // @ts-expect-error - bare string is not assignable to PartyTaxIdId
    takesPartyTaxIdId('6ba7b810-9dad-11d1-80b4-00c04fd430c8');
  });

  it('is not assignable to PartyId', () => {
    function takesPartyId(_: PartyId): void {
      // No-op.
    }
    const r = parsePartyTaxIdId(VALID_V4);
    if (isOk(r)) {
      // @ts-expect-error - PartyTaxIdId is not assignable to PartyId
      takesPartyId(r.value);
    }
  });
});

describe('unsafePartyTaxIdId', () => {
  it('returns the input branded, without validation', () => {
    const id = unsafePartyTaxIdId('not-actually-a-uuid');
    expectTypeOf(id).toEqualTypeOf<PartyTaxIdId>();
    expect(id).toBe('not-actually-a-uuid');
  });
});
