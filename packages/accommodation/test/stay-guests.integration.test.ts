import { randomUUID } from 'node:crypto';
import {
  type RoomReservationId,
  type StayGuestId,
  isErr,
  isOk,
  unsafeRoomReservationId,
  unsafeStayGuestId,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateReservationInput,
  type GuestParticulars,
  MAX_GUESTS_PER_STAY,
  addStayGuest,
  changeReservationStatus,
  checkInGuest,
  checkOutGuest,
  createReservation,
  listStayGuests,
  readStaysToRegister,
  removeStayGuest,
  updateStayGuest,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type Hotel,
  type TestClock,
  UNKNOWN_ID,
  accommodationDeps,
  asA,
  asB,
  day,
  hotel,
  must,
  testClock,
} from './helpers/hotel.js';
import {
  ACC_TENANT_B,
  ACC_USER_A,
  cleanupAccommodationTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/**
 * The guests of a stay: the people who sleep in the hotel on a
 * reservation, entered from their identity documents
 * (docs/modules/accommodation.md, "The guests of a stay"; ADR 0027).
 * Against a real database. The rules about one field are tested in
 * src/domain/stay-guest.test.ts.
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let h: Hotel;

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
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = () => accommodationDeps(clock);
const at = (iso: string) => {
  clock.now = new Date(iso);
};
const inA = <T>(fn: (tx: TenantTx) => Promise<T>) => asA(() => withTenantTx(userDb, fn));

/** A reservation from today to the 12th: two adults and a child unless said otherwise. */
async function booked(overrides: Partial<CreateReservationInput> = {}): Promise<RoomReservationId> {
  const made = await asA(() =>
    createReservation(userDb, deps(), {
      businessUnitId: h.hotel,
      clientRequestId: randomUUID(),
      guestName: 'Ana Kovač',
      adults: 2,
      children: 1,
      roomTypeId: h.family,
      arrival: day('2026-12-10'),
      departure: day('2026-12-12'),
      ratePlanId: h.flexible,
      ...overrides,
    }),
  );
  return must('reservation', made).reservation.id;
}
const checkIn = (id: RoomReservationId) =>
  asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id }));
// This venue keeps no bills (no bill settings), so a guest checks out with nothing asked.
const checkOut = (id: RoomReservationId) =>
  asA(() => checkOutGuest(userDb, deps(), { businessUnitId: h.hotel, id }));

const person = (
  over: Partial<GuestParticulars & { documentNumber: string }> = {},
): GuestParticulars & { documentNumber: string } => ({
  givenName: 'Ana',
  surname: 'Kovač',
  sex: 'female',
  dateOfBirth: day('1988-05-02'),
  countryOfBirth: 'HRV',
  cityOfBirth: 'Osijek',
  citizenship: 'HRV',
  countryOfResidence: 'DEU',
  cityOfResidence: 'München',
  residenceAddress: null,
  documentType: 'passport',
  documentNumber: 'P1234567',
  taxExemption: null,
  ...over,
});
const ivan = () =>
  person({
    givenName: 'Ivan',
    sex: 'male',
    dateOfBirth: day('1985-01-20'),
    documentNumber: 'P7654321',
  });
const luka = () =>
  person({
    givenName: 'Luka',
    sex: 'male',
    dateOfBirth: day('2018-03-03'),
    documentNumber: 'P0000003',
  });

const add = (reservationId: RoomReservationId, particulars = person(), as = asA) =>
  as(() => addStayGuest(userDb, deps(), { businessUnitId: h.hotel, reservationId, particulars }));
const added = async (reservationId: RoomReservationId, particulars = person()) =>
  must('guest', await add(reservationId, particulars)).guest;
const correct = (
  reservationId: RoomReservationId,
  guestId: StayGuestId,
  fields: Parameters<typeof updateStayGuest>[2]['fields'],
) =>
  asA(() =>
    updateStayGuest(userDb, deps(), { businessUnitId: h.hotel, reservationId, guestId, fields }),
  );
const remove = (reservationId: RoomReservationId, guestId: StayGuestId) =>
  asA(() => removeStayGuest(userDb, deps(), { businessUnitId: h.hotel, reservationId, guestId }));
const guestsOf = async (reservationId: RoomReservationId) => {
  const read = await inA((tx) => listStayGuests(tx, h.hotel, reservationId));
  if (read === null) throw new Error('no such stay');
  return read;
};
const toRegister = async () => {
  const read = await inA((tx) => readStaysToRegister(tx, deps(), h.hotel));
  if (read === null) throw new Error('no such venue');
  return read.map((stay) => [stay.details.reservation.guestName, stay.entered, stay.missing]);
};

describe('addStayGuest', () => {
  it('enters a person with what their document says, and counts who is still missing', async () => {
    const stay = await booked();

    const first = must('guest', await add(stay));

    expect(first.guest).toMatchObject({
      reservationId: stay,
      businessUnitId: h.hotel,
      ...person(),
      documentErasedAt: null,
      removedAt: null,
      createdBy: ACC_USER_A,
    });
    expect([first.expected, first.missing]).toEqual([3, 2]);

    await added(stay, ivan());
    const last = must('guest', await add(stay, luka()));
    expect([last.expected, last.missing]).toEqual([3, 0]);
    expect((await guestsOf(stay)).guests.map((guest) => guest.givenName)).toEqual([
      'Ana',
      'Ivan',
      'Luka',
    ]);
  });

  it('takes a guest before arrival, in the house, and after the stay has ended', async () => {
    const stay = await booked();
    await added(stay);

    must('check-in', await checkIn(stay));
    await added(stay, ivan());

    at('2026-12-12T08:00:00Z');
    must('check-out', await checkOut(stay));
    // A late entry is better than none (ADR 0027, decision 2).
    expect(isOk(await add(stay, luka()))).toBe(true);
    expect((await guestsOf(stay)).missing).toBe(0);
  });

  it('takes more people than were booked, up to what a room can sleep, and never counts below zero', async () => {
    const stay = await booked({ adults: 1, children: 0, roomTypeId: h.double });
    await added(stay);

    const second = must('guest', await add(stay, ivan()));

    expect([second.expected, second.missing]).toEqual([1, 0]);
    for (let n = 2; n < MAX_GUESTS_PER_STAY; n += 1) {
      await added(stay, person({ documentNumber: `N${n}` }));
    }
    const full = await add(stay, person({ documentNumber: 'ONE-TOO-MANY' }));
    expect(isErr(full) && full.error).toEqual({
      kind: 'StayIsFull',
      id: stay,
      limit: MAX_GUESTS_PER_STAY,
    });
  });

  it('refuses the same document twice on a stay, and allows it on another', async () => {
    const stay = await booked();
    const ana = await added(stay);

    const again = await add(stay, person({ givenName: 'Anna' }));
    const otherPerson = await add(stay, person({ countryOfResidence: 'AUT' }));

    expect(isErr(again) && again.error).toEqual({ kind: 'GuestAlreadyOnStay', guestId: ana.id });
    // The same number from another country is another document.
    expect(isOk(otherPerson)).toBe(true);
    const nextStay = await booked({ arrival: day('2026-12-20'), departure: day('2026-12-22') });
    expect(isOk(await add(nextStay))).toBe(true);
  });

  it('refuses particulars that cannot be, saying which field and never what was typed', async () => {
    const stay = await booked();

    const future = await add(stay, person({ dateOfBirth: day('2026-12-11') }));
    const country = await add(stay, person({ citizenship: 'XXX' }));
    const untrimmed = await add(stay, person({ surname: ' Kovač' }));

    expect(isErr(future) && future.error).toEqual({
      kind: 'InvalidGuest',
      field: 'dateOfBirth',
      reason: 'in_the_future',
    });
    expect(isErr(country) && country.error).toMatchObject({ field: 'citizenship' });
    expect(isErr(untrimmed) && untrimmed.error).toMatchObject({ field: 'surname' });
    expect((await guestsOf(stay)).guests).toEqual([]);
  });

  it('counts "today" by the venue’s clock: a child born this morning in Zagreb is a guest', async () => {
    const stay = await booked();
    // 23:30 UTC on the 10th is already the 11th in Zagreb.
    at('2026-12-10T23:30:00Z');

    expect(isOk(await add(stay, person({ dateOfBirth: day('2026-12-11') })))).toBe(true);
  });

  it('takes nobody on a reservation that was cancelled, or that is not there', async () => {
    const stay = await booked();
    must(
      'cancel',
      await asA(() =>
        changeReservationStatus(userDb, deps(), {
          businessUnitId: h.hotel,
          id: stay,
          status: 'cancelled',
        }),
      ),
    );

    const cancelled = await add(stay);
    const unknown = await add(unsafeRoomReservationId(UNKNOWN_ID));

    expect(isErr(cancelled) && cancelled.error).toEqual({
      kind: 'GuestsNotAllowed',
      id: stay,
      status: 'cancelled',
    });
    expect(isErr(unknown) && unknown.error.kind).toBe('ReservationNotFound');
  });
});

describe('updateStayGuest', () => {
  it('corrects what was mistyped and leaves the rest', async () => {
    const stay = await booked();
    const ana = await added(stay);

    const r = await correct(stay, ana.id, { surname: 'Kovačević', taxExemption: 'work' });

    expect(isOk(r) && r.value.guest).toMatchObject({
      ...person(),
      surname: 'Kovačević',
      taxExemption: 'work',
    });
    const cleared = await correct(stay, ana.id, {
      taxExemption: null,
      residenceAddress: 'Ulica 1',
    });
    expect(isOk(cleared) && cleared.value.guest).toMatchObject({
      taxExemption: null,
      residenceAddress: 'Ulica 1',
    });
  });

  it('returns the guest as they are for an empty correction', async () => {
    const stay = await booked();
    const ana = await added(stay);

    const r = await correct(stay, ana.id, {});

    expect(isOk(r) && r.value.guest.updatedAt).toEqual(ana.updatedAt);
  });

  it('refuses a correction that makes two guests one, or a field that cannot be', async () => {
    const stay = await booked();
    const ana = await added(stay);
    const other = await added(stay, ivan());

    const same = await correct(stay, other.id, { documentNumber: 'P1234567' });
    const noNumber = await correct(stay, other.id, { documentNumber: null });
    const country = await correct(stay, other.id, { countryOfBirth: 'ZZZ' });

    expect(isErr(same) && same.error).toEqual({ kind: 'GuestAlreadyOnStay', guestId: ana.id });
    expect(isErr(noNumber) && noNumber.error).toMatchObject({ field: 'documentNumber' });
    expect(isErr(country) && country.error).toMatchObject({ field: 'countryOfBirth' });
    // Writing a guest's own number back is no collision with themselves.
    expect(isOk(await correct(stay, other.id, { documentNumber: 'P7654321' }))).toBe(true);
  });

  it('does not find a guest of another stay, a removed guest, or nobody', async () => {
    const stay = await booked();
    const otherStay = await booked({ arrival: day('2026-12-20'), departure: day('2026-12-22') });
    const ana = await added(stay);
    const gone = await added(stay, ivan());
    must('remove', await remove(stay, gone.id));

    for (const [reservationId, guestId] of [
      [otherStay, ana.id],
      [stay, gone.id],
      [stay, unsafeStayGuestId(UNKNOWN_ID)],
    ] as const) {
      const r = await correct(reservationId, guestId, { surname: 'X' });
      expect(isErr(r) && r.error).toEqual({ kind: 'StayGuestNotFound', id: guestId });
    }
  });
});

describe('removeStayGuest', () => {
  it('marks the guest and keeps the row, and the stay misses one more', async () => {
    const stay = await booked();
    const ana = await added(stay);
    await added(stay, ivan());

    const r = await remove(stay, ana.id);

    expect(isOk(r) && [r.value.guests.map((g) => g.givenName), r.value.missing]).toEqual([
      ['Ivan'],
      2,
    ]);
    const kept = await superuserDb.execute(
      sql`select removed_by from app.stay_guests where id = ${ana.id}::uuid`,
    );
    expect(kept[0]?.removed_by).toBe(ACC_USER_A);
  });

  it('changes nothing when asked again, and frees the document for a new entry', async () => {
    const stay = await booked();
    const ana = await added(stay);
    must('remove', await remove(stay, ana.id));

    const again = await remove(stay, ana.id);
    const reentered = await add(stay);

    expect(isOk(again) && again.value.guests).toEqual([]);
    expect(isOk(reentered)).toBe(true);
  });

  it('does not find a guest who was never there', async () => {
    const stay = await booked();
    const id = unsafeStayGuestId(UNKNOWN_ID);

    const r = await remove(stay, id);

    expect(isErr(r) && r.error).toEqual({ kind: 'StayGuestNotFound', id });
  });
});

describe('readStaysToRegister', () => {
  it('lists the stays in the house whose guests are not all entered, the earliest check-in first', async () => {
    const first = await booked({ guestName: 'Ana Kovač' });
    must('check-in', await checkIn(first));
    at('2026-12-10T10:00:00Z');
    const second = await booked({
      guestName: 'Marko Horvat',
      adults: 1,
      children: 0,
      roomTypeId: h.double,
    });
    must('check-in', await checkIn(second));
    // Booked and not here yet: nobody sleeps on it, so it is not listed.
    await booked({
      guestName: 'Later',
      adults: 2,
      children: 0,
      roomTypeId: h.double,
      arrival: day('2026-12-11'),
      departure: day('2026-12-13'),
    });

    expect(await toRegister()).toEqual([
      ['Ana Kovač', 0, 3],
      ['Marko Horvat', 0, 1],
    ]);

    await added(first);
    await added(second, ivan());
    expect(await toRegister()).toEqual([['Ana Kovač', 1, 2]]);
  });

  it('keeps a stay listed after check-out for seven days, then lets it go', async () => {
    const stay = await booked();
    must('check-in', await checkIn(stay));
    at('2026-12-12T08:00:00Z');
    must('check-out', await checkOut(stay));

    expect(await toRegister()).toEqual([['Ana Kovač', 0, 3]]);
    at('2026-12-19T07:00:00Z');
    expect(await toRegister()).toEqual([['Ana Kovač', 0, 3]]);
    at('2026-12-19T09:00:00Z');
    expect(await toRegister()).toEqual([]);
  });
});

describe('tenant isolation', () => {
  it("shows a tenant none of another tenant's guests and lets it enter none", async () => {
    const stay = await booked();
    const ana = await added(stay);

    const seen = await asB(() => withTenantTx(userDb, (tx) => listStayGuests(tx, h.hotel, stay)));
    const entered = await add(stay, ivan(), asB);
    const rows = await asB(() =>
      withTenantTx(userDb, (tx) =>
        tx.execute(sql`select 1 from app.stay_guests where id = ${ana.id}::uuid`),
      ),
    );

    expect(seen).toBeNull();
    expect(isErr(entered) && entered.error.kind).toBe('BusinessUnitNotFound');
    expect(rows).toHaveLength(0);
    await expect(
      asA(() =>
        withTenantTx(userDb, (tx) =>
          tx.execute(
            sql`update app.stay_guests set tenant_id = ${ACC_TENANT_B}::uuid where id = ${ana.id}::uuid`,
          ),
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('what the database itself holds', () => {
  it('refuses a delete, a second standing guest with one document, and a number erased without its moment', async () => {
    const stay = await booked();
    const ana = await added(stay);

    await expect(
      inA((tx) => tx.execute(sql`delete from app.stay_guests where id = ${ana.id}::uuid`)),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      superuserDb.execute(sql`
        insert into app.stay_guests
          (tenant_id, business_unit_id, reservation_id, given_name, surname, sex, date_of_birth,
           country_of_birth, city_of_birth, citizenship, country_of_residence, city_of_residence,
           document_type, document_number, created_by)
        select tenant_id, business_unit_id, reservation_id, 'Other', surname, sex, date_of_birth,
               country_of_birth, city_of_birth, citizenship, country_of_residence, city_of_residence,
               document_type, document_number, created_by
        from app.stay_guests where id = ${ana.id}::uuid
      `),
    ).rejects.toMatchObject({
      code: '23505',
      constraint_name: 'stay_guests_one_document_per_stay',
    });
    await expect(
      superuserDb.execute(
        sql`update app.stay_guests set document_number = null where id = ${ana.id}::uuid`,
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint_name: 'stay_guests_document_erased_consistency_check',
    });
  });

  it('refuses a guest of a reservation of another venue, and values outside the closed sets', async () => {
    const stay = await booked();
    const ana = await added(stay);
    const set = (assignment: ReturnType<typeof sql>) =>
      superuserDb.execute(sql`update app.stay_guests set ${assignment} where id = ${ana.id}::uuid`);

    await expect(set(sql`business_unit_id = gen_random_uuid()`)).rejects.toMatchObject({
      code: '23503',
      constraint_name: 'stay_guests_reservation_in_business_unit_fk',
    });
    for (const [assignment, constraint] of [
      [sql`sex = 'other'`, 'stay_guests_sex_check'],
      [sql`document_type = 'visa'`, 'stay_guests_document_type_check'],
      [sql`tax_exemption = 'vip'`, 'stay_guests_tax_exemption_check'],
      [sql`citizenship = 'hr'`, 'stay_guests_citizenship_check'],
      [sql`given_name = ' Ana'`, 'stay_guests_given_name_check'],
    ] as const) {
      await expect(set(assignment)).rejects.toMatchObject({
        code: '23514',
        constraint_name: constraint,
      });
    }
  });
});
