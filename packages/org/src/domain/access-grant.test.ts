import { unsafeBusinessUnitId, unsafeLegalEntityId } from '@bi/core';
import { describe, expect, it } from 'vitest';
import {
  type GrantPlace,
  type UnitPlace,
  grantIsAtGroup,
  grantReachesCompany,
  grantReachesUnit,
  isRoleId,
  isSamePlace,
} from './access-grant.js';

/**
 * One group, two companies. Company one has a hotel with a lobby bar
 * inside it, and a cafe; company two has a club.
 */
const COMPANY_ONE = unsafeLegalEntityId('00000000-0000-0000-0000-0000000000a1');
const COMPANY_TWO = unsafeLegalEntityId('00000000-0000-0000-0000-0000000000a2');
const HOTEL = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000b1');
const LOBBY_BAR = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000b2');
const CAFE = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000b3');
const CLUB = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000b4');

const hotel: UnitPlace = { id: HOTEL, legalEntityId: COMPANY_ONE, parentUnitId: null };
const lobbyBar: UnitPlace = { id: LOBBY_BAR, legalEntityId: COMPANY_ONE, parentUnitId: HOTEL };
const cafe: UnitPlace = { id: CAFE, legalEntityId: COMPANY_ONE, parentUnitId: null };
const club: UnitPlace = { id: CLUB, legalEntityId: COMPANY_TWO, parentUnitId: null };
const everyUnit = { hotel, lobbyBar, cafe, club };

const atGroup: GrantPlace = { kind: 'group' };
const atCompanyOne: GrantPlace = { kind: 'company', legalEntityId: COMPANY_ONE };
const atHotel: GrantPlace = { kind: 'unit', businessUnitId: HOTEL, withOutlets: false };
const atHotelAndOutlets: GrantPlace = { kind: 'unit', businessUnitId: HOTEL, withOutlets: true };
const atLobbyBar: GrantPlace = { kind: 'unit', businessUnitId: LOBBY_BAR, withOutlets: false };

/** The names of the venues a grant reaches. */
function reached(place: GrantPlace): string[] {
  return Object.entries(everyUnit)
    .filter(([, unit]) => grantReachesUnit(place, unit))
    .map(([name]) => name);
}

describe('grantReachesUnit', () => {
  it('reaches every venue from the group', () => {
    expect(reached(atGroup)).toEqual(['hotel', 'lobbyBar', 'cafe', 'club']);
  });

  it("reaches a company's venues, outlets included, and no other company's", () => {
    expect(reached(atCompanyOne)).toEqual(['hotel', 'lobbyBar', 'cafe']);
  });

  it('reaches only the venue itself from a venue', () => {
    expect(reached(atHotel)).toEqual(['hotel']);
  });

  it('reaches the outlets too when the grant says so', () => {
    expect(reached(atHotelAndOutlets)).toEqual(['hotel', 'lobbyBar']);
  });

  it('does not reach the parent from an outlet', () => {
    expect(reached(atLobbyBar)).toEqual(['lobbyBar']);
  });
});

describe('grantReachesCompany', () => {
  it('reaches every company from the group', () => {
    expect(grantReachesCompany(atGroup, COMPANY_ONE)).toBe(true);
    expect(grantReachesCompany(atGroup, COMPANY_TWO)).toBe(true);
  });

  it('reaches its own company and no other', () => {
    expect(grantReachesCompany(atCompanyOne, COMPANY_ONE)).toBe(true);
    expect(grantReachesCompany(atCompanyOne, COMPANY_TWO)).toBe(false);
  });

  it('reaches no company from a venue, not even its own', () => {
    expect(grantReachesCompany(atHotel, COMPANY_ONE)).toBe(false);
    expect(grantReachesCompany(atHotelAndOutlets, COMPANY_ONE)).toBe(false);
  });
});

describe('grantIsAtGroup', () => {
  it('is true for the group only', () => {
    expect([atGroup, atCompanyOne, atHotel].map(grantIsAtGroup)).toEqual([true, false, false]);
  });
});

describe('isSamePlace', () => {
  it('compares where a grant is, not how far it reaches', () => {
    expect(isSamePlace(atHotel, atHotelAndOutlets)).toBe(true);
    expect(isSamePlace(atHotel, atLobbyBar)).toBe(false);
    expect(isSamePlace(atGroup, atGroup)).toBe(true);
    expect(isSamePlace(atGroup, atCompanyOne)).toBe(false);
    expect(isSamePlace(atCompanyOne, { kind: 'company', legalEntityId: COMPANY_TWO })).toBe(false);
    expect(isSamePlace(atCompanyOne, atHotel)).toBe(false);
  });
});

describe('isRoleId', () => {
  it.each(['owner', 'front-office', 'till-device', 'a1'])('accepts %s', (id) => {
    expect(isRoleId(id)).toBe(true);
  });

  it.each(['', 'Owner', 'front_office', '-owner', 'owner-', 'front--office', '1st', 'a b'])(
    'refuses %j',
    (id) => {
      expect(isRoleId(id)).toBe(false);
    },
  );
});
