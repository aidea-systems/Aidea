import {
  type BusinessUnitId,
  type LegalEntityId,
  isOk,
  parseOib,
  unsafeBusinessUnitId,
  unsafeLegalEntityId,
  unsafePartyId,
} from '@bi/core';
import type { LegalEntity } from '@bi/financial';
import { type BusinessUnit, DEFAULT_BUSINESS_UNIT_TIME_ZONE } from '@bi/org';
import { describe, expect, it } from 'vitest';
import { buildOrganization, organizationUnits, reachedUnits } from './build-organization.js';

const TENANT = '00000000-0000-0000-0000-00000000aaaa';
const LE_HOTELS = unsafeLegalEntityId('00000000-0000-0000-0000-0000000000e1');
const LE_BARS = unsafeLegalEntityId('00000000-0000-0000-0000-0000000000e2');
const HOTEL = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000c1');
const HOTEL_RESTAURANT = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000c2');
const HOTEL_BAR = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000c3');
const CAMP = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000c4');
const CAFE = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000c5');
const CLUB = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000c6');

const AT = new Date('2025-01-01T00:00:00.000Z');

function legalEntity(id: LegalEntityId, name: string): LegalEntity {
  const oib = parseOib('18683136487');
  if (!isOk(oib)) throw new Error('bad fixture OIB');
  return {
    id,
    tenantId: TENANT,
    name,
    oib: oib.value,
    vatId: null,
    fiscalYearStart: { month: 1, day: 1 },
    defaultCurrency: 'EUR',
    basePartyId: unsafePartyId('00000000-0000-0000-0000-0000000000f1'),
    isActive: true,
    deactivatedAt: null,
    createdAt: AT,
    updatedAt: AT,
  };
}

function unit(
  id: BusinessUnitId,
  name: string,
  legalEntityId: LegalEntityId,
  options: { parent?: BusinessUnitId; isActive?: boolean } = {},
): BusinessUnit {
  const isActive = options.isActive ?? true;
  return {
    id,
    tenantId: TENANT,
    legalEntityId,
    name,
    industry: 'cafe',
    parentUnitId: options.parent ?? null,
    city: null,
    address: null,
    businessDayStartHour: 0,
    timeZone: DEFAULT_BUSINESS_UNIT_TIME_ZONE,
    isActive,
    deactivatedAt: isActive ? null : AT,
    metadata: {},
    createdAt: AT,
    updatedAt: AT,
  };
}

const names = (units: readonly BusinessUnit[]) => units.map((u) => u.name);

describe('organizationUnits', () => {
  it('keeps every active unit and drops an inactive one nobody is inside', () => {
    const units = [
      unit(CAFE, 'Caffe bar Centar', LE_BARS),
      unit(CLUB, 'Noćni klub Aurora', LE_BARS, { isActive: false }),
      unit(HOTEL, 'Hotel Dunav', LE_HOTELS),
      unit(HOTEL_BAR, 'Lobby bar', LE_HOTELS, { parent: HOTEL, isActive: false }),
    ];
    expect(names(organizationUnits(units))).toEqual(['Caffe bar Centar', 'Hotel Dunav']);
  });

  it('keeps an inactive unit that an active outlet is inside', () => {
    const units = [
      unit(HOTEL, 'Hotel Dunav', LE_HOTELS, { isActive: false }),
      unit(HOTEL_RESTAURANT, 'Restoran Dunav', LE_HOTELS, { parent: HOTEL }),
      // An inactive outlet does not keep its parent.
      unit(CAMP, 'Kamp Drava', LE_HOTELS, { isActive: false }),
      unit(HOTEL_BAR, 'Bar u kampu', LE_HOTELS, { parent: CAMP, isActive: false }),
    ];
    expect(names(organizationUnits(units))).toEqual(['Hotel Dunav', 'Restoran Dunav']);
  });
});

describe('buildOrganization', () => {
  it('orders legal entities by name, units by name under each, and outlets after their parent', () => {
    const organization = buildOrganization(
      [legalEntity(LE_HOTELS, 'Hoteli d.o.o.'), legalEntity(LE_BARS, 'Barovi d.o.o.')],
      // Deliberately shuffled: outlets before their parent, companies mixed.
      [
        unit(HOTEL_RESTAURANT, 'Restoran Dunav', LE_HOTELS, { parent: HOTEL }),
        unit(CLUB, 'Noćni klub Aurora', LE_BARS),
        unit(HOTEL, 'Hotel Dunav', LE_HOTELS),
        unit(CAMP, 'Auto kamp Drava', LE_HOTELS),
        unit(HOTEL_BAR, 'Lobby bar', LE_HOTELS, { parent: HOTEL }),
        unit(CAFE, 'Caffe bar Centar', LE_BARS),
      ],
    );

    expect(organization.legalEntities.map((le) => le.name)).toEqual([
      'Barovi d.o.o.',
      'Hoteli d.o.o.',
    ]);
    expect(names(organization.businessUnits)).toEqual([
      'Caffe bar Centar',
      'Noćni klub Aurora',
      'Auto kamp Drava',
      'Hotel Dunav',
      'Lobby bar',
      'Restoran Dunav',
    ]);
  });

  it('lists a legal entity that has no business units', () => {
    const organization = buildOrganization([legalEntity(LE_BARS, 'Barovi d.o.o.')], []);
    expect(organization.legalEntities).toHaveLength(1);
    expect(organization.businessUnits).toEqual([]);
  });

  it('throws when a unit names a legal entity or a parent that was not supplied', () => {
    expect(() => buildOrganization([], [unit(CAFE, 'Caffe bar Centar', LE_BARS)])).toThrow(
      /legal entity .* which was not supplied/,
    );
    expect(() =>
      buildOrganization(
        [legalEntity(LE_HOTELS, 'Hoteli d.o.o.')],
        [unit(HOTEL_BAR, 'Lobby bar', LE_HOTELS, { parent: HOTEL })],
      ),
    ).toThrow(/inside unit .* which was not supplied/);
  });
});

describe('reachedUnits', () => {
  const units = [
    unit(HOTEL, 'Hotel', LE_HOTELS),
    unit(HOTEL_BAR, 'Lobby bar', LE_HOTELS, { parent: HOTEL }),
    unit(HOTEL_RESTAURANT, 'Restoran', LE_HOTELS, { parent: HOTEL }),
    unit(CAMP, 'Kamp', LE_HOTELS),
    unit(CLUB, 'Klub', LE_BARS),
  ];
  const only =
    (...ids: BusinessUnitId[]) =>
    (u: BusinessUnit) =>
      ids.includes(u.id);

  it('keeps the units the caller reaches, in the order given', () => {
    expect(names(reachedUnits(units, only(CLUB, HOTEL)))).toEqual(['Hotel', 'Klub']);
    expect(names(reachedUnits(units, () => true))).toEqual(names(units));
    expect(reachedUnits(units, () => false)).toEqual([]);
  });

  it('does not bring the outlets of a reached unit', () => {
    expect(names(reachedUnits(units, only(HOTEL)))).toEqual(['Hotel']);
  });

  it('brings the unit a reached outlet is inside, and not its other outlets', () => {
    expect(names(reachedUnits(units, only(HOTEL_BAR)))).toEqual(['Hotel', 'Lobby bar']);
  });
});
