import { articleLookup, catalogModule } from '@bi/catalog';
import {
  type AccountId,
  type BusinessUnitId,
  type CashRegisterId,
  type LegalEntityId,
  type RatePlanId,
  type RoomId,
  type RoomTypeId,
  type StaffMemberId,
  type TaxClassId,
  type TillRegisterId,
  type TillShiftId,
  createModuleRegistry,
  isOk,
  money,
  parseBasisPoints,
  parseBusinessPremisesCode,
  parseCashRegisterCode,
  parseOib,
  runWithTenantContext,
} from '@bi/core';
import type { Database } from '@bi/db';
import {
  accountLookup,
  cashRegisterLookup,
  createAccount,
  createBusinessPremises,
  createCashRegister,
  createLegalEntity,
  createTaxClass,
  financialModule,
  ledgerPosting,
  legalEntityLookup,
  taxClassLookup,
} from '@bi/financial';
import {
  INDUSTRIES,
  type Preset,
  businessUnitLookup,
  createBusinessUnit,
  createStaffMember,
  orgModule,
  parsePin,
  staffDirectory,
  staffSessionLookup,
  startStaffSession,
} from '@bi/org';
import { STAFF_PERMISSIONS } from '@bi/org-api';
import {
  type FiscalizationPort,
  type TillDeps,
  attachTillRegister,
  createReceiptIssuing,
  createSimulatedFiscalization,
  openTillShift,
  setTillSettings,
  tillModule,
} from '@bi/till';
import {
  type AccommodationDeps,
  accommodationModule,
  createRatePlan,
  createRoom,
  createRoomType,
  createSimulatedGuestRegistration,
  setBillSettings,
} from '../../src/index.js';
import { ACC_TENANT_A, ACC_TENANT_B, ACC_USER_A, ACC_USER_B } from './test-tenants.js';

/**
 * Fixtures for the accommodation integration tests: `financial`,
 * `org`, `catalog` and `till` wired in the way the composition root
 * wires them, and a small hotel built through their services. That is
 * why all four are devDependencies of this package while its
 * production code imports only the `-api` packages.
 */

export const OIB_COMPANY = '18683136487';
export const OIB_RECEPTIONIST = '34567890125';
export const PIN = '4821';
export const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

export type As = <T>(fn: () => Promise<T>) => Promise<T>;
export const asA: As = (fn) =>
  runWithTenantContext({ tenantId: ACC_TENANT_A, userId: ACC_USER_A, roles: [] }, fn);
export const asB: As = (fn) =>
  runWithTenantContext({ tenantId: ACC_TENANT_B, userId: ACC_USER_B, roles: [] }, fn);

const registry = createModuleRegistry([
  financialModule,
  orgModule,
  catalogModule,
  tillModule,
  accommodationModule,
]);
// The services under test never look at a unit's module switches (the
// API guard does), so every industry gets an empty preset here.
const presets: readonly Preset[] = INDUSTRIES.map((key) => ({ key, name: key, modules: [] }));

/** A clock the test moves by hand. Every service under test reads this one. */
export type TestClock = { now: Date; read: () => Date };
export function testClock(start: string): TestClock {
  const clock: TestClock = { now: new Date(start), read: () => clock.now };
  return clock;
}

/** The till's dependencies as `apps/api` supplies them, with the test's clock. */
export function tillDeps(clock: TestClock, fiscalization?: FiscalizationPort): TillDeps {
  return {
    clock: clock.read,
    businessUnits: businessUnitLookup,
    staffSessions: staffSessionLookup,
    legalEntities: legalEntityLookup,
    accounts: accountLookup,
    cashRegisters: cashRegisterLookup,
    taxClasses: taxClassLookup,
    articles: articleLookup,
    ledger: ledgerPosting,
    fiscalization: fiscalization ?? createSimulatedFiscalization({ clock: clock.read }),
  };
}

/**
 * Accommodation's dependencies as `apps/api` supplies them: the real
 * lookups, and the till's own `ReceiptIssuing` built from the till's
 * dependencies.
 */
export function accommodationDeps(
  clock: TestClock,
  fiscalization?: FiscalizationPort,
): AccommodationDeps {
  return {
    clock: clock.read,
    businessUnits: businessUnitLookup,
    taxClasses: taxClassLookup,
    accounts: accountLookup,
    receipts: createReceiptIssuing(tillDeps(clock, fiscalization)),
    staff: staffDirectory,
    guestRegistration: createSimulatedGuestRegistration({ clock: clock.read }),
  };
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

export async function billSetup(
  db: Database,
  clock: TestClock,
  h: Hotel,
  touristTaxAccountId?: AccountId,
): Promise<BillSetup> {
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
        ...(touristTaxAccountId === undefined ? {} : { touristTaxAccountId }),
      }),
    ),
  );
  return { accommodation, drinks, services };
}

/** An account of a company's chart. */
export async function account(
  db: Database,
  legalEntityId: LegalEntityId,
  code: string,
  accountType: 'asset' | 'liability' | 'revenue' | 'expense',
): Promise<AccountId> {
  return must(
    `account ${code}`,
    await asA(() =>
      createAccount(db, { legalEntityId, code, name: `Account ${code}`, accountType }),
    ),
  ).id;
}

/** A staff member of the given units, with the fixture PIN. `oib: null` leaves it out. */
export async function staffMember(
  db: Database,
  name: string,
  oibRaw: string | null,
  businessUnitIds: readonly BusinessUnitId[],
): Promise<StaffMemberId> {
  const pin = must('PIN', parsePin(PIN));
  return must(
    `staff member ${name}`,
    await asA(() =>
      createStaffMember(db, {
        name,
        pin,
        businessUnitIds,
        // Every staff permission, as everyone held before they existed (ADR 0026).
        permissions: STAFF_PERMISSIONS,
        ...(oibRaw === null ? {} : { oib: must('OIB', parseOib(oibRaw)) }),
      }),
    ),
  ).id;
}

/** Log a staff member in at a unit and return the session token. */
export async function logIn(
  db: Database,
  clock: TestClock,
  businessUnitId: BusinessUnitId,
  staffMemberId: StaffMemberId,
): Promise<string> {
  const pin = must('PIN', parsePin(PIN));
  const started = await asA(() =>
    startStaffSession(db, { clock: clock.read }, { businessUnitId, staffMemberId, pin }),
  );
  return must('staff session', started).token;
}

/**
 * The hotel's reception, ready to take a payment: the accounts the till
 * posts to, the till's settings for the hotel, premises `POSL1` with
 * register `1` attached to the hotel, a receptionist with an OIB who is
 * logged in, and a shift she has opened on the register with 100.00 in
 * the drawer.
 *
 *   1000 cash (the register's)   1200 card receivables
 *   7500 revenue   2400 VAT   2410 consumption tax   2480 tourist tax owed
 */
export type Reception = {
  cashRegisterId: CashRegisterId;
  tillRegisterId: TillRegisterId;
  shiftId: TillShiftId;
  receptionist: StaffMemberId;
  token: string;
  accounts: {
    cash: AccountId;
    cardReceivables: AccountId;
    revenue: AccountId;
    vat: AccountId;
    consumptionTax: AccountId;
    touristTax: AccountId;
  };
};

export async function reception(db: Database, clock: TestClock, h: Hotel): Promise<Reception> {
  const deps = tillDeps(clock);
  const accounts = {
    cash: await account(db, h.company, '1000', 'asset'),
    cardReceivables: await account(db, h.company, '1200', 'asset'),
    revenue: await account(db, h.company, '7500', 'revenue'),
    vat: await account(db, h.company, '2400', 'liability'),
    consumptionTax: await account(db, h.company, '2410', 'liability'),
    touristTax: await account(db, h.company, '2480', 'liability'),
  };
  must(
    'till settings',
    await asA(() =>
      setTillSettings(db, deps, {
        businessUnitId: h.hotel,
        revenueAccountId: accounts.revenue,
        vatAccountId: accounts.vat,
        consumptionTaxAccountId: accounts.consumptionTax,
        cardReceivablesAccountId: accounts.cardReceivables,
      }),
    ),
  );
  const premisesId = must(
    'premises',
    await asA(() =>
      createBusinessPremises(db, {
        legalEntityId: h.company,
        code: must('premises code', parseBusinessPremisesCode('POSL1')),
        name: 'Hotel Dunav',
        address: { street: 'Obala 1', postalCode: '32000', city: 'Vukovar', country: 'HR' },
      }),
    ),
  ).id;
  const cashRegisterId = must(
    'cash register',
    await asA(() =>
      createCashRegister(db, {
        businessPremisesId: premisesId,
        code: must('register code', parseCashRegisterCode('1')),
        name: 'Reception',
        currency: 'EUR',
        linkedAccountId: accounts.cash,
      }),
    ),
  ).id;
  const register = must(
    'till register',
    await asA(() => attachTillRegister(db, deps, { businessUnitId: h.hotel, cashRegisterId })),
  );
  const receptionist = await staffMember(db, 'Marta', OIB_RECEPTIONIST, [h.hotel]);
  const token = await logIn(db, clock, h.hotel, receptionist);
  const shift = must(
    'till shift',
    await asA(() =>
      openTillShift(db, deps, {
        businessUnitId: h.hotel,
        staffSessionToken: token,
        tillRegisterId: register.id,
        openingFloat: 10000n,
      }),
    ),
  );
  return {
    cashRegisterId,
    tillRegisterId: register.id,
    shiftId: shift.id,
    receptionist,
    token,
    accounts,
  };
}
