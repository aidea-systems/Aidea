import { randomUUID } from 'node:crypto';
import {
  type MinibarItemId,
  type RoomId,
  type RoomReservationId,
  isOk,
  money,
  unsafeMinibarItemId,
  unsafeRoomId,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateReservationInput,
  type MinibarItem,
  changeReservationDates,
  changeReservationRoom,
  checkInGuest,
  checkOutGuest,
  createMinibarItem,
  createReservation,
  deactivateMinibarItem,
  listMinibarItems,
  payStayBill,
  reactivateMinibarItem,
  readGuestBill,
  readLastMinibarCheck,
  readMinibarRooms,
  readUnpaidStays,
  recordMinibarCheck,
  setMinibarItemTaxClass,
  setRoomHousekeepingStatus,
  updateMinibarItem,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type BillSetup,
  type Hotel,
  type Reception,
  type TestClock,
  UNKNOWN_ID,
  accommodationDeps,
  asA,
  asB,
  billSetup,
  day,
  hotel,
  logIn,
  must,
  reception,
  testClock,
} from './helpers/hotel.js';
import {
  ACC_USER_A,
  cleanupAccommodationTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/**
 * The minibar: what is offered, and what was used, on the bill of the
 * stay that used it (docs/modules/accommodation.md, "The minibar"; ADR
 * 0025). Against a real database, with the real till behind a payment.
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let h: Hotel;
let desk: Reception;
let classes: BillSetup;
let beer: MinibarItem;
let nuts: MinibarItem;

beforeAll(async () => {
  const clients = getTestDbClients();
  userDb = clients.userDb;
  superuserDb = clients.superuserDb;
  await ensureTestTenants(clients.serviceDb);
});
beforeEach(async () => {
  await cleanupAccommodationTestData(superuserDb);
  // Ten in the morning in Zagreb on Thursday 10 December 2026.
  clock = testClock('2026-12-10T09:00:00Z');
  h = await hotel(userDb, clock);
  desk = await reception(userDb, clock, h);
  classes = await billSetup(userDb, clock, h, desk.accounts.touristTax);
  beer = await item('Beer', 450n);
  nuts = await item('Nuts', 400n);
});
afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = () => accommodationDeps(clock);
const at = (iso: string) => {
  clock.now = new Date(iso);
};
const inA = <T>(fn: (tx: TenantTx) => Promise<T>) => asA(() => withTenantTx(userDb, fn));
const kindOf = <E extends { kind: string }>(r: { kind: 'ok' } | { kind: 'err'; error: E }) =>
  r.kind === 'ok' ? 'ok' : r.error.kind;
const eur = (cents: bigint) => money(cents, 'EUR');
const create = (name: string, cents: bigint) =>
  asA(() =>
    createMinibarItem(userDb, deps(), { businessUnitId: h.hotel, name, price: eur(cents) }),
  );
const item = async (name: string, cents: bigint) => must(name, await create(name, cents));

/** Two adults in room 101 from the 10th to the 12th, checked in, unless said otherwise. */
async function inHouse(guestName: string, overrides: Partial<CreateReservationInput> = {}) {
  const { reservation } = must(
    guestName,
    await asA(() =>
      createReservation(userDb, deps(), {
        businessUnitId: h.hotel,
        clientRequestId: randomUUID(),
        guestName,
        adults: 2,
        roomTypeId: h.double,
        arrival: day('2026-12-10'),
        departure: day('2026-12-12'),
        ratePlanId: h.flexible,
        ...overrides,
      }),
    ),
  );
  must(
    'check-in',
    await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: reservation.id })),
  );
  return reservation;
}
type Used = { itemId: MinibarItemId; quantity: number }[];
const record = (roomId: RoomId, used: Used, clientRequestId = randomUUID()) =>
  asA(() =>
    recordMinibarCheck(userDb, deps(), {
      businessUnitId: h.hotel,
      roomId,
      clientRequestId,
      used,
    }),
  );
const pay = async (reservationId: RoomReservationId, bill: 1 | 2 = 1, expectedTotal?: bigint) => {
  const staffSessionToken = await logIn(userDb, clock, h.hotel, desk.receptionist);
  return asA(() =>
    payStayBill(userDb, deps(), {
      businessUnitId: h.hotel,
      reservationId,
      bill,
      paymentMethod: 'card',
      tillRegisterId: desk.tillRegisterId,
      staffSessionToken,
      clientRequestId: randomUUID(),
      ...(expectedTotal === undefined ? {} : { expectedTotal }),
    }),
  );
};
const billOf = async (id: RoomReservationId) =>
  must('bill', await inA((tx) => readGuestBill(tx, deps(), h.hotel, id)));
/** The charges of a stay: which bill, what it says, cents. */
const chargesOf = async (id: RoomReservationId) =>
  (await billOf(id)).bill.lines
    .filter((line) => line.kind === 'charge')
    .map((line) => [line.bill, line.description, line.amount.amount])
    // Those of one save are of one moment; their order is not promised.
    .sort((x, y) => String(x[1]).localeCompare(String(y[1])));
const rooms = async () =>
  (await inA((tx) => readMinibarRooms(tx, deps(), h.hotel)))?.rooms.map((entry) => [
    entry.room.number,
    entry.checkedAt?.toISOString() ?? null,
  ]);
const DEPARTURE = '2026-12-12T07:30:00Z';

describe('recording what was used', () => {
  it('offers the rooms leaving today and puts each item on the bill at the list’s price', async () => {
    const ana = await inHouse('Ana Anić');
    await inHouse('Boris Babić', { roomId: h.room102, departure: day('2026-12-14') });
    expect(await rooms()).toEqual([]);

    at(DEPARTURE);
    expect(await rooms()).toEqual([['101', null]]);
    const done = must(
      'check',
      await record(h.room101, [
        { itemId: beer.id, quantity: 2 },
        { itemId: nuts.id, quantity: 1 },
      ]),
    );
    expect(done).toMatchObject({
      repeated: false,
      roomNumber: '101',
      check: { reservationId: ana.id, pieces: 3, checkedAt: clock.now, checkedBy: ACC_USER_A },
    });
    expect(await chargesOf(ana.id)).toEqual([
      [1, 'Minibar: Beer × 2', 900n],
      [1, 'Minibar: Nuts', 400n],
    ]);
    expect(await rooms()).toEqual([['101', '2026-12-12T07:30:00.000Z']]);

    // What comes to the desk: the last check, also one that found nothing.
    at('2026-12-12T08:00:00Z');
    must('nothing used', await record(h.room101, []));
    const last = await inA((tx) => readLastMinibarCheck(tx, h.hotel, ana.id));
    expect(last).toMatchObject({ offered: true, lastCheck: { pieces: 0, checkedAt: clock.now } });
    expect((await chargesOf(ana.id)).length).toBe(2);
  });

  it('charges a stay that has left: its open bill, then the second, then no more', async () => {
    const ana = await inHouse('Ana Anić');
    at(DEPARTURE);
    must('payment', await pay(ana.id));
    at('2026-12-12T09:00:00Z');
    must('late', await record(h.room101, [{ itemId: beer.id, quantity: 1 }]));
    expect(await chargesOf(ana.id)).toEqual([[2, 'Minibar: Beer', 450n]]);
    const unpaid = await inA((tx) => readUnpaidStays(tx, deps(), h.hotel));
    expect(unpaid.map((stay) => stay.reservation.reservation.id)).toEqual([ana.id]);

    must('second payment', await pay(ana.id, 2));
    expect(await record(h.room101, [{ itemId: beer.id, quantity: 1 }])).toMatchObject({
      error: { kind: 'BillAlreadyInvoiced', id: ana.id },
    });
    // That someone looked and nothing was used can still be said.
    expect(kindOf(await record(h.room101, []))).toBe('ok');

    // One that left without paying has its first bill open.
    const boris = await inHouse('Boris Babić', {
      roomId: h.room102,
      arrival: day('2026-12-12'),
      departure: day('2026-12-13'),
    });
    must(
      'leaves unpaid',
      await asA(() =>
        checkOutGuest(userDb, deps(), {
          businessUnitId: h.hotel,
          id: boris.id,
          unpaidReason: 'Company',
        }),
      ),
    );
    must('late', await record(h.room102, [{ itemId: nuts.id, quantity: 1 }]));
    expect(await chargesOf(boris.id)).toEqual([[1, 'Minibar: Nuts', 400n]]);
  });

  it('never charges a guest who stays on, the room’s next guest, or a stay long gone', async () => {
    const ana = await inHouse('Ana Anić');
    const beerOnce: Used = [{ itemId: beer.id, quantity: 1 }];
    expect(await record(h.room101, beerOnce)).toEqual({
      kind: 'err',
      error: { kind: 'NoStayForMinibar', roomId: h.room101, roomNumber: '101' },
    });
    // Nobody was ever in 102.
    expect(kindOf(await record(h.room102, beerOnce))).toBe('NoStayForMinibar');

    at(DEPARTURE);
    must('payment', await pay(ana.id));
    must(
      'clean',
      await asA(() =>
        setRoomHousekeepingStatus(userDb, deps(), {
          businessUnitId: h.hotel,
          roomId: h.room101,
          status: 'clean',
        }),
      ),
    );
    const next = await inHouse('Cvita Cvitan', {
      roomId: h.room101,
      arrival: day('2026-12-12'),
      departure: day('2026-12-14'),
    });
    // A screen left open since the morning.
    expect(kindOf(await record(h.room101, beerOnce))).toBe('NoStayForMinibar');
    expect(await chargesOf(next.id)).toEqual([]);
    expect(await chargesOf(ana.id)).toEqual([]);

    at('2026-12-14T07:30:00Z');
    must('payment', await pay(next.id));
    at('2026-12-17T07:31:00Z');
    expect(kindOf(await record(h.room101, beerOnce))).toBe('NoStayForMinibar');
  });

  it('follows a guest who was moved to another room, and a stay made longer', async () => {
    const ana = await inHouse('Ana Anić');
    must(
      'move',
      await asA(() =>
        changeReservationRoom(userDb, deps(), {
          businessUnitId: h.hotel,
          id: ana.id,
          roomId: h.room102,
        }),
      ),
    );
    must('left behind', await record(h.room101, [{ itemId: beer.id, quantity: 1 }]));
    expect(await chargesOf(ana.id)).toEqual([[1, 'Minibar: Beer', 450n]]);

    at(DEPARTURE);
    // The check of 101 is not a check of the room she is in.
    expect(await rooms()).toEqual([['102', null]]);
    must(
      'longer',
      await asA(() =>
        changeReservationDates(userDb, deps(), {
          businessUnitId: h.hotel,
          id: ana.id,
          departure: day('2026-12-13'),
        }),
      ),
    );
    expect(await rooms()).toEqual([]);
    expect(kindOf(await record(h.room102, []))).toBe('NoStayForMinibar');
  });

  it('writes nothing when anything is refused', async () => {
    const ana = await inHouse('Ana Anić');
    at(DEPARTURE);
    const unknown = unsafeMinibarItemId(UNKNOWN_ID);
    const both = (second: MinibarItemId): Used => [
      { itemId: beer.id, quantity: 1 },
      { itemId: second, quantity: 1 },
    ];
    expect(await record(h.room101, both(unknown))).toEqual({
      kind: 'err',
      error: { kind: 'MinibarItemNotOffered', id: unknown },
    });
    must(
      'switch off',
      await asA(() =>
        deactivateMinibarItem(userDb, deps(), { businessUnitId: h.hotel, id: nuts.id }),
      ),
    );
    expect(kindOf(await record(h.room101, both(nuts.id)))).toBe('MinibarItemNotOffered');
    expect(kindOf(await record(unsafeRoomId(UNKNOWN_ID), []))).toBe('RoomNotFound');
    for (const bad of [[{ itemId: beer.id, quantity: 0 }], [...both(beer.id)]]) {
      await expect(record(h.room101, bad)).rejects.toThrow(/malformed/);
    }
    expect(await chargesOf(ana.id)).toEqual([]);
    expect(await rooms()).toEqual([['101', null]]);
  });

  it('is written once however often it is sent, also by two copies at once', async () => {
    const ana = await inHouse('Ana Anić');
    at(DEPARTURE);
    const id = randomUUID();
    const send = () => record(h.room101, [{ itemId: beer.id, quantity: 1 }], id);
    const both = (await Promise.all([send(), send()])).map((r) => must('copy', r).repeated);
    expect(both.sort()).toEqual([false, true]);
    expect(must('again', await send()).repeated).toBe(true);
    expect((await chargesOf(ana.id)).length).toBe(1);
  });
});

describe('a check and a payment of the same stay', () => {
  it.each(['the payment', 'the check'] as const)(
    'happen in turn when %s is first',
    async (first) => {
      const ana = await inHouse('Ana Anić');
      at(DEPARTURE);
      const told = (await billOf(ana.id)).bill.total.amount;
      // The stay's row is held until both wait for it, in the order asked for.
      let release: () => void = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let held: () => void = () => {};
      const isHeld = new Promise<void>((resolve) => {
        held = resolve;
      });
      const holding = superuserDb.transaction(async (tx) => {
        await tx.execute(sql`select 1 from app.room_reservations where id = ${ana.id} for update`);
        held();
        await released;
      });
      await isHeld;
      const pause = () => new Promise((resolve) => setTimeout(resolve, 500));
      const check = () => record(h.room101, [{ itemId: beer.id, quantity: 1 }]);
      const payment = () => pay(ana.id, 1, told);
      let checked: ReturnType<typeof check>;
      let paid: ReturnType<typeof payment>;
      if (first === 'the payment') {
        paid = payment();
        await pause();
        checked = check();
      } else {
        checked = check();
        await pause();
        paid = payment();
      }
      await pause();
      release();
      await holding;

      expect(isOk(await checked)).toBe(true);
      const outcome = await paid;
      if (first === 'the payment') {
        // The receipt is what the guest was told, and the beer is on the second bill.
        expect(must('payment', outcome).invoice.total.amount).toBe(told);
        expect(await chargesOf(ana.id)).toEqual([[2, 'Minibar: Beer', 450n]]);
      } else {
        expect(outcome).toMatchObject({ error: { kind: 'BillChanged', total: eur(told + 450n) } });
        expect((await billOf(ana.id)).invoices).toEqual([]);
        expect(await chargesOf(ana.id)).toEqual([[1, 'Minibar: Beer', 450n]]);
      }
    },
  );

  it('compares what was expected, and writes nothing when it differs', async () => {
    const ana = await inHouse('Ana Anić');
    at(DEPARTURE);
    const told = (await billOf(ana.id)).bill.total.amount;
    must('check', await record(h.room101, [{ itemId: beer.id, quantity: 1 }]));
    expect(await pay(ana.id, 1, told)).toEqual({
      kind: 'err',
      error: { kind: 'BillChanged', id: ana.id, bill: 1, total: eur(told + 450n) },
    });
    expect((await billOf(ana.id)).invoices).toEqual([]);
    expect(kindOf(await pay(ana.id, 1, told + 450n))).toBe('ok');
  });
});

describe('what a guest who leaves now would pay', () => {
  it('is the nights stayed, which is what the payment takes; the bill itself counts tonight', async () => {
    const ana = await inHouse('Ana Anić', { departure: day('2026-12-14') });
    at('2026-12-12T07:30:00Z');
    const leaving = async () =>
      must(
        'bill to pay',
        await inA((tx) => readGuestBill(tx, deps(), h.hotel, ana.id, { leavingNow: true })),
      );
    // Tonight is a night they are booked for: three on the bill, two to pay. 118.00 and 2.66 each.
    expect((await billOf(ana.id)).bill.total).toEqual(eur(3n * 12066n));
    const toPay = await leaving();
    expect(toPay.bill.total).toEqual(eur(2n * 12066n));
    expect(toPay.reservation.reservation.status).toBe('in-house');

    must('payment', await pay(ana.id, 1, toPay.bill.total.amount));
    // Over, it is one bill however it is asked for.
    expect((await leaving()).bill.total).toEqual((await billOf(ana.id)).bill.total);
  });
});

describe('the list', () => {
  const update = (id: MinibarItemId, fields: Parameters<typeof updateMinibarItem>[2]['fields']) =>
    asA(() => updateMinibarItem(userDb, deps(), { businessUnitId: h.hotel, id, fields }));

  it('is kept in order, changed without touching a bill, and switched off and on', async () => {
    const ana = await inHouse('Ana Anić');
    at(DEPARTURE);
    must('check', await record(h.room101, [{ itemId: beer.id, quantity: 1 }]));
    must('change', await update(beer.id, { name: 'Craft beer', price: eur(600n) }));
    expect(await chargesOf(ana.id)).toEqual([[1, 'Minibar: Beer', 450n]]);

    expect(await create('NUTS', 100n)).toMatchObject({
      error: { kind: 'MinibarItemNameAlreadyExists' },
    });
    expect(kindOf(await create('Water', 0n))).toBe('InvalidAmount');
    expect(kindOf(await update(beer.id, { price: eur(-1n) }))).toBe('InvalidAmount');
    expect(kindOf(await update(beer.id, { name: 'nuts' }))).toBe('MinibarItemNameAlreadyExists');
    expect(kindOf(await update(unsafeMinibarItemId(UNKNOWN_ID), {}))).toBe('MinibarItemNotFound');

    const input = { businessUnitId: h.hotel, id: beer.id };
    must('off', await asA(() => deactivateMinibarItem(userDb, deps(), input)));
    expect(kindOf(await update(beer.id, { price: eur(1n) }))).toBe(
      'CannotUpdateInactiveMinibarItem',
    );
    const names = async (includeInactive: boolean) =>
      (await inA((tx) => listMinibarItems(tx, h.hotel, { includeInactive }))).map((i) => i.name);
    expect(await names(false)).toEqual(['Nuts']);
    expect(await names(true)).toEqual(['Craft beer', 'Nuts']);
    must('on', await asA(() => reactivateMinibarItem(userDb, deps(), input)));
    expect(await names(false)).toEqual(['Craft beer', 'Nuts']);
  });

  it('taxes an item with the minibar’s class, or with its own', async () => {
    const ana = await inHouse('Ana Anić');
    at(DEPARTURE);
    const setClass = (taxClassId: Parameters<typeof setMinibarItemTaxClass>[2]['taxClassId']) =>
      asA(() =>
        setMinibarItemTaxClass(userDb, deps(), {
          businessUnitId: h.hotel,
          id: nuts.id,
          taxClassId,
        }),
      );
    must('own class', await setClass(classes.services));
    must(
      'check',
      await record(h.room101, [
        { itemId: beer.id, quantity: 1 },
        { itemId: nuts.id, quantity: 1 },
      ]),
    );
    const rows = await inA((tx) =>
      tx.execute(sql`select tax_class_id from app.stay_charges
        where reservation_id = ${ana.id} order by amount desc`),
    );
    expect(rows.map((row) => row.tax_class_id)).toEqual([classes.drinks, classes.services]);
    expect(kindOf(await setClass(UNKNOWN_ID as unknown as typeof classes.services))).toBe(
      'TaxClassNotFound',
    );
    expect(must('back', await setClass(null)).taxClassId).toBeNull();
  });
});

describe('what the database keeps', () => {
  it('a check is never changed or deleted, and another tenant sees neither table', async () => {
    await inHouse('Ana Anić');
    at(DEPARTURE);
    must('check', await record(h.room101, []));
    for (const statement of [
      sql`update app.minibar_checks set pieces = 9`,
      sql`delete from app.minibar_checks`,
      sql`delete from app.minibar_items`,
    ]) {
      await expect(inA((tx) => tx.execute(statement))).rejects.toMatchObject({ code: '42501' });
    }
    const theirs = await asB(() =>
      withTenantTx(userDb, async (tx) => [
        (await tx.execute(sql`select id from app.minibar_items`)).length,
        (await tx.execute(sql`select id from app.minibar_checks`)).length,
        await readMinibarRooms(tx, deps(), h.hotel),
      ]),
    );
    expect(theirs).toEqual([0, 0, null]);
  });
});
