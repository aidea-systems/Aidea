import { randomUUID } from 'node:crypto';
import {
  type Money,
  type RoomReservationId,
  type StayChargeId,
  type TaxClassId,
  isOk,
  money,
  parseBasisPoints,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { deactivateTaxClass, updateTaxClass } from '@bi/financial';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type BillNumber,
  type ChargeDepartment,
  type CreateReservationInput,
  addStayCharge,
  addStayGuest,
  checkInGuest,
  checkOutGuest,
  createReservation,
  getBillSettings,
  moveBillLines,
  readGuestBill,
  removeStayCharge,
  setBillSettings,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type BillSetup,
  type Hotel,
  type TestClock,
  UNKNOWN_ID,
  accommodationDeps,
  asA,
  asB,
  billSetup,
  day,
  hotel,
  must,
  taxClass,
  testClock,
} from './helpers/hotel.js';
import {
  ACC_USER_A,
  cleanupAccommodationTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/**
 * The guest's bill: what a stay owes (docs/modules/accommodation.md,
 * "The guest's bill"; ADR 0025). Against a real database. The
 * arithmetic itself is tested in src/domain/guest-bill.test.ts.
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let h: Hotel;
let classes: BillSetup;

beforeAll(async () => {
  const clients = getTestDbClients();
  userDb = clients.userDb;
  superuserDb = clients.superuserDb;
  await ensureTestTenants(clients.serviceDb);
});

beforeEach(async () => {
  await cleanupAccommodationTestData(superuserDb);
  // Ten in the morning in Zagreb on 10 December 2026.
  clock = testClock('2026-12-10T09:00:00Z');
  h = await hotel(userDb, clock);
  classes = await billSetup(userDb, clock, h);
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = () => accommodationDeps(clock);
const eur = (cents: bigint): Money => money(cents, 'EUR');
const at = (iso: string) => {
  clock.now = new Date(iso);
};

/** Two adults in a double at 118.00 a night from today to the 13th, unless said otherwise. */
async function booked(guestName: string, overrides: Partial<CreateReservationInput> = {}) {
  const made = await asA(() =>
    createReservation(userDb, deps(), {
      businessUnitId: h.hotel,
      clientRequestId: randomUUID(),
      guestName,
      adults: 2,
      roomTypeId: h.double,
      arrival: day('2026-12-10'),
      departure: day('2026-12-13'),
      ratePlanId: h.flexible,
      ...overrides,
    }),
  );
  return must(`reservation for ${guestName}`, made).reservation;
}
async function inHouse(guestName: string, overrides: Partial<CreateReservationInput> = {}) {
  const reservation = await booked(guestName, overrides);
  must(
    'check-in',
    await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: reservation.id })),
  );
  return reservation;
}
/** Nothing is paid in this file (see paying.integration.test.ts): the guest leaves with the bill open. */
const checkOut = (id: RoomReservationId) =>
  asA(() =>
    checkOutGuest(userDb, deps(), {
      businessUnitId: h.hotel,
      id,
      unpaidReason: 'The company pays by transfer',
    }),
  );

const readBill = (id: RoomReservationId) =>
  asA(() => withTenantTx(userDb, (tx) => readGuestBill(tx, deps(), h.hotel, id)));
const billOf = async (id: RoomReservationId) => must('bill', await readBill(id)).bill;
const charge = (
  reservationId: RoomReservationId,
  department: ChargeDepartment,
  cents: bigint,
  options: { bill?: BillNumber; clientRequestId?: string; description?: string } = {},
) =>
  asA(() =>
    addStayCharge(userDb, deps(), {
      businessUnitId: h.hotel,
      reservationId,
      department,
      description: options.description ?? `A ${department} charge`,
      amount: cents,
      clientRequestId: options.clientRequestId ?? randomUUID(),
      ...(options.bill === undefined ? {} : { bill: options.bill }),
    }),
  );
/** Adds a charge and returns its id. */
async function charged(
  reservationId: RoomReservationId,
  department: ChargeDepartment,
  cents: bigint,
  options: { bill?: BillNumber } = {},
): Promise<StayChargeId> {
  const done = must('charge', await charge(reservationId, department, cents, options));
  const line = done.bill.lines.filter((l) => l.kind === 'charge').at(-1);
  if (!line?.chargeId) throw new Error('the charge is not on the bill');
  return line.chargeId;
}
const remove = (
  reservationId: RoomReservationId,
  chargeId: StayChargeId,
  reason = 'Entered twice',
) =>
  asA(() =>
    removeStayCharge(userDb, deps(), { businessUnitId: h.hotel, reservationId, chargeId, reason }),
  );
const move = (reservationId: RoomReservationId, lines: string[], bill: BillNumber) =>
  asA(() => moveBillLines(userDb, deps(), { businessUnitId: h.hotel, reservationId, lines, bill }));
const kindOf = <E extends { kind: string }>(r: { kind: 'ok' } | { kind: 'err'; error: E }) =>
  r.kind === 'ok' ? 'ok' : r.error.kind;
const cents = (amount: Money) => amount.amount;
/** How many people pay a tourist tax line, at any amount; `null` for any other line. */
const payers = (line: { touristTax: { parts: readonly { persons: number }[] } | null }) =>
  line.touristTax === null
    ? null
    : line.touristTax.parts.reduce((sum, part) => sum + part.persons, 0);

describe('a stay’s bill', () => {
  it('is empty until the guest comes, then grows a night and its tourist tax at a time', async () => {
    const ana = await booked('Ana Anić');
    const before = must('bill', await readBill(ana.id));
    expect(before.today).toEqual(day('2026-12-10'));
    expect(before.reservation.reservation.guestName).toBe('Ana Anić');
    expect(before.bill).toMatchObject({ currency: 'EUR', nights: 0, lines: [], total: eur(0n) });
    // Which departments can be charged is the settings' business: restaurant has no tax class.
    expect(before.chargeableDepartments).toEqual(['minibar', 'bar', 'laundry', 'other']);

    must(
      'check-in',
      await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: ana.id })),
    );
    const firstNight = await billOf(ana.id);
    expect(
      firstNight.lines.map((l) => [l.key, l.department, cents(l.amount), payers(l), l.bill]),
    ).toEqual([
      ['night:2026-12-10', 'room', 11800n, null, 1],
      // Two adults at the winter amount, 1.33.
      ['tourist-tax:2026-12-10', 'tourist-tax', 266n, 2, 1],
    ]);
    expect(firstNight.bills).toEqual([
      {
        bill: 1,
        total: eur(12066n),
        touristTax: eur(266n),
        // 118.00 with 13 % VAT in it: 104.42 and 13.58.
        taxes: [
          {
            vatRateBp: 1300,
            consumptionTaxRateBp: 0,
            gross: eur(11800n),
            net: eur(10442n),
            vat: eur(1358n),
            consumptionTax: eur(0n),
          },
        ],
      },
    ]);

    // Half past midnight in Zagreb on the 12th: the third night has begun.
    at('2026-12-11T23:30:00Z');
    expect((await billOf(ana.id)).nights).toBe(3);
  });

  it('charges a guest who leaves early for the nights stayed, and one who overstays for every night slept', async () => {
    const early = await inHouse('Rano');
    const stays = await inHouse('Ostaje', { departure: day('2026-12-11') });

    // The morning of the departure booked: the one night slept, and not tonight.
    at('2026-12-11T08:00:00Z');
    const nightsOf = async (id: RoomReservationId) =>
      (await billOf(id)).lines.filter((l) => l.kind === 'night').map((l) => l.key);
    expect(await nightsOf(stays.id)).toEqual(['night:2026-12-10']);
    // The other guest is booked for tonight too.
    expect(await nightsOf(early.id)).toEqual(['night:2026-12-10', 'night:2026-12-11']);

    at('2026-12-12T08:00:00Z');
    // Booked to the 11th and still in the house on the 12th: the two nights slept.
    expect(await nightsOf(stays.id)).toEqual(['night:2026-12-10', 'night:2026-12-11']);

    // Booked to the 13th and gone on the 12th: two nights, and it stays two.
    must('check-out', await checkOut(early.id));
    at('2026-12-20T08:00:00Z');
    const gone = await billOf(early.id);
    expect(gone.nights).toBe(2);
    expect(cents(gone.total)).toBe(2n * (11800n + 266n));
  });

  it('takes the tourist tax of each night from its season, and none for children', async () => {
    at('2027-03-31T09:00:00Z');
    const family = await inHouse('Obitelj', {
      roomTypeId: h.family,
      adults: 2,
      children: 2,
      arrival: day('2027-03-31'),
      departure: day('2027-04-03'),
    });
    at('2027-04-01T09:00:00Z');
    const bill = await billOf(family.id);
    expect(
      bill.lines
        .filter((l) => l.kind === 'tourist-tax')
        .map((l) => [l.key, cents(l.amount), payers(l)]),
    ).toEqual([
      ['tourist-tax:2027-03-31', 266n, 2],
      // From 1 April the summer amount, 2.00 a person. The two children pay nothing.
      ['tourist-tax:2027-04-01', 400n, 2],
    ]);
  });

  it('has nothing for a stay that never was, and is not there for an unknown reservation', async () => {
    const never = await booked('Nikad');
    at('2026-12-11T09:00:00Z');
    expect((await billOf(never.id)).lines).toEqual([]);
    expect(await readBill(UNKNOWN_ID as RoomReservationId)).toEqual({
      kind: 'err',
      error: { kind: 'ReservationNotFound', id: UNKNOWN_ID },
    });
  });
});

describe('the tourist tax of the guests entered', () => {
  const person = (givenName: string, dateOfBirth: string, documentNumber: string, extra = {}) => ({
    givenName,
    surname: 'Horvat',
    sex: 'female' as const,
    dateOfBirth: day(dateOfBirth),
    countryOfBirth: 'HRV',
    cityOfBirth: 'Osijek',
    citizenship: 'HRV',
    countryOfResidence: 'AUT',
    cityOfResidence: 'Wien',
    residenceAddress: null,
    documentType: 'passport' as const,
    documentNumber,
    taxExemption: null,
    ...extra,
  });
  const enter = (reservationId: Parameters<typeof billOf>[0], guest: ReturnType<typeof person>) =>
    asA(() =>
      addStayGuest(userDb, deps(), { businessUnitId: h.hotel, reservationId, particulars: guest }),
    );

  it('follows the people entered: a teenager pays half, a child and an exempt guest nothing', async () => {
    const family = await inHouse('Obitelj Horvat', {
      roomTypeId: h.family,
      adults: 2,
      children: 2,
    });
    const tax = async () => cents((await billOf(family.id)).touristTax);
    // Nobody entered: the two booked adults pay, 1.33 each.
    expect(await tax()).toBe(266n);

    must('mother', await enter(family.id, person('Ana', '1985-01-01', 'P1')));
    // One adult entered, the other still counted.
    expect(await tax()).toBe(266n);
    must('son', await enter(family.id, person('Ivo', '2011-06-01', 'P2')));
    must('daughter', await enter(family.id, person('Eva', '2019-06-01', 'P3')));
    // The second booked adult turned out to be fifteen: 1.33 and 0.67.
    expect(await tax()).toBe(200n);
    must(
      'grandmother',
      await enter(family.id, person('Mira', '1950-01-01', 'P4', { taxExemption: 'disability' })),
    );
    expect(await tax()).toBe(200n);

    const [line] = (await billOf(family.id)).lines.filter((l) => l.kind === 'tourist-tax');
    expect(line?.touristTax).toEqual({
      parts: [
        { unitAmount: eur(133n), persons: 1, reduced: false },
        { unitAmount: eur(67n), persons: 1, reduced: true },
      ],
      exempt: [
        { basis: 'child-under-12', persons: 1 },
        { basis: 'disability', persons: 1 },
      ],
    });
  });
});

describe('a charge added by hand', () => {
  it('goes on the bill under its department, with VAT in it, dated today', async () => {
    const ana = await inHouse('Ana Anić');
    at('2026-12-11T20:00:00Z');
    const done = must(
      'charge',
      await charge(ana.id, 'minibar', 1000n, { description: 'Two beers' }),
    );

    expect(done.repeated).toBe(false);
    const line = done.bill.lines.find((l) => l.kind === 'charge');
    expect(line).toMatchObject({
      kind: 'charge',
      date: day('2026-12-11'),
      department: 'minibar',
      description: 'Two beers',
      amount: eur(1000n),
      bill: 1,
      removed: false,
    });
    expect(line?.key).toBe(`charge:${line?.chargeId}`);
    // 10.00 of drinks at 25 % and 3 %: of 128 parts, 25 are VAT (1.95) and 3 consumption tax (0.23).
    expect(done.bill.bills[0]?.taxes.find((t) => t.consumptionTaxRateBp === 300)).toMatchObject({
      gross: eur(1000n),
      net: eur(782n),
      vat: eur(195n),
      consumptionTax: eur(23n),
    });
    expect(done.bill.byDepartment.map((row) => row.department)).toEqual([
      'room',
      'minibar',
      'tourist-tax',
    ]);
  });

  it('is added once however often the request is sent', async () => {
    const ana = await inHouse('Ana Anić');
    const other = await inHouse('Drugi', { roomId: h.room102 });
    const clientRequestId = randomUUID();

    must('first', await charge(ana.id, 'bar', 450n, { clientRequestId }));
    const again = must('again', await charge(ana.id, 'bar', 450n, { clientRequestId }));
    expect(again.repeated).toBe(true);
    expect(again.bill.lines.filter((l) => l.kind === 'charge')).toHaveLength(1);

    // Two taps at once are one charge too.
    const twice = randomUUID();
    const both = await Promise.all([
      charge(ana.id, 'bar', 300n, { clientRequestId: twice }),
      charge(ana.id, 'bar', 300n, { clientRequestId: twice }),
    ]);
    expect(both.map((r) => isOk(r) && r.value.repeated).sort()).toEqual([false, true]);
    expect((await billOf(ana.id)).lines.filter((l) => l.kind === 'charge')).toHaveLength(2);

    // The same id on another stay is not a repeat: nothing is added, and it says so.
    expect(await charge(other.id, 'bar', 450n, { clientRequestId })).toEqual({
      kind: 'err',
      error: { kind: 'ClientRequestIdAlreadyUsed', clientRequestId },
    });
    expect((await billOf(other.id)).lines.filter((l) => l.kind === 'charge')).toEqual([]);
  });

  it('is refused before the guest has come, when the department has no tax class, or when the amount is nothing', async () => {
    const waiting = await booked('Čeka', { roomId: h.room102 });
    expect(await charge(waiting.id, 'minibar', 1000n)).toEqual({
      kind: 'err',
      error: {
        kind: 'ChargeNotAllowed',
        id: waiting.id,
        status: 'confirmed' === waiting.status ? 'confirmed' : 'booked',
      },
    });

    const ana = await inHouse('Ana Anić');
    expect(await charge(ana.id, 'restaurant', 1000n)).toEqual({
      kind: 'err',
      error: { kind: 'DepartmentNotSetUp', department: 'restaurant' },
    });
    expect(kindOf(await charge(ana.id, 'minibar', 0n))).toBe('InvalidAmount');
    expect(kindOf(await charge(ana.id, 'minibar', -500n))).toBe('InvalidAmount');
    expect(kindOf(await charge(UNKNOWN_ID as RoomReservationId, 'minibar', 500n))).toBe(
      'ReservationNotFound',
    );

    // After check-out a charge can still be added, while the bill has no invoice
    // (see cancelling.integration.test.ts): what was found in the minibar afterwards.
    must('check-out', await checkOut(ana.id));
    expect(kindOf(await charge(ana.id, 'minibar', 500n))).toBe('ok');
    expect(
      (await billOf(ana.id)).lines.filter((l) => l.kind === 'charge').map((l) => cents(l.amount)),
    ).toEqual([500n]);
  });

  it('is taken off by a second line with a reason, once, and stays on the bill', async () => {
    const ana = await inHouse('Ana Anić');
    const wrong = await charged(ana.id, 'minibar', 1000n);
    await charged(ana.id, 'laundry', 1500n);
    const before = cents((await billOf(ana.id)).total);

    at('2026-12-11T09:00:00Z');
    const done = must('removal', await remove(ana.id, wrong, 'Entered on the wrong room'));
    const byHand = done.bill.lines.filter((l) => l.kind !== 'night' && l.kind !== 'tourist-tax');
    expect(byHand.map((l) => [l.kind, l.department, cents(l.amount), l.removed, l.reason])).toEqual(
      [
        ['charge', 'minibar', 1000n, true, null],
        ['charge', 'laundry', 1500n, false, null],
        ['removal', 'minibar', -1000n, false, 'Entered on the wrong room'],
      ],
    );
    const removal = byHand[2];
    expect(removal).toMatchObject({ removesChargeId: wrong, date: day('2026-12-11') });
    // One more night has begun by now; the minibar is gone from the total.
    expect(cents(done.bill.total)).toBe(before + 11800n + 266n - 1000n);

    expect(await remove(ana.id, wrong)).toEqual({
      kind: 'err',
      error: { kind: 'ChargeAlreadyRemoved', id: wrong },
    });
    if (!removal?.chargeId) throw new Error('no removal');
    expect(await remove(ana.id, removal.chargeId)).toEqual({
      kind: 'err',
      error: { kind: 'NotACharge', id: removal.chargeId },
    });
    expect(kindOf(await remove(ana.id, UNKNOWN_ID as StayChargeId))).toBe('StayChargeNotFound');

    // Still possible after the guest has left; two at once take it off once.
    must('check-out', await checkOut(ana.id));
    const laundry = done.bill.lines.find((l) => l.department === 'laundry')?.chargeId;
    if (!laundry) throw new Error('no laundry');
    const both = await Promise.all([remove(ana.id, laundry), remove(ana.id, laundry)]);
    expect(both.map(kindOf).sort()).toEqual(['ChargeAlreadyRemoved', 'ok']);
  });
});

describe('a bill split in two', () => {
  it('moves lines to the second bill and back, each bill with its own figures', async () => {
    const ana = await inHouse('Ana Anić');
    const minibar = await charged(ana.id, 'minibar', 1000n);
    const direct = await charged(ana.id, 'laundry', 1500n, { bill: 2 });

    // A charge can be put on the second bill as it is added.
    const afterCharge = await billOf(ana.id);
    expect(afterCharge.bills.map((part) => [part.bill, cents(part.total)])).toEqual([
      [1, 11800n + 266n + 1000n],
      [2, 1500n],
    ]);

    // The company pays the room; the guest pays the rest.
    const split = must(
      'split',
      await move(ana.id, ['night:2026-12-10', `charge:${minibar}`, `charge:${minibar}`], 2),
    );
    expect(
      split.bill.bills.map((part) => [part.bill, cents(part.total), cents(part.touristTax)]),
    ).toEqual([
      [1, 266n, 266n],
      [2, 11800n + 1000n + 1500n, 0n],
    ]);
    expect(
      split.bill.bills[1]?.taxes.map((t) => [t.vatRateBp, t.consumptionTaxRateBp, cents(t.gross)]),
    ).toEqual([
      [1300, 0, 11800n],
      [2500, 0, 1500n],
      [2500, 300, 1000n],
    ]);
    expect(cents(split.bill.total)).toBe(11800n + 266n + 1000n + 1500n);

    // A charge taken off takes its removal with it, wherever it is.
    const removed = must('removal', await remove(ana.id, minibar));
    expect(removed.bill.lines.find((l) => l.kind === 'removal')?.bill).toBe(2);

    // Everything back on the first: one bill again.
    const whole = must(
      'back',
      await move(ana.id, ['night:2026-12-10', `charge:${minibar}`, `charge:${direct}`], 1),
    );
    expect(whole.bill.bills).toHaveLength(1);
  });

  it('moves all the lines named or none, and never a removal by itself', async () => {
    const ana = await inHouse('Ana Anić');
    const minibar = await charged(ana.id, 'minibar', 1000n);
    const removal = must('removal', await remove(ana.id, minibar)).bill.lines.find(
      (l) => l.kind === 'removal',
    );

    expect(await move(ana.id, ['night:2026-12-10', 'night:2026-12-25'], 2)).toEqual({
      kind: 'err',
      error: { kind: 'UnknownBillLine', key: 'night:2026-12-25' },
    });
    expect((await billOf(ana.id)).bills).toHaveLength(1);
    expect(kindOf(await move(ana.id, [removal?.key ?? ''], 2))).toBe('UnknownBillLine');

    const cancelled = await booked('Otkazano', { roomId: h.room102 });
    expect(kindOf(await move(cancelled.id, ['night:2026-12-10'], 2))).toBe('UnknownBillLine');
  });
});

describe('a venue’s bill settings', () => {
  it('are written whole, and a venue without them has no bill to show', async () => {
    const ana = await inHouse('Ana Anić');
    const settings = await asA(() => withTenantTx(userDb, (tx) => getBillSettings(tx, h.hotel)));
    expect(settings).toMatchObject({
      businessUnitId: h.hotel,
      legalEntityId: h.company,
      roomTaxClassId: classes.accommodation,
      departmentTaxClasses: {
        minibar: classes.drinks,
        restaurant: null,
        bar: classes.drinks,
        laundry: classes.services,
        other: classes.services,
      },
      touristTaxSummer: eur(200n),
      touristTaxWinter: eur(133n),
    });

    // In another currency than the room's price, they cannot be added up.
    must(
      'dollars',
      await asA(() =>
        setBillSettings(userDb, deps(), {
          businessUnitId: h.hotel,
          roomTaxClassId: classes.accommodation,
          touristTaxSummer: money(200n, 'USD'),
          touristTaxWinter: money(133n, 'USD'),
        }),
      ),
    );
    expect(await readBill(ana.id)).toEqual({
      kind: 'err',
      error: { kind: 'BillNotSetUp', businessUnitId: h.hotel, reason: 'other_currency' },
    });

    await superuserDb.execute(
      sql`delete from app.accommodation_bill_settings where business_unit_id = ${h.hotel}`,
    );
    expect(await readBill(ana.id)).toEqual({
      kind: 'err',
      error: { kind: 'BillNotSetUp', businessUnitId: h.hotel, reason: 'no_settings' },
    });
    expect(kindOf(await charge(ana.id, 'minibar', 500n))).toBe('BillNotSetUp');
  });

  it('take only active tax classes of the venue’s own company, and no negative tax', async () => {
    const set = (overrides: Partial<Parameters<typeof setBillSettings>[2]>) =>
      asA(() =>
        setBillSettings(userDb, deps(), {
          businessUnitId: h.hotel,
          roomTaxClassId: classes.accommodation,
          touristTaxSummer: eur(200n),
          touristTaxWinter: eur(133n),
          ...overrides,
        }),
      );

    const elsewhere = await hotelOfAnotherCompany();
    expect(await set({ roomTaxClassId: elsewhere })).toEqual({
      kind: 'err',
      error: { kind: 'TaxClassNotFound', id: elsewhere },
    });
    expect(kindOf(await set({ departmentTaxClasses: { bar: UNKNOWN_ID as TaxClassId } }))).toBe(
      'TaxClassNotFound',
    );
    must('deactivate', await asA(() => deactivateTaxClass(userDb, classes.services)));
    expect(await set({ departmentTaxClasses: { laundry: classes.services } })).toEqual({
      kind: 'err',
      error: { kind: 'TaxClassInactive', id: classes.services },
    });
    expect(kindOf(await set({ touristTaxWinter: eur(-1n) }))).toBe('InvalidTouristTax');
    expect(kindOf(await set({ touristTaxWinter: money(133n, 'USD') }))).toBe('InvalidTouristTax');

    // Nothing of that was written.
    const kept = await asA(() => withTenantTx(userDb, (tx) => getBillSettings(tx, h.hotel)));
    expect(kept?.departmentTaxClasses.minibar).toBe(classes.drinks);
  });

  it('change which class a new charge gets, not one that is on a bill; a class’s rates are read as they stand', async () => {
    const ana = await inHouse('Ana Anić');
    await charged(ana.id, 'minibar', 1000n);

    // The minibar moves to another class: the charge that is there keeps its own.
    must(
      'settings',
      await asA(() =>
        setBillSettings(userDb, deps(), {
          businessUnitId: h.hotel,
          roomTaxClassId: classes.accommodation,
          departmentTaxClasses: { minibar: classes.services },
          touristTaxSummer: eur(200n),
          touristTaxWinter: eur(0n),
        }),
      ),
    );
    await charged(ana.id, 'minibar', 600n);
    const bill = await billOf(ana.id);
    expect(
      bill.bills[0]?.taxes.map((t) => [t.vatRateBp, t.consumptionTaxRateBp, cents(t.gross)]),
    ).toEqual([
      [1300, 0, 11800n],
      [2500, 0, 600n],
      [2500, 300, 1000n],
    ]);
    // The winter amount is nothing now, so no tourist tax is on the bill.
    expect(cents(bill.touristTax)).toBe(0n);

    // The rate of a class changes: the bill is worked out with the rate of today.
    const five = parseBasisPoints(500);
    if (!isOk(five)) throw new Error('500 is a rate');
    must(
      'rate',
      await asA(() => updateTaxClass(userDb, classes.accommodation, { vatRateBp: five.value })),
    );
    expect((await billOf(ana.id)).bills[0]?.taxes[0]).toMatchObject({
      vatRateBp: 500,
      gross: eur(11800n),
    });
  });

  /** A tax class of a second company of the same tenant. */
  async function hotelOfAnotherCompany(): Promise<TaxClassId> {
    const { createLegalEntity } = await import('@bi/financial');
    const { parseOib } = await import('@bi/core');
    const other = must(
      'second company',
      await asA(() =>
        createLegalEntity(userDb, {
          name: 'Drugi d.o.o.',
          oib: must('OIB', parseOib('69435151530')),
        }),
      ),
    ).id;
    return taxClass(userDb, other, 'Accommodation', 1300);
  }
});

describe('what the database itself keeps', () => {
  const raw = (statement: ReturnType<typeof sql>) =>
    asA(() => withTenantTx(userDb, (tx) => tx.execute(statement)));
  const refusal = async (attempt: Promise<unknown>): Promise<string> => {
    try {
      await attempt;
      return 'allowed';
    } catch (e: unknown) {
      const r = e as { constraint_name?: unknown; code?: unknown };
      return typeof r.constraint_name === 'string' ? r.constraint_name : String(r.code);
    }
  };

  it('lets nobody change or delete a charge', async () => {
    const ana = await inHouse('Ana Anić');
    const id = await charged(ana.id, 'minibar', 1000n);
    expect(await refusal(raw(sql`update app.stay_charges set amount = 1 where id = ${id}`))).toBe(
      '42501',
    );
    expect(await refusal(raw(sql`delete from app.stay_charges where id = ${id}`))).toBe('42501');
    expect(
      await refusal(raw(sql`delete from app.stay_bill_lines where reservation_id = ${ana.id}`)),
    ).toBe('42501');
  });

  it('takes a removal only as the exact opposite of a charge, once', async () => {
    const ana = await inHouse('Ana Anić');
    const other = await inHouse('Drugi', { roomId: h.room102 });
    const id = await charged(ana.id, 'minibar', 1000n);
    const insert = (values: {
      reservation: RoomReservationId;
      amount: number;
      description?: string;
    }) =>
      raw(sql`
        insert into app.stay_charges
          (tenant_id, business_unit_id, reservation_id, department, description, tax_class_id,
           amount, currency, charged_on, removes_charge_id, reason, created_by)
        select tenant_id, business_unit_id, ${values.reservation}, department,
               ${values.description ?? 'A minibar charge'}, tax_class_id,
               ${values.amount}, currency, charged_on, id, 'A reason', ${ACC_USER_A}
        from app.stay_charges where id = ${id}`);

    // Half of it; under another name; onto another stay's bill.
    expect(await refusal(insert({ reservation: ana.id, amount: -500 }))).toBe(
      'stay_charges_consistency_check',
    );
    expect(
      await refusal(insert({ reservation: ana.id, amount: -1000, description: 'Something else' })),
    ).toBe('stay_charges_consistency_check');
    expect(await refusal(insert({ reservation: other.id, amount: -1000 }))).toBe(
      'stay_charges_removes_in_reservation_fk',
    );
    // A removal that is not negative: the trigger sees it first, as not the opposite.
    expect(await refusal(insert({ reservation: ana.id, amount: 1000 }))).toBe(
      'stay_charges_consistency_check',
    );
    // A charge that is negative, with nothing it removes.
    expect(
      await refusal(
        raw(sql`
          insert into app.stay_charges
            (tenant_id, business_unit_id, reservation_id, department, description, tax_class_id,
             amount, currency, charged_on, client_request_id, created_by)
          select tenant_id, business_unit_id, reservation_id, department, description, tax_class_id,
                 -500, currency, charged_on, gen_random_uuid(), ${ACC_USER_A}
          from app.stay_charges where id = ${id}`),
      ),
    ).toBe('stay_charges_kind_consistency_check');

    expect(await refusal(insert({ reservation: ana.id, amount: -1000 }))).toBe('allowed');
    expect(await refusal(insert({ reservation: ana.id, amount: -1000 }))).toBe(
      'stay_charges_removes_unique',
    );
  });

  it('names a moved line only by a key it knows', async () => {
    const ana = await inHouse('Ana Anić');
    const line = (key: string, bill: number) =>
      raw(sql`
        insert into app.stay_bill_lines (tenant_id, business_unit_id, reservation_id, line_key, bill)
        select tenant_id, business_unit_id, id, ${key}, ${bill} from app.room_reservations where id = ${ana.id}`);
    expect(await refusal(line('room:2026-12-10', 2))).toBe('stay_bill_lines_key_check');
    expect(await refusal(line('night:2026-12-10', 3))).toBe('stay_bill_lines_bill_check');
    expect(await refusal(line('night:2026-12-10', 2))).toBe('allowed');
  });

  it('shows another tenant none of it', async () => {
    const ana = await inHouse('Ana Anić');
    const minibar = await charged(ana.id, 'minibar', 1000n);
    must('split', await move(ana.id, [`charge:${minibar}`], 2));

    for (const table of ['accommodation_bill_settings', 'stay_charges', 'stay_bill_lines']) {
      const mine = await raw(sql.raw(`select count(*)::int as n from app.${table}`));
      const theirs = await asB(() =>
        withTenantTx(userDb, (tx) =>
          tx.execute(sql.raw(`select count(*)::int as n from app.${table}`)),
        ),
      );
      expect([table, (mine[0] as { n: number }).n > 0, (theirs[0] as { n: number }).n]).toEqual([
        table,
        true,
        0,
      ]);
    }
    const asOther = await asB(() =>
      withTenantTx(userDb, (tx) => readGuestBill(tx, deps(), h.hotel, ana.id)),
    );
    expect(kindOf(asOther)).toBe('BusinessUnitNotFound');
  });
});
