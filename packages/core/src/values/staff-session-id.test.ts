import { describe, expect, expectTypeOf, it } from 'vitest';
import type { AccountId } from './account-id.js';
import type { BankAccountId } from './bank-account-id.js';
import type { BusinessUnitId } from './business-unit-id.js';
import type { LegalEntityId } from './legal-entity-id.js';
import type { PartyId } from './party-id.js';
import { type Result, isErr, isOk } from './result.js';
import type { StaffMemberId } from './staff-member-id.js';
import {
  type StaffSessionId,
  parseStaffSessionId,
  unsafeStaffSessionId,
} from './staff-session-id.js';
import type { InvalidIdError } from './uuid-id.js';

const VALID_V4 = '550e8400-e29b-41d4-a716-446655440000';
const VALID_NIL_LIKE = '00000000-0000-0000-0000-000000000001';
const VALID_UPPERCASE = '550E8400-E29B-41D4-A716-446655440000';
const VALID_MIXED_CASE = '550e8400-E29B-41d4-A716-446655440000';

describe('parseStaffSessionId — accepts canonical UUID forms', () => {
  it.each([
    ['lowercase v4', VALID_V4],
    ['nil-like (deterministic test fixture pattern)', VALID_NIL_LIKE],
    ['uppercase', VALID_UPPERCASE],
    ['mixed case', VALID_MIXED_CASE],
  ])('parses ok: %s', (_label, input) => {
    const r = parseStaffSessionId(input);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toBe(input);
    }
  });
});

describe('parseStaffSessionId — rejects non-UUID inputs', () => {
  it.each([
    ['empty string', ''],
    ['too short (35 chars)', '550e8400-e29b-41d4-a716-44665544000'],
    ['too long (37 chars)', '550e8400-e29b-41d4-a716-4466554400000'],
    ['no dashes', '550e8400e29b41d4a716446655440000'],
    ['non-hex character', '550e8400-e29b-41d4-a716-44665544000z'],
    ['plain text', 'not-a-uuid'],
    ['leading whitespace', ` ${VALID_V4}`],
    ['trailing whitespace', `${VALID_V4} `],
  ])('rejects %s', (_label, input) => {
    const r = parseStaffSessionId(input);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({ kind: 'InvalidId', input });
    }
  });
});

describe('parseStaffSessionId — return type', () => {
  it('returns Result<StaffSessionId, InvalidIdError>', () => {
    expectTypeOf(parseStaffSessionId).returns.toEqualTypeOf<
      Result<StaffSessionId, InvalidIdError>
    >();
  });
});

describe('StaffSessionId brand', () => {
  function takesStaffSessionId(_: StaffSessionId): void {
    // No-op; assertion is purely type-level.
  }

  it('rejects bare strings at compile time', () => {
    // @ts-expect-error - bare string is not assignable to StaffSessionId
    takesStaffSessionId('550e8400-e29b-41d4-a716-446655440000');
  });

  it('is not assignable to another id type, StaffMemberId included', () => {
    function takesLegalEntityId(_: LegalEntityId): void {}
    function takesPartyId(_: PartyId): void {}
    function takesAccountId(_: AccountId): void {}
    function takesBankAccountId(_: BankAccountId): void {}
    function takesBusinessUnitId(_: BusinessUnitId): void {}
    // The id it is most easily confused with: a session is not the person.
    function takesStaffMemberId(_: StaffMemberId): void {}
    const r = parseStaffSessionId(VALID_V4);
    if (isOk(r)) {
      // @ts-expect-error
      takesLegalEntityId(r.value);
      // @ts-expect-error
      takesPartyId(r.value);
      // @ts-expect-error
      takesAccountId(r.value);
      // @ts-expect-error
      takesBankAccountId(r.value);
      // @ts-expect-error
      takesBusinessUnitId(r.value);
      // @ts-expect-error
      takesStaffMemberId(r.value);
    }
  });
});

describe('unsafeStaffSessionId', () => {
  it('returns the input branded, without validation', () => {
    const id = unsafeStaffSessionId('not-actually-a-uuid');
    expectTypeOf(id).toEqualTypeOf<StaffSessionId>();
    expect(id).toBe('not-actually-a-uuid');
  });
});
