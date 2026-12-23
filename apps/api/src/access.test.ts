import { unsafeBusinessUnitId, unsafeLegalEntityId } from '@bi/core';
import type { GrantPlace, UnitPlace } from '@bi/org';
import { describe, expect, it } from 'vitest';
import {
  ALL_PERMISSIONS,
  type CallerAccess,
  InvalidAccessRolesError,
  PERMISSIONS,
  type Permission,
  ROLES,
  type RoleId,
  accessRoles,
  handoverReach,
  mayAnywhere,
  mayAtCompany,
  mayAtGroup,
  mayAtUnit,
  ownerOfEverything,
  roleHolds,
  validateRoles,
} from './access.js';

const ROLE_IDS = Object.keys(ROLES) as RoleId[];

/** What a role holds, among every permission there is. */
const held = (roleId: string): Permission[] =>
  ALL_PERMISSIONS.filter((permission) => roleHolds(roleId, permission));

/** The permissions that expose this kind of data. */
const exposing = (data: string): Permission[] =>
  ALL_PERMISSIONS.filter((permission) => PERMISSIONS[permission].data === data);

describe('the roles as they are', () => {
  it('pass their own rules', () => {
    expect(() => validateRoles(ROLES, PERMISSIONS)).not.toThrow();
  });

  it('give the owner everything', () => {
    expect(held('owner')).toEqual(ALL_PERMISSIONS);
  });

  it('keep what is asked at the group to the owner', () => {
    const atTheGroup: Permission[] = [
      'access.manage',
      'organization.manage',
      'staff.manage',
      'ledger.read',
      'ledger.manage',
    ];
    for (const roleId of ROLE_IDS.filter((id) => id !== 'owner')) {
      expect([roleId, held(roleId).filter((p) => atTheGroup.includes(p))]).toEqual([roleId, []]);
    }
  });

  it("keep guests' data from housekeeping, maintenance, finance and a till's tablet", () => {
    const guestData = exposing('guest-personal');
    // Every department's handover notes are guests' data: the reception's name guests.
    // So is the lost and found's list: an item names the stay that last left its room.
    expect(guestData).toEqual([
      'reception.read',
      'reception.write',
      'found-items.manage',
      'handover.all',
    ]);
    for (const roleId of ['housekeeping', 'maintenance', 'finance', 'till-device']) {
      expect([roleId, held(roleId).filter((p) => guestData.includes(p))]).toEqual([roleId, []]);
    }
  });

  it('keep financial data and staff records from the front office and housekeeping', () => {
    const closed = [...exposing('financial'), ...exposing('hr')];
    for (const roleId of ['front-office', 'housekeeping']) {
      expect([roleId, held(roleId).filter((p) => closed.includes(p))]).toEqual([roleId, []]);
    }
  });

  it('mean the same by the three names for whoever runs a venue', () => {
    expect(held('unit-manager')).toEqual(held('general-manager'));
    expect(held('venue-manager')).toEqual(held('general-manager'));
  });

  it('hold nothing for an id that names no role', () => {
    expect(held('waiter')).toEqual([]);
    // A name every object has must not be mistaken for a role.
    expect(held('constructor')).toEqual([]);
    expect(accessRoles.has('constructor')).toBe(false);
  });

  it('tell org which roles exist and that only the owner manages access', () => {
    expect(ROLE_IDS.filter((id) => accessRoles.has(id))).toEqual(ROLE_IDS);
    expect(accessRoles.has('employee')).toBe(false);
    expect(ROLE_IDS.filter((id) => accessRoles.managesAccess(id))).toEqual(['owner']);
  });
});

describe('validateRoles', () => {
  const permissions = {
    'rooms.read': { data: 'guest-personal', allows: '' },
    'board.read': { data: 'operational', allows: '' },
    'tree.read': { data: null, allows: '' },
    'access.manage': { data: 'hr', allows: '' },
  } as const;
  const owner = { data: '*', permissions: '*' } as const;

  it('accepts a role that may see what its permissions expose', () => {
    expect(() =>
      validateRoles(
        {
          owner,
          desk: {
            data: ['operational', 'guest-personal'],
            permissions: ['rooms.read', 'board.read'],
          },
          cleaner: { data: ['operational'], permissions: ['board.read', 'tree.read'] },
          anyone: { data: [], permissions: ['tree.read'] },
        },
        permissions,
      ),
    ).not.toThrow();
  });

  it('refuses a role that holds a permission for data it may not see', () => {
    expect(() =>
      validateRoles(
        { owner, cleaner: { data: ['operational'], permissions: ['board.read', 'rooms.read'] } },
        permissions,
      ),
    ).toThrow(
      new InvalidAccessRolesError(
        'role "cleaner" holds "rooms.read", which exposes guest-personal data the role may not see',
      ),
    );
  });

  it('refuses a role that holds everything without seeing everything', () => {
    expect(() =>
      validateRoles({ owner, almost: { data: ['operational'], permissions: '*' } }, permissions),
    ).toThrow(/"almost" holds every permission but may not see every kind of data/);
  });

  it('refuses an unknown permission and an id the database would not take', () => {
    expect(() =>
      validateRoles({ owner, desk: { data: '*', permissions: ['rooms.write'] } }, permissions),
    ).toThrow(/"desk" holds unknown permission "rooms.write"/);
    expect(() => validateRoles({ owner, 'Front Office': owner }, permissions)).toThrow(
      /"Front Office" is not a role id/,
    );
  });

  it('refuses a list in which nobody may manage access', () => {
    expect(() =>
      validateRoles(
        { cleaner: { data: ['operational'], permissions: ['board.read'] } },
        permissions,
      ),
    ).toThrow(/no role may manage access/);
  });
});

describe('what a caller may do', () => {
  const COMPANY = unsafeLegalEntityId('00000000-0000-0000-0000-0000000000a1');
  const OTHER_COMPANY = unsafeLegalEntityId('00000000-0000-0000-0000-0000000000a2');
  const HOTEL = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000b1');
  const CAFE = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000b2');
  const hotel: UnitPlace = { id: HOTEL, legalEntityId: COMPANY, parentUnitId: null };
  const cafe: UnitPlace = { id: CAFE, legalEntityId: COMPANY, parentUnitId: null };

  const holding = (...grants: [RoleId | 'gone', GrantPlace][]): CallerAccess => ({
    grants: grants.map(([roleId, place]) => ({ id: null, roleId, place })),
  });
  const at = (unit: UnitPlace): GrantPlace => ({
    kind: 'unit',
    businessUnitId: unit.id,
    withOutlets: false,
  });

  it('needs the role to hold the permission and the grant to reach the venue', () => {
    const reception = holding(['front-office', at(hotel)]);

    expect(mayAtUnit(reception, 'reception.read', hotel)).toBe(true);
    expect(mayAtUnit(reception, 'reception.read', cafe)).toBe(false);
    expect(mayAtUnit(reception, 'housekeeping.read', hotel)).toBe(false);
  });

  it('adds up several grants, each on its own: no role borrows another’s place', () => {
    // Front office at the hotel, housekeeping at the cafe.
    const both = holding(['front-office', at(hotel)], ['housekeeping', at(cafe)]);

    expect(mayAtUnit(both, 'reception.read', hotel)).toBe(true);
    expect(mayAtUnit(both, 'housekeeping.mine', cafe)).toBe(true);
    expect(mayAtUnit(both, 'reception.read', cafe)).toBe(false);
    expect(mayAtUnit(both, 'housekeeping.mine', hotel)).toBe(false);
  });

  it('counts only a grant at the group as "at the group"', () => {
    const atCompany = holding(['owner', { kind: 'company', legalEntityId: COMPANY }]);

    expect(mayAtGroup(holding(['owner', { kind: 'group' }]), 'staff.manage')).toBe(true);
    expect(mayAtGroup(atCompany, 'staff.manage')).toBe(false);
    expect(mayAtGroup(holding(['unit-manager', { kind: 'group' }]), 'staff.manage')).toBe(false);
  });

  it('reaches a company as a whole from the group or the company, not from a venue', () => {
    const finance = holding(['finance', { kind: 'company', legalEntityId: COMPANY }]);

    expect(mayAtCompany(finance, 'figures.read', COMPANY)).toBe(true);
    expect(mayAtCompany(finance, 'figures.read', OTHER_COMPANY)).toBe(false);
    expect(mayAtCompany(holding(['general-manager', at(hotel)]), 'figures.read', COMPANY)).toBe(
      false,
    );
  });

  it('reads the handover notes of one’s own departments, and of every department only with the wider permission', () => {
    // A note belongs to a department (ADR 0028, "Handover notes").
    expect(handoverReach(holding(['front-office', at(hotel)]), hotel)).toEqual(['front-office']);
    expect(handoverReach(holding(['housekeeping', at(hotel)]), hotel)).toEqual(['housekeeping']);
    expect(handoverReach(holding(['maintenance', at(hotel)]), hotel)).toEqual(['maintenance']);
    expect(
      handoverReach(holding(['housekeeping', at(hotel)], ['maintenance', at(hotel)]), hotel),
    ).toEqual(['housekeeping', 'maintenance']);
    expect(handoverReach(holding(['general-manager', at(hotel)]), hotel)).toBe('all');
    expect(handoverReach(holding(['owner', { kind: 'group' }]), hotel)).toBe('all');
    // A manager of the cafe who cleans at the hotel reads housekeeping's there, and no more.
    expect(
      handoverReach(holding(['venue-manager', at(cafe)], ['housekeeping', at(hotel)]), hotel),
    ).toEqual(['housekeeping']);
    // The front office holds guests' data and still reads only its own department's.
    expect(roleHolds('front-office', 'handover.all')).toBe(false);
    expect(handoverReach(holding(['finance', at(hotel)]), hotel)).toEqual([]);
  });

  it('answers "anywhere" for a permission held at any place', () => {
    expect(mayAnywhere(holding(['housekeeping', at(hotel)]), 'housekeeping.mine')).toBe(true);
    expect(mayAnywhere(holding(['housekeeping', at(hotel)]), 'reception.read')).toBe(false);
    expect(mayAnywhere(holding(), 'unit.open')).toBe(false);
  });

  it('gives nothing for a grant whose role is no longer in the list', () => {
    const stale = holding(['gone', { kind: 'group' }]);

    expect(ALL_PERMISSIONS.filter((permission) => mayAnywhere(stale, permission))).toEqual([]);
  });

  it('makes the development bypass an owner of everything', () => {
    const bypass = ownerOfEverything();

    expect(ALL_PERMISSIONS.filter((permission) => !mayAtGroup(bypass, permission))).toEqual([]);
    expect(mayAtUnit(bypass, 'reception.write', hotel)).toBe(true);
  });
});
