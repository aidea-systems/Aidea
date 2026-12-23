import { randomUUID } from 'node:crypto';
import {
  type BusinessUnitId,
  type FoundItemId,
  type RoomId,
  type RoomReservationId,
  unsafeFoundItemId,
  unsafeRoomId,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateReservationInput,
  type FoundItemOutcome,
  changeReservationRoom,
  checkInGuest,
  checkOutGuest,
  closeFoundItem,
  createReservation,
  listFoundItems,
  registerFoundItem,
  setRoomHousekeepingStatus,
  updateFoundItem,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type Hotel,
  type TestClock,
  UNKNOWN_ID,
  accommodationDeps,
  asA,
  asB,
  businessUnit,
  day,
  hotel,
  must,
  testClock,
} from './helpers/hotel.js';
import {
  ACC_USER_A,
  cleanupAccommodationTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/**
 * Lost and found: something found at the venue is registered, kept, and
 * ends once (docs/modules/accommodation.md, "FoundItem"; ADR 0024,
 * "Lost and found"). Against a real database.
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
const kindOf = <E extends { kind: string }>(r: { kind: 'ok' } | { kind: 'err'; error: E }) =>
  r.kind === 'ok' ? 'ok' : r.error.kind;

/** Two adults in a double from today to the 12th, in room 101 unless said otherwise, checked in. */
async function inHouse(guestName: string, overrides: Partial<CreateReservationInput> = {}) {
  const made = await asA(() =>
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
  );
  const { reservation } = must(`reservation for ${guestName}`, made);
  must(
    'check-in',
    await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: reservation.id })),
  );
  return reservation;
}
// This venue keeps no bills (no bill settings), so a guest checks out with nothing asked.
const checkOut = async (id: RoomReservationId) =>
  must(
    'check-out',
    await asA(() => checkOutGuest(userDb, deps(), { businessUnitId: h.hotel, id })),
  );
const clean = async (roomId: RoomId) =>
  must(
    'clean',
    await asA(() =>
      setRoomHousekeepingStatus(userDb, deps(), {
        businessUnitId: h.hotel,
        roomId,
        status: 'clean',
      }),
    ),
  );

const register = (
  description: string,
  overrides: {
    roomId?: RoomId;
    storage?: string;
    clientRequestId?: string;
    businessUnitId?: BusinessUnitId;
  } = {},
) =>
  asA(() =>
    registerFoundItem(userDb, deps(), {
      businessUnitId: overrides.businessUnitId ?? h.hotel,
      clientRequestId: overrides.clientRequestId ?? randomUUID(),
      description,
      storage: overrides.storage ?? 'Housekeeping office',
      ...(overrides.roomId === undefined ? {} : { roomId: overrides.roomId }),
    }),
  );
const registered = async (description: string, overrides: Parameters<typeof register>[1] = {}) =>
  must(`item ${description}`, await register(description, overrides));
const close = (id: FoundItemId, outcome: FoundItemOutcome, note?: string) =>
  asA(() =>
    closeFoundItem(userDb, deps(), {
      businessUnitId: h.hotel,
      id,
      outcome,
      ...(note === undefined ? {} : { note }),
    }),
  );
const list = (reservationId?: RoomReservationId) =>
  inA((tx) =>
    listFoundItems(tx, deps(), h.hotel, reservationId === undefined ? {} : { reservationId }),
  );
const described = async (reservationId?: RoomReservationId) =>
  (await list(reservationId)).map((entry) => entry.item.description);

describe('registering something that was found', () => {
  it('keeps it, and names the stay that last left the room it was found in', async () => {
    const ana = await inHouse('Ana Anić');
    at('2026-12-12T08:00:00Z');
    await checkOut(ana.id);
    at('2026-12-12T09:30:00Z');

    const { item, roomNumber, lastStay, repeated } = await registered('Phone charger', {
      roomId: h.room101,
    });

    expect(repeated).toBe(false);
    expect(item).toMatchObject({
      businessUnitId: h.hotel,
      description: 'Phone charger',
      roomId: h.room101,
      reservationId: ana.id,
      storage: 'Housekeeping office',
      status: 'stored',
      foundAt: clock.now,
      foundBy: ACC_USER_A,
      closing: null,
    });
    expect(roomNumber).toBe('101');
    expect(lastStay).toEqual({
      reservationId: ana.id,
      // The venue's first reservation, as a screen names it.
      code: 'R-00001',
      checkedOutAt: new Date('2026-12-12T08:00:00Z'),
    });
  });

  it('names no stay for a public area, nor for a room nobody has left', async () => {
    // A guest who is still in the room has not left it.
    await inHouse('Ana Anić');
    const lobby = await registered('Umbrella', { storage: 'Reception' });
    const occupied = await registered('Scarf', { roomId: h.room101 });
    const never = await registered('Book', { roomId: h.room102 });

    expect([lobby.item.roomId, lobby.roomNumber, lobby.lastStay]).toEqual([null, null, null]);
    expect(lobby.item.storage).toBe('Reception');
    expect([occupied.roomNumber, occupied.lastStay]).toEqual(['101', null]);
    expect([never.roomNumber, never.lastStay]).toEqual(['102', null]);
  });

  it('follows a guest who was moved out of the room, and one whose room was already to clean', async () => {
    // Ana leaves room 101 a day early; the room is cleaned and Boris takes it.
    const ana = await inHouse('Ana Anić');
    at('2026-12-11T08:00:00Z');
    await checkOut(ana.id);
    await clean(h.room101);
    const boris = await inHouse('Boris Babić', {
      arrival: day('2026-12-11'),
      departure: day('2026-12-13'),
    });
    expect((await registered('Glasses', { roomId: h.room101 })).lastStay?.reservationId).toBe(
      ana.id,
    );

    // Boris is moved to room 102. He is the stay that last left 101, and he has not checked out.
    at('2026-12-11T15:00:00Z');
    must(
      'move',
      await asA(() =>
        changeReservationRoom(userDb, deps(), {
          businessUnitId: h.hotel,
          id: boris.id,
          roomId: h.room102,
        }),
      ),
    );
    const afterMove = await registered('Slippers', { roomId: h.room101 });
    expect(afterMove.lastStay).toMatchObject({ reservationId: boris.id, checkedOutAt: null });

    // Room 201 is said to be dirty while Cvita is in it, so her check-out
    // writes no clean of its own and the one that waits names nobody.
    const cvita = await inHouse('Cvita Cvitan', {
      roomTypeId: h.family,
      arrival: day('2026-12-11'),
      departure: day('2026-12-13'),
    });
    must(
      'dirty by hand',
      await asA(() =>
        setRoomHousekeepingStatus(userDb, deps(), {
          businessUnitId: h.hotel,
          roomId: h.room201,
          status: 'dirty',
        }),
      ),
    );
    at('2026-12-12T08:00:00Z');
    await checkOut(cvita.id);
    const fromHer = await registered('Toy', { roomId: h.room201 });
    expect(fromHer.lastStay?.reservationId).toBe(cvita.id);
  });

  it('is done once however often the request is sent, also by two copies at once', async () => {
    const clientRequestId = randomUUID();
    const first = await registered('Watch', { clientRequestId });
    const again = await registered('Watch', { clientRequestId });
    expect(again).toMatchObject({ repeated: true, item: { id: first.item.id } });

    const racing = randomUUID();
    const both = await Promise.all([
      register('Ring', { clientRequestId: racing }),
      register('Ring', { clientRequestId: racing }),
    ]);
    const made = both.map((r) => must('racing copy', r));
    expect(made[0]?.item.id).toBe(made[1]?.item.id);
    expect(made.map((r) => r.repeated).sort()).toEqual([false, true]);
    expect((await described()).sort()).toEqual(['Ring', 'Watch']);
  });

  it('is refused for a room or a venue that is not there, and throws on a request id that is none', async () => {
    const elsewhere = await businessUnit(userDb, asA, h.company, 'Hotel Drava');
    expect(await register('Key', { roomId: unsafeRoomId(UNKNOWN_ID) })).toEqual({
      kind: 'err',
      error: { kind: 'RoomNotFound', id: UNKNOWN_ID },
    });
    // A room of another venue of the same company is not this venue's.
    expect(kindOf(await register('Key', { roomId: h.room101, businessUnitId: elsewhere }))).toBe(
      'RoomNotFound',
    );
    expect(
      kindOf(await register('Key', { businessUnitId: UNKNOWN_ID as unknown as BusinessUnitId })),
    ).toBe('BusinessUnitNotFound');
    await expect(register('Key', { clientRequestId: 'again' })).rejects.toThrow(/UUID/);
    expect(await described()).toEqual([]);
  });
});

describe('correcting an item while it is kept', () => {
  const update = (id: FoundItemId, fields: { description?: string; storage?: string }) =>
    asA(() => updateFoundItem(userDb, deps(), { businessUnitId: h.hotel, id, fields }));

  it('changes what it is called and where it is kept, and nothing else', async () => {
    const { item } = await registered('Charger', { roomId: h.room101 });
    at('2026-12-10T12:00:00Z');

    const moved = must('update', await update(item.id, { storage: 'Reception safe' }));
    expect(moved.item).toMatchObject({ description: 'Charger', storage: 'Reception safe' });
    const renamed = must('update', await update(item.id, { description: 'Laptop charger' }));
    expect(renamed.item).toMatchObject({
      description: 'Laptop charger',
      storage: 'Reception safe',
      roomId: h.room101,
      foundAt: item.foundAt,
      foundBy: ACC_USER_A,
      status: 'stored',
    });

    // Nothing given, and nothing that differs, change nothing.
    const same = must('update', await update(item.id, {}));
    const still = must('update', await update(item.id, { storage: 'Reception safe' }));
    expect([same.item.updatedAt, still.item.updatedAt]).toEqual([
      renamed.item.updatedAt,
      renamed.item.updatedAt,
    ]);
  });

  it('is refused once the item has ended, and for an item that is not the venue’s', async () => {
    const { item } = await registered('Charger');
    must('close', await close(item.id, 'disposed'));
    expect(await update(item.id, { storage: 'Bin' })).toEqual({
      kind: 'err',
      error: { kind: 'FoundItemClosed', id: item.id, status: 'disposed' },
    });
    expect(kindOf(await update(unsafeFoundItemId(UNKNOWN_ID), { storage: 'Bin' }))).toBe(
      'FoundItemNotFound',
    );
  });
});

describe('ending an item', () => {
  it('records how it ended, by whom and when: to its owner or to the police with a note', async () => {
    const charger = (await registered('Charger')).item;
    const wallet = (await registered('Wallet')).item;
    const sock = (await registered('Sock')).item;
    at('2026-12-11T10:00:00Z');

    // An item that goes to someone says to whom.
    expect(await close(charger.id, 'returned')).toEqual({
      kind: 'err',
      error: { kind: 'ClosingNoteRequired', outcome: 'returned' },
    });
    expect(kindOf(await close(wallet.id, 'handed-over', ''))).toBe('ClosingNoteRequired');

    const returned = must('return', await close(charger.id, 'returned', 'Collected in person'));
    expect(returned.item).toMatchObject({
      status: 'returned',
      closing: { at: clock.now, by: ACC_USER_A, note: 'Collected in person' },
    });
    const handedOver = must(
      'hand over',
      await close(wallet.id, 'handed-over', 'II. policijska postaja Osijek'),
    );
    expect(handedOver.item.status).toBe('handed-over');
    // What is thrown away need not say more.
    const disposed = must('dispose', await close(sock.id, 'disposed'));
    expect(disposed.item).toMatchObject({
      status: 'disposed',
      closing: { at: clock.now, by: ACC_USER_A, note: null },
    });
  });

  it('happens once: asked again the same way nothing changes, and another way is refused', async () => {
    const { item } = await registered('Charger');
    at('2026-12-11T10:00:00Z');
    must('return', await close(item.id, 'returned', 'Collected in person'));
    at('2026-12-12T10:00:00Z');

    const again = must('again', await close(item.id, 'returned', 'Posted to the guest'));
    expect(again.item.closing).toEqual({
      at: new Date('2026-12-11T10:00:00Z'),
      by: ACC_USER_A,
      note: 'Collected in person',
    });
    expect(await close(item.id, 'disposed')).toEqual({
      kind: 'err',
      error: { kind: 'FoundItemClosed', id: item.id, status: 'returned' },
    });
    expect(kindOf(await close(unsafeFoundItemId(UNKNOWN_ID), 'disposed'))).toBe(
      'FoundItemNotFound',
    );
  });

  it('ends one way when two people end it differently at once', async () => {
    const { item } = await registered('Charger');
    // The item's row is held until both are at it, so that neither can
    // have finished before the other looked. Without the row lock in
    // `closeFoundItem` both would then see an item that is still kept,
    // and the database would refuse the second.
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held: () => void = () => {};
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    const holding = superuserDb.transaction(async (tx) => {
      await tx.execute(sql`select 1 from app.found_items where id = ${item.id} for update`);
      held();
      await released;
    });
    await isHeld;
    const ending = Promise.all([
      close(item.id, 'returned', 'Collected in person'),
      close(item.id, 'disposed'),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 400));
    release();
    await holding;

    expect((await ending).map(kindOf).sort()).toEqual(['FoundItemClosed', 'ok']);
    const [after] = await list();
    expect(['returned', 'disposed']).toContain(after?.item.status);
  });
});

describe('the list', () => {
  it('has everything still kept, and what ended in the last ninety days, the newest found first', async () => {
    const old = (await registered('Old coat')).item;
    at('2026-12-10T10:00:00Z');
    const ended = (await registered('Old hat')).item;
    must('dispose', await close(ended.id, 'disposed'));
    at('2026-12-20T09:00:00Z');
    const recent = (await registered('Gloves')).item;
    must('return', await close(recent.id, 'returned', 'Collected in person'));
    at('2026-12-21T09:00:00Z');
    await registered('Scarf');

    expect(await described()).toEqual(['Scarf', 'Gloves', 'Old hat', 'Old coat']);

    // Ninety-one days after the hat was thrown away it is history; the coat is still kept.
    at('2027-03-11T11:00:00Z');
    expect(await described()).toEqual(['Scarf', 'Gloves', 'Old coat']);
    at('2027-06-01T09:00:00Z');
    expect(await described()).toEqual(['Scarf', 'Old coat']);
    expect(old.status).toBe('stored');
  });

  it('has, for one stay, everything found after it, whatever its age', async () => {
    const ana = await inHouse('Ana Anić');
    at('2026-12-12T08:00:00Z');
    await checkOut(ana.id);
    const charger = (await registered('Charger', { roomId: h.room101 })).item;
    at('2026-12-12T09:00:00Z');
    await registered('Book', { roomId: h.room101 });
    at('2026-12-12T10:00:00Z');
    await registered('Umbrella');
    must('return', await close(charger.id, 'returned', 'Posted to the guest'));

    at('2027-12-01T09:00:00Z');
    expect(await described(ana.id)).toEqual(['Book', 'Charger']);
    expect(await described()).toEqual(['Umbrella', 'Book']);
  });
});

describe('what the database itself keeps of a found item', () => {
  const raw = (statement: ReturnType<typeof sql>) => inA((tx) => tx.execute(statement));
  const constraintOf = async (attempt: Promise<unknown>): Promise<string> => {
    try {
      await attempt;
      return 'allowed';
    } catch (e: unknown) {
      const r = e as { constraint_name?: unknown; code?: unknown };
      return typeof r.constraint_name === 'string' ? r.constraint_name : String(r.code);
    }
  };

  it('lets nobody change an item that has ended, move where it was found, or delete it', async () => {
    const kept = (await registered('Charger', { roomId: h.room101 })).item;
    const ended = (await registered('Sock')).item;
    must('dispose', await close(ended.id, 'disposed'));

    // An ended item does not change, not even where the grants would let it.
    expect(
      await constraintOf(
        raw(sql`update app.found_items set storage = 'Bin' where id = ${ended.id}`),
      ),
    ).toBe('found_items_closed_immutable');
    expect(
      await constraintOf(
        raw(sql`
          update app.found_items
          set status = 'stored', closed_at = null, closed_by = null, closing_note = null
          where id = ${ended.id}`),
      ),
    ).toBe('found_items_closed_immutable');
    // Where, when and by whom an item was found are fixed, and the stay it names.
    for (const column of [
      'room_id',
      'reservation_id',
      'found_at',
      'found_by',
      'business_unit_id',
    ]) {
      expect(
        await constraintOf(
          raw(sql`update app.found_items set ${sql.raw(column)} = null where id = ${kept.id}`),
        ),
      ).toBe('42501');
    }
    expect(await constraintOf(raw(sql`delete from app.found_items where id = ${kept.id}`))).toBe(
      '42501',
    );
  });

  it('wants an ending to be whole, a note where something went to someone, and a room for a stay', async () => {
    const { item } = await registered('Charger');
    const ana = await inHouse('Ana Anić');
    const setTo = (assignments: ReturnType<typeof sql>) =>
      constraintOf(raw(sql`update app.found_items set ${assignments} where id = ${item.id}`));

    expect(await setTo(sql`status = 'returned'`)).toBe('found_items_closed_consistency_check');
    expect(
      await setTo(sql`status = 'returned', closed_at = now(), closed_by = ${ACC_USER_A}`),
    ).toBe('found_items_closing_note_required_check');
    expect(await setTo(sql`closing_note = 'To nobody yet'`)).toBe(
      'found_items_closed_consistency_check',
    );
    expect(await setTo(sql`status = 'lost', closed_at = now(), closed_by = ${ACC_USER_A}`)).toBe(
      'found_items_status_check',
    );
    expect(await setTo(sql`description = ' Charger'`)).toBe('found_items_description_check');
    expect(await setTo(sql`storage = ''`)).toBe('found_items_storage_check');

    const insert = (columns: ReturnType<typeof sql>, values: ReturnType<typeof sql>) =>
      constraintOf(
        raw(sql`
          insert into app.found_items
            (tenant_id, business_unit_id, description, storage, found_at, found_by,
             client_request_id, ${columns})
          select tenant_id, business_unit_id, 'Thing', 'Office', now(), found_by,
             gen_random_uuid(), ${values}
          from app.found_items where id = ${item.id}`),
      );
    // A stay without a room; a room of another venue.
    expect(await insert(sql`reservation_id`, sql`${ana.id}`)).toBe(
      'found_items_stay_needs_room_check',
    );
    const elsewhere = await businessUnit(userDb, asA, h.company, 'Hotel Drava');
    expect(
      await constraintOf(
        raw(sql`
          insert into app.found_items
            (tenant_id, business_unit_id, description, storage, found_at, found_by,
             client_request_id, room_id)
          select tenant_id, ${elsewhere}, 'Thing', 'Office', now(), found_by,
             gen_random_uuid(), ${h.room101}
          from app.found_items where id = ${item.id}`),
      ),
    ).toBe('found_items_room_in_business_unit_fk');
    expect(await insert(sql`room_id`, sql`${h.room101}`)).toBe('allowed');
  });

  it('shows another tenant none of it', async () => {
    const { item } = await registered('Charger', { roomId: h.room101 });
    const asOther = <T>(fn: (tx: TenantTx) => Promise<T>) => asB(() => withTenantTx(userDb, fn));

    const rows = await asOther((tx) => tx.execute(sql`select id from app.found_items`));
    expect(rows.length).toBe(0);
    expect(await asOther((tx) => listFoundItems(tx, deps(), h.hotel))).toEqual([]);
    const closed = await asB(() =>
      closeFoundItem(userDb, deps(), { businessUnitId: h.hotel, id: item.id, outcome: 'disposed' }),
    );
    expect(kindOf(closed)).toBe('BusinessUnitNotFound');
    expect((await list())[0]?.item.status).toBe('stored');
  });
});
