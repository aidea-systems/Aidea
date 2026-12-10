import {
  type BusinessUnitId,
  type LegalEntityId,
  type RatePlanId,
  type RoomId,
  type RoomTypeId,
  type TaxClassId,
  createModuleRegistry,
  isOk,
  money,
  parseBasisPoints,
  parseOib,
  runWithTenantContext,
} from '@bi/core';
import type { Database } from '@bi/db';
import {
  createLegalEntity,
  createTaxClass,
  financialModule,
  legalEntityLookup,
  taxClassLookup,
} from '@bi/financial';
import {
  INDUSTRIES,
  type Preset,
  businessUnitLookup,
  createBusinessUnit,
  orgModule,
} from '@bi/org';
import {
  type AccommodationDeps,
  accommodationModule,
  createRatePlan,
  createRoom,
  createRoomType,
  setBillSettings,
} from '../../src/index.js';
import { ACC_TENANT_A, ACC_TENANT_B, ACC_USER_A, ACC_USER_B } from './test-tenants.js';

/**
 * Fixtures for the accommodation integration tests: `financial` and
 * `org` wired in the way the composition root wires them, and a small
 * hotel built through the services. That is why both are
 * devDependencies of this package while its production code imports
 * only `@bi/org-api`.
 */

export const OIB_COMPANY = '18683136487';
export const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

export type As = <T>(fn: () => Promise<T>) => Promise<T>;
export const asA: As = (fn) =>
  runWithTenantContext({ tenantId: ACC_TENANT_A, userId: ACC_USER_A, roles: [] }, fn);
export const asB: As = (fn) =>
  runWithTenantContext({ tenantId: ACC_TENANT_B, userId: ACC_USER_B, roles: [] }, fn);

const registry = createModuleRegistry([financialModule, orgModule, accommodationModule]);
// The services under test never look at a unit's module switches (the
// API guard does), so every industry gets an empty preset here.
const presets: readonly Preset[] = INDUSTRIES.map((key) => ({ key, name: key, modules: [] }));

/** A clock the test moves by hand. Every service under test reads this one. */
export type TestClock = { now: Date; read: () => Date };
export function testClock(start: string): TestClock {
  const clock: TestClock = { now: new Date(start), read: () => clock.now };
  return clock;
}

export function accommodationDeps(clock: TestClock): AccommodationDeps {
  return { clock: clock.read, businessUnits: businessUnitLookup, taxClasses: taxClassLookup };
}

export function must<T, E>(
  what: string,
  r: { kind: 'ok'; value: T } | { kind: 'err'; error: E },
): T {
  if (r.kind !== 'ok') throw new Error(`fixture ${what}: ${JSON.stringify(r.error)}`);
  return r.value;
}

/** A calendar date as the module holds them: UTC midnight. */
export const day = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);

export async function businessUnit(
  db: Database,
  as: As,
  legalEntityId: LegalEntityId,
  name: string,
): Promise<BusinessUnitId> {
  const created = await as(() =>
    createBusinessUnit(
      db,
      { legalEntities: legalEntityLookup, modules: registry, presets },
      { legalEntityId, name, industry: 'hotel' },
    ),
  );
  return must(`business unit ${name}`, created).id;
}

/**
 * One company with one small hotel in Zagreb's time zone:
 *
 *   Double   sleeps 2   118.00 a night   rooms 101, 102
 *   Family   sleeps 4   198.00 a night   room 201
 *
 *   Flexible rate        the room type's price
 *   Non-refundable       12 % less
 *   Half board           22 % more
 */
export type Hotel = {
  company: LegalEntityId;
  hotel: BusinessUnitId;
  double: RoomTypeId;
  family: RoomTypeId;
  room101: RoomId;
  room102: RoomId;
  room201: RoomId;
  flexible: RatePlanId;
  nonRefundable: RatePlanId;
  halfBoard: RatePlanId;
};

export async function hotel(db: Database, clock: TestClock): Promise<Hotel> {
  const deps = accommodationDeps(clock);
  const company = must(
    'legal entity',
    await asA(() =>
      createLegalEntity(db, { name: 'Hoteli d.o.o.', oib: must('OIB', parseOib(OIB_COMPANY)) }),
    ),
  ).id;
  const unit = await businessUnit(db, asA, company, 'Hotel Dunav');

  const type = async (name: string, capacity: number, cents: bigint) =>
    must(
      `room type ${name}`,
      await asA(() =>
        createRoomType(db, deps, {
          businessUnitId: unit,
          name,
          capacity,
          rate: money(cents, 'EUR'),
        }),
      ),
    ).id;
  const double = await type('Double', 2, 11800n);
  const family = await type('Family', 4, 19800n);

  const room = async (roomTypeId: RoomTypeId, number: string, floor: number) =>
    must(
      `room ${number}`,
      await asA(() => createRoom(db, deps, { businessUnitId: unit, roomTypeId, number, floor })),
    ).id;
  const room101 = await room(double, '101', 1);
  const room102 = await room(double, '102', 1);
  const room201 = await room(family, '201', 2);

  const plan = async (name: string, adjustmentBp: number) =>
    must(
      `rate plan ${name}`,
      await asA(() => createRatePlan(db, deps, { businessUnitId: unit, name, adjustmentBp })),
    ).id;
  const flexible = await plan('Flexible rate', 0);
  const nonRefundable = await plan('Non-refundable', -1200);
  const halfBoard = await plan('Half board', 2200);

  return {
    company,
    hotel: unit,
    double,
    family,
    room101,
    room102,
    room201,
    flexible,
    nonRefundable,
    halfBoard,
  };
}

const bp = (n: number) => {
  const parsed = parseBasisPoints(n);
  if (!isOk(parsed)) throw new Error(`fixture: ${n} is not a rate in basis points`);
  return parsed.value;
};

/** A tax class of a company, with invented rates. */
export async function taxClass(
  db: Database,
  legalEntityId: LegalEntityId,
  name: string,
  vat: number,
  consumptionTax = 0,
): Promise<TaxClassId> {
  return must(
    `tax class ${name}`,
    await asA(() =>
      createTaxClass(db, {
        legalEntityId,
        name,
        vatRateBp: bp(vat),
        consumptionTaxRateBp: bp(consumptionTax),
      }),
    ),
  ).id;
}

/**
 * What the hotel's bills are worked out from:
 *
 *   Accommodation   13 %                    a room night
 *   Drinks          25 % and 3 %            minibar, bar
 *   Services        25 %                    laundry, other
 *   (restaurant has no tax class: it cannot be charged)
 *
 *   Tourist tax     2.00 a person a night from April to September, 1.33 otherwise
 */
export type BillSetup = { accommodation: TaxClassId; drinks: TaxClassId; services: TaxClassId };

export async function billSetup(db: Database, clock: TestClock, h: Hotel): Promise<BillSetup> {
  const accommodation = await taxClass(db, h.company, 'Accommodation', 1300);
  const drinks = await taxClass(db, h.company, 'Drinks', 2500, 300);
  const services = await taxClass(db, h.company, 'Services', 2500);
  must(
    'bill settings',
    await asA(() =>
      setBillSettings(db, accommodationDeps(clock), {
        businessUnitId: h.hotel,
        roomTaxClassId: accommodation,
        departmentTaxClasses: { minibar: drinks, bar: drinks, laundry: services, other: services },
        touristTaxSummer: money(200n, 'EUR'),
        touristTaxWinter: money(133n, 'EUR'),
      }),
    ),
  );
  return { accommodation, drinks, services };
}
