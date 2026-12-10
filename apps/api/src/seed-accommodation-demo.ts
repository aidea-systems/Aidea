import { randomUUID } from 'node:crypto';
import {
  type AccommodationDeps,
  MAX_LIST_LIMIT,
  type ReservationStatusChange,
  changeReservationStatus,
  createRatePlan,
  createReservation,
  createRoom,
  createRoomType,
  listRatePlans,
  listReservations,
  listRoomTypes,
  listRooms,
} from '@bi/accommodation';
import {
  type BusinessUnitId,
  type RatePlanId,
  type Result,
  type RoomTypeId,
  SYSTEM_ACTOR_ID,
  isOk,
  localCalendarDateOf,
  money,
  runWithTenantContext,
} from '@bi/core';
import { type Database, type TenantTx, withExplicitTenant } from '@bi/db';
import { businessUnitLookup } from '@bi/org';

/**
 * Development data for accommodation: the seeded hotel made ready to
 * take reservations, and given some, so that the reception's screens
 * can be looked at against a local stack without typing a hotel in.
 *
 * What it makes, each only if it is not there yet (checked record by
 * record, by its natural key):
 *
 *   - four room types with their prices per night;
 *   - twenty-four rooms on four floors;
 *   - four rate plans.
 *
 * And, **only while the hotel has no reservation at all**, about fifty
 * reservations from a week ago to four weeks ahead: made through
 * `createReservation` with the clock set to the day each was taken, so
 * every one of them holds a room the way a real one does, and then
 * confirmed, cancelled or marked a no-show the same way. They come from
 * a fixed sequence, so the hotel looks the same after every reset; the
 * dates move with the day the seed is run.
 *
 * Everything goes through the module's own services on the user-mode
 * connection, like requests would.
 *
 * THE PRICES ARE INVENTED, and so are the guests: the names are made
 * up and belong to nobody. Do not copy either into a customer's data.
 */

const HOTEL = 'Hotel Dunav';

/** Prices are in cents, per room per night, VAT included. */
const ROOM_TYPES = [
  { name: 'Standard Double', capacity: 2, cents: 11800n },
  { name: 'Superior River View', capacity: 2, cents: 16400n },
  { name: 'Family', capacity: 4, cents: 19800n },
  { name: 'Suite', capacity: 3, cents: 28900n },
] as const;
type RoomTypeName = (typeof ROOM_TYPES)[number]['name'];

/** Twenty-four rooms: twelve doubles, six with a view, four family rooms, two suites. */
const ROOMS: ReadonlyArray<{ floor: number; numbers: readonly string[]; type: RoomTypeName }> = [
  { floor: 1, numbers: ['101', '102', '103', '104', '105', '106'], type: 'Standard Double' },
  { floor: 2, numbers: ['201', '202', '203', '204', '205', '206'], type: 'Standard Double' },
  { floor: 2, numbers: ['207', '208'], type: 'Family' },
  { floor: 3, numbers: ['301', '302', '303', '304', '305', '306'], type: 'Superior River View' },
  { floor: 3, numbers: ['307', '308'], type: 'Family' },
  { floor: 4, numbers: ['401', '402'], type: 'Suite' },
];

/** The frontend's four plans. The adjustment is in basis points of the room type's price. */
const RATE_PLANS = [
  {
    name: 'Flexible rate',
    includes: 'Breakfast, free cancellation until 2 days before arrival',
    adjustmentBp: 0,
  },
  { name: 'Non-refundable', includes: 'Breakfast, paid in advance', adjustmentBp: -1200 },
  { name: 'Half board', includes: 'Breakfast and dinner at Restoran Dunav', adjustmentBp: 2200 },
  { name: 'Corporate', includes: 'Breakfast, late check-out when available', adjustmentBp: -800 },
] as const;

/** Invented people. Any likeness to a real guest is a coincidence. */
const GUESTS = [
  'Marko Horvat',
  'Ivana Kovačević',
  'Petra Babić',
  'Luka Marić',
  'Ana Jurić',
  'Tomislav Novak',
  'Maja Vuković',
  'Josip Knežević',
  'Lucija Perić',
  'Filip Matić',
  'Hans Müller',
  'Sophie Wagner',
  'Giulia Rossi',
  'Marco Bianchi',
  'Emma Clarke',
  'James Turner',
  'Katarina Šimić',
  'Nikola Pavlović',
  'Elena Božić',
  'Dario Lovrić',
  'Anna Schmidt',
  'Pierre Laurent',
  'Zsófia Nagy',
  'Jan Novák',
] as const;
const CHANNELS = [
  'Direct website',
  'Online travel agency',
  'Online travel agency',
  'Phone and email',
  'Corporate',
  'Travel agency',
  'Direct website',
] as const;
const REQUESTS = [
  null,
  null,
  null,
  'Quiet room, away from the lift',
  'Late arrival after 22:00',
  null,
  'Baby cot',
  null,
  'High floor',
  'Twin beds',
  null,
  'Early check-in if possible',
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
/** How many reservations the seed tries to make. Some find no room free and are left out. */
const ATTEMPTS = 60;

function must<T, E>(what: string, result: Result<T, E>): T {
  if (!isOk(result)) {
    throw new Error(`Seed: ${what} failed: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

/** A small fixed pseudo-random sequence, so the hotel is the same after every reset. */
function sequence(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function seedAccommodationDemo(
  userDb: Database,
  tenantId: string,
  unitIds: ReadonlyMap<string, BusinessUnitId>,
  now: Date,
): Promise<void> {
  const unitId = unitIds.get(HOTEL);
  if (unitId === undefined) {
    throw new Error(`Seed: the venue "${HOTEL}" does not exist.`);
  }

  const asSystem = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithTenantContext({ tenantId, userId: SYSTEM_ACTOR_ID, roles: [] }, fn);
  const read = <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> =>
    withExplicitTenant(userDb, tenantId, SYSTEM_ACTOR_ID, fn);

  // The clock the services read. It is moved to the day each
  // reservation is taken; for the setup it is simply now.
  let moment = now;
  const deps: AccommodationDeps = { clock: () => moment, businessUnits: businessUnitLookup };

  // --- What the hotel lets. -------------------------------------------------
  const typePage = await read((tx) =>
    listRoomTypes(tx, unitId, { includeInactive: true }, null, MAX_LIST_LIMIT),
  );
  const typeIds = new Map<RoomTypeName, RoomTypeId>();
  for (const [index, type] of ROOM_TYPES.entries()) {
    const existing = typePage.roomTypes.find(
      (t) => t.name.toLowerCase() === type.name.toLowerCase(),
    );
    if (existing !== undefined) {
      typeIds.set(type.name, existing.id);
      continue;
    }
    const created = must(
      `room type "${type.name}"`,
      await asSystem(() =>
        createRoomType(userDb, deps, {
          businessUnitId: unitId,
          name: type.name,
          capacity: type.capacity,
          rate: money(type.cents, 'EUR'),
          sortOrder: index,
        }),
      ),
    );
    typeIds.set(type.name, created.id);
    console.info(`Seed: created room type "${created.name}" at "${HOTEL}" (invented price).`);
  }

  const roomPage = await read((tx) =>
    listRooms(tx, unitId, { includeInactive: true }, null, MAX_LIST_LIMIT),
  );
  const roomNumbers = new Set(roomPage.rooms.map((r) => r.number.toLowerCase()));
  let roomsMade = 0;
  for (const group of ROOMS) {
    const roomTypeId = typeIds.get(group.type);
    if (roomTypeId === undefined) throw new Error(`Seed: room type "${group.type}" is missing.`);
    for (const number of group.numbers) {
      if (roomNumbers.has(number.toLowerCase())) continue;
      must(
        `room ${number}`,
        await asSystem(() =>
          createRoom(userDb, deps, {
            businessUnitId: unitId,
            roomTypeId,
            number,
            floor: group.floor,
          }),
        ),
      );
      roomsMade += 1;
    }
  }
  if (roomsMade > 0) console.info(`Seed: created ${roomsMade} rooms at "${HOTEL}".`);

  const planPage = await read((tx) =>
    listRatePlans(tx, unitId, { includeInactive: true }, null, MAX_LIST_LIMIT),
  );
  const planIds: RatePlanId[] = [];
  for (const [index, plan] of RATE_PLANS.entries()) {
    const existing = planPage.ratePlans.find(
      (p) => p.name.toLowerCase() === plan.name.toLowerCase(),
    );
    if (existing !== undefined) {
      planIds.push(existing.id);
      continue;
    }
    const created = must(
      `rate plan "${plan.name}"`,
      await asSystem(() =>
        createRatePlan(userDb, deps, {
          businessUnitId: unitId,
          name: plan.name,
          includes: plan.includes,
          adjustmentBp: plan.adjustmentBp,
          sortOrder: index,
        }),
      ),
    );
    planIds.push(created.id);
    console.info(`Seed: created rate plan "${created.name}" at "${HOTEL}".`);
  }

  // --- Reservations, once. ---------------------------------------------------
  const anyReservation = await read((tx) => listReservations(tx, unitId, {}, null, 1));
  if (anyReservation.reservations.length > 0) {
    console.info(`Seed: "${HOTEL}" has reservations; none were added.`);
    return;
  }
  const unit = await read((tx) => businessUnitLookup.findBusinessUnit(tx, unitId));
  if (unit === null) throw new Error(`Seed: the venue "${HOTEL}" cannot be read.`);
  const today = localCalendarDateOf(now, unit.timeZone);
  const at = (date: Date, hour: number) => new Date(date.getTime() + hour * 60 * 60 * 1000);

  const next = sequence(2412);
  const pick = <T>(list: readonly T[]): T => {
    const item = list[Math.floor(next() * list.length)];
    if (item === undefined) throw new Error('Seed: an empty list to pick from.');
    return item;
  };
  // Doubles are asked for most.
  const typeOrder: readonly RoomTypeName[] = [
    'Standard Double',
    'Standard Double',
    'Standard Double',
    'Superior River View',
    'Superior River View',
    'Family',
    'Suite',
  ];

  let made = 0;
  let noRoom = 0;
  const tally: Record<string, number> = {};
  for (let i = 0; i < ATTEMPTS; i += 1) {
    const arrival = new Date(today.getTime() + (Math.floor(next() * 35) - 7) * DAY_MS);
    const nights = 1 + Math.floor(next() * 5);
    const departure = new Date(arrival.getTime() + nights * DAY_MS);
    const typeName = pick(typeOrder);
    const type = ROOM_TYPES.find((t) => t.name === typeName);
    const roomTypeId = typeIds.get(typeName);
    const ratePlanId = pick(planIds);
    if (type === undefined || roomTypeId === undefined)
      throw new Error('Seed: a room type is missing.');
    const adults = 1 + Math.floor(next() * Math.min(2, type.capacity));
    const children = type.capacity > adults && next() < 0.3 ? 1 : 0;
    const guestName = pick(GUESTS);
    const channel = pick(CHANNELS);
    const requests = pick(REQUESTS);
    const lead = 1 + Math.floor(next() * 21);
    const fate = next();

    // Taken `lead` days before arrival, in the morning, and never later than now.
    const takenOn = new Date(Math.min(arrival.getTime() - lead * DAY_MS, today.getTime()));
    moment = new Date(Math.min(at(takenOn, 9).getTime(), now.getTime()));

    const created = await asSystem(() =>
      createReservation(userDb, deps, {
        businessUnitId: unitId,
        clientRequestId: randomUUID(),
        guestName,
        adults,
        children,
        roomTypeId,
        arrival,
        departure,
        ratePlanId,
        channel,
        ...(requests === null ? {} : { requests }),
      }),
    );
    if (!isOk(created)) {
      if (created.error.kind === 'NoRoomFree') {
        noRoom += 1;
        continue;
      }
      throw new Error(`Seed: a reservation failed: ${created.error.kind}`);
    }
    made += 1;

    // What became of it. A guest who was due and did not come is a
    // no-show; that can only be said from the arrival date on.
    const arrived = arrival.getTime() <= today.getTime();
    let status: ReservationStatusChange | null;
    if (fate < 0.1) status = 'cancelled';
    else if (fate < 0.15 && arrived) status = 'no-show';
    else if (fate < 0.75 || arrived) status = 'confirmed';
    else status = null;
    if (status !== null) {
      const changedOn = status === 'no-show' ? at(arrival, 22) : at(takenOn, 15);
      moment = new Date(Math.min(changedOn.getTime(), now.getTime()));
      const change = status;
      must(
        `status ${change}`,
        await asSystem(() =>
          changeReservationStatus(userDb, deps, {
            businessUnitId: unitId,
            id: created.value.reservation.id,
            status: change,
          }),
        ),
      );
    }
    tally[status ?? 'booked'] = (tally[status ?? 'booked'] ?? 0) + 1;
  }
  moment = now;

  const parts = Object.entries(tally)
    .map(([status, count]) => `${count} ${status}`)
    .join(', ');
  console.info(
    `Seed: made ${made} reservations at "${HOTEL}" (${parts}); ${noRoom} more found no room free.`,
  );
}
