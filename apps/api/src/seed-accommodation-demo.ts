import { randomUUID } from 'node:crypto';
import {
  type AccommodationDeps,
  type ChargeDepartment,
  MAX_LIST_LIMIT,
  type ReservationCursor,
  type ReservationDetails,
  type ReservationPage,
  type ReservationStatusChange,
  addStayCharge,
  changeReservationStatus,
  checkInGuest,
  checkOutGuest,
  createRatePlan,
  createReservation,
  createRoom,
  createRoomType,
  getBillSettings,
  listRatePlans,
  listReservations,
  listRoomTypes,
  listRooms,
  setBillSettings,
  setRoomHousekeepingStatus,
  stayCharges,
} from '@bi/accommodation';
import {
  type BusinessUnitId,
  type LegalEntityId,
  type RatePlanId,
  type Result,
  type RoomId,
  type RoomReservationId,
  type RoomTypeId,
  SYSTEM_ACTOR_ID,
  type TaxClassId,
  isOk,
  localCalendarDateOf,
  money,
  parseBasisPoints,
  runWithTenantContext,
} from '@bi/core';
import { type Database, type TenantTx, withExplicitTenant } from '@bi/db';
import { createTaxClass, listTaxClasses, taxClassLookup } from '@bi/financial';
import { businessUnitLookup } from '@bi/org';
import { eq } from 'drizzle-orm';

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
 * And, **only while the hotel has no reservation at all**, sixty
 * reservations: fourteen stays that began in the last three days and
 * cover today, and the rest from a week ago to four weeks ahead. Each is
 * made through `createReservation` with the clock set to the day each was taken, so
 * every one of them holds a room the way a real one does, and then
 * confirmed, cancelled or marked a no-show the same way. They come from
 * a fixed sequence, so the hotel looks the same after every reset; the
 * dates move with the day the seed is run.
 *
 * And, **every time it runs**, the stays are walked forward to today
 * (`walkStaysForward`): a reservation whose arrival date has passed is
 * checked in, one whose stay is over is checked out too and its room
 * cleaned, each with the clock set to the hour it would have happened.
 * So the front desk has guests in the house, some due out today, and
 * today's arrivals still to check in, also on a database seeded
 * before check-in existed. A reservation that arrives today or later
 * is never touched.
 *
 * And what a guest's bill is worked out from (`seedBills`): tax classes
 * for the hotel's company, the venue's bill settings while it has none,
 * and, once, a few charges on the bills of guests in the house.
 *
 * Everything goes through the module's own services on the user-mode
 * connection, like requests would.
 *
 * THE TAX RATES AND THE TOURIST TAX ARE PLACEHOLDERS. Which rate a
 * hotel's laundry or minibar carries was not verified (ADR 0025), and
 * the tourist tax is set by each county every year. Ask the customer's
 * accountant before entering either for a real hotel.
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

/**
 * Placeholder rates, in basis points. The first two names are the ones
 * the till's demo data uses, so a company with both has one class of
 * each.
 */
const TAX_CLASSES = [
  { name: 'Piće', vatRateBp: 2500, consumptionTaxRateBp: 300 },
  { name: 'Hrana', vatRateBp: 1300, consumptionTaxRateBp: 0 },
  { name: 'Smještaj', vatRateBp: 1300, consumptionTaxRateBp: 0 },
  { name: 'Usluge', vatRateBp: 2500, consumptionTaxRateBp: 0 },
] as const;
type TaxClassName = (typeof TAX_CLASSES)[number]['name'];
const ROOM_TAX_CLASS: TaxClassName = 'Smještaj';
const DEPARTMENT_TAX_CLASSES: Record<ChargeDepartment, TaxClassName> = {
  minibar: 'Piće',
  bar: 'Piće',
  restaurant: 'Hrana',
  laundry: 'Usluge',
  other: 'Usluge',
};
/** Per person per night, in cents: within the bounds the regulation sets, and nobody's actual amounts. */
const TOURIST_TAX = { summer: 160n, winter: 110n } as const;

/** What turns up on the bills of guests in the house: amounts in cents, VAT included. */
const SAMPLE_CHARGES: ReadonlyArray<{
  department: ChargeDepartment;
  description: string;
  cents: bigint;
}> = [
  { department: 'minibar', description: 'Minibar: two beers, mineral water', cents: 1250n },
  { department: 'restaurant', description: 'Dinner at Restoran Dunav', cents: 4800n },
  { department: 'bar', description: 'Lobby bar', cents: 1640n },
  { department: 'laundry', description: 'Laundry, two shirts', cents: 900n },
  { department: 'other', description: 'Parking, one night', cents: 1200n },
  { department: 'minibar', description: 'Minibar: juice, chocolate', cents: 780n },
];

const DAY_MS = 24 * 60 * 60 * 1000;
/** How many reservations the seed tries to make. Some find no room free and are left out. */
const ATTEMPTS = 60;
/** How many of them are stays that began in the last days and cover today, so that the house is not empty. */
const IN_THE_HOUSE = 14;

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
  const deps: AccommodationDeps = {
    clock: () => moment,
    businessUnits: businessUnitLookup,
    taxClasses: taxClassLookup,
  };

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
  const unit = await read((tx) => businessUnitLookup.findBusinessUnit(tx, unitId));
  if (unit === null) throw new Error(`Seed: the venue "${HOTEL}" cannot be read.`);
  const today = localCalendarDateOf(now, unit.timeZone);
  const world: SeedWorld = {
    userDb,
    unitId,
    now,
    today,
    deps,
    setClock: (to) => {
      moment = to;
    },
    asSystem,
    read,
  };

  const anyReservation = await read((tx) => listReservations(tx, unitId, {}, null, 1));
  if (anyReservation.reservations.length > 0) {
    console.info(`Seed: "${HOTEL}" has reservations; none were added.`);
  } else {
    await makeReservations(world, typeIds, planIds);
  }
  await walkStaysForward(world);
  moment = now;
  await seedBills(world, unit.legalEntityId);
  moment = now;
}

/** What the two halves of the seed below share. `setClock` moves the clock the services read. */
type SeedWorld = {
  userDb: Database;
  unitId: BusinessUnitId;
  now: Date;
  /** The hotel's own calendar date. */
  today: Date;
  deps: AccommodationDeps;
  setClock: (to: Date) => void;
  asSystem: <T>(fn: () => Promise<T>) => Promise<T>;
  read: <T>(fn: (tx: TenantTx) => Promise<T>) => Promise<T>;
};

/** A calendar date at an hour of it. Hours are UTC; the hotel is an hour or two ahead, the same day. */
const at = (date: Date, hour: number) => new Date(date.getTime() + hour * 60 * 60 * 1000);

async function makeReservations(
  world: SeedWorld,
  typeIds: ReadonlyMap<RoomTypeName, RoomTypeId>,
  planIds: readonly RatePlanId[],
): Promise<void> {
  const { userDb, unitId, now, today, deps, asSystem } = world;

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
    // The first few are the house tonight: guests who came in the last
    // three days and leave today or in the next three. The rest are
    // spread from a week ago to four weeks ahead.
    const tonight = i < IN_THE_HOUSE;
    const daysAgo = 1 + Math.floor(next() * 3);
    const arrival = tonight
      ? new Date(today.getTime() - daysAgo * DAY_MS)
      : new Date(today.getTime() + (Math.floor(next() * 35) - 7) * DAY_MS);
    const nights = tonight ? daysAgo + Math.floor(next() * 4) : 1 + Math.floor(next() * 5);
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
    world.setClock(new Date(Math.min(at(takenOn, 9).getTime(), now.getTime())));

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
    if (tonight) status = 'confirmed';
    else if (fate < 0.1) status = 'cancelled';
    else if (fate < 0.15 && arrived) status = 'no-show';
    else if (fate < 0.75 || arrived) status = 'confirmed';
    else status = null;
    if (status !== null) {
      const changedOn = status === 'no-show' ? at(arrival, 22) : at(takenOn, 15);
      world.setClock(new Date(Math.min(changedOn.getTime(), now.getTime())));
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
  world.setClock(now);

  const parts = Object.entries(tally)
    .map(([status, count]) => `${count} ${status}`)
    .join(', ');
  console.info(
    `Seed: made ${made} reservations at "${HOTEL}" (${parts}); ${noRoom} more found no room free.`,
  );
}

/**
 * Bring the hotel's stays up to today. Run on every seed.
 *
 * What it does, in the order it would have happened, with the clock set
 * to each hour:
 *
 *   - a reservation still waiting whose arrival date has passed is
 *     checked in on its arrival day at 15:00;
 *   - a guest whose departure date has passed is checked out that day
 *     at 10:00 and the room cleaned at noon;
 *   - of those due out today, every other one has left already this
 *     morning, room still dirty, and the rest are in the house for the
 *     front desk to check out.
 *
 * Reservations that arrive today or later are left alone, so today's
 * arrivals are there to be checked in by hand. A guest someone checked
 * in by hand and forgot is checked out the same way on a later run.
 *
 * A step the hotel refuses is counted and skipped; the seed does not
 * stop for it.
 */
async function walkStaysForward(world: SeedWorld): Promise<void> {
  const { userDb, unitId, now, today, deps, asSystem, read } = world;
  const yesterday = new Date(today.getTime() - DAY_MS);

  const due: ReservationDetails[] = [];
  let cursor: ReservationCursor | null = null;
  do {
    const from: ReservationCursor | null = cursor;
    const page: ReservationPage = await read((tx) =>
      listReservations(
        tx,
        unitId,
        { to: yesterday, statuses: ['booked', 'confirmed', 'in-house'] },
        from,
        MAX_LIST_LIMIT,
      ),
    );
    due.push(...page.reservations);
    cursor = page.nextCursor;
  } while (cursor !== null);

  type Step = {
    when: Date;
    /** Out before clean before in, when two fall on one hour. */
    order: 0 | 1 | 2;
    what: 'check-out' | 'clean' | 'check-in';
    id: RoomReservationId;
    roomId: RoomId;
  };
  const steps: Step[] = [];
  for (const { reservation: r } of due) {
    const base = { id: r.id, roomId: r.roomId };
    if (r.status !== 'in-house') {
      steps.push({ ...base, when: at(r.arrival, 15), order: 2, what: 'check-in' });
    }
    if (r.departure.getTime() < today.getTime()) {
      steps.push({ ...base, when: at(r.departure, 10), order: 0, what: 'check-out' });
      steps.push({ ...base, when: at(r.departure, 12), order: 1, what: 'clean' });
    } else if (r.departure.getTime() === today.getTime() && r.number % 2 === 0) {
      steps.push({ ...base, when: at(today, 8), order: 0, what: 'check-out' });
    }
  }
  steps.sort((a, b) => a.when.getTime() - b.when.getTime() || a.order - b.order);

  const done: Record<Step['what'], number> = { 'check-in': 0, 'check-out': 0, clean: 0 };
  const refused: Record<string, number> = {};
  const clean = (roomId: RoomId) =>
    asSystem(() =>
      setRoomHousekeepingStatus(userDb, deps, { businessUnitId: unitId, roomId, status: 'clean' }),
    );
  for (const step of steps) {
    // Nothing is done in the future: a guest due out later this morning is still in.
    if (step.when.getTime() > now.getTime()) continue;
    world.setClock(step.when);
    const input = { businessUnitId: unitId, id: step.id };
    let result: Result<unknown, { kind: string }>;
    if (step.what === 'clean') {
      result = await clean(step.roomId);
    } else if (step.what === 'check-out') {
      result = await asSystem(() => checkOutGuest(userDb, deps, input));
    } else {
      result = await asSystem(() => checkInGuest(userDb, deps, input));
      if (!isOk(result) && result.error.kind === 'RoomNotReady') {
        // The seed is the housekeeping too.
        await clean(step.roomId);
        result = await asSystem(() => checkInGuest(userDb, deps, input));
      }
    }
    if (isOk(result)) done[step.what] += 1;
    else refused[result.error.kind] = (refused[result.error.kind] ?? 0) + 1;
  }
  world.setClock(now);

  if (steps.length === 0) return;
  const skipped = Object.entries(refused)
    .map(([kind, count]) => `${count} ${kind}`)
    .join(', ');
  console.info(
    `Seed: at "${HOTEL}" checked in ${done['check-in']}, checked out ${done['check-out']}, cleaned ${done.clean} rooms${skipped === '' ? '' : `; refused: ${skipped}`}.`,
  );
}

/**
 * What a guest's bill is worked out from, and something on a few bills.
 *
 *   - Tax classes for the hotel's company, each only if a class of
 *     that name is not there.
 *   - The venue's bill settings, **only while it has none**: a later
 *     run does not overwrite what someone set by hand.
 *   - A few charges on the bills of guests in the house, **only while
 *     the hotel has no charge at all**.
 */
async function seedBills(world: SeedWorld, legalEntityId: LegalEntityId): Promise<void> {
  const { userDb, unitId, deps, asSystem, read } = world;

  const existing = await read((tx) =>
    listTaxClasses(tx, { legalEntityId, includeInactive: true }, null, 200),
  );
  const classIds = new Map<string, TaxClassId>(existing.taxClasses.map((c) => [c.name, c.id]));
  for (const taxClass of TAX_CLASSES) {
    if (classIds.has(taxClass.name)) continue;
    const created = must(
      `tax class "${taxClass.name}"`,
      await asSystem(() =>
        createTaxClass(userDb, {
          legalEntityId,
          name: taxClass.name,
          vatRateBp: must('VAT rate', parseBasisPoints(taxClass.vatRateBp)),
          consumptionTaxRateBp: must(
            'consumption tax rate',
            parseBasisPoints(taxClass.consumptionTaxRateBp),
          ),
        }),
      ),
    );
    classIds.set(created.name, created.id);
    console.info(`Seed: created tax class "${created.name}" (placeholder rates).`);
  }
  const classId = (name: TaxClassName): TaxClassId => {
    const id = classIds.get(name);
    if (id === undefined) throw new Error(`Seed: tax class "${name}" is missing.`);
    return id;
  };

  if ((await read((tx) => getBillSettings(tx, unitId))) === null) {
    must(
      'bill settings',
      await asSystem(() =>
        setBillSettings(userDb, deps, {
          businessUnitId: unitId,
          roomTaxClassId: classId(ROOM_TAX_CLASS),
          departmentTaxClasses: {
            minibar: classId(DEPARTMENT_TAX_CLASSES.minibar),
            bar: classId(DEPARTMENT_TAX_CLASSES.bar),
            restaurant: classId(DEPARTMENT_TAX_CLASSES.restaurant),
            laundry: classId(DEPARTMENT_TAX_CLASSES.laundry),
            other: classId(DEPARTMENT_TAX_CLASSES.other),
          },
          touristTaxSummer: money(TOURIST_TAX.summer, 'EUR'),
          touristTaxWinter: money(TOURIST_TAX.winter, 'EUR'),
        }),
      ),
    );
    console.info(
      `Seed: set the bill settings of "${HOTEL}" (placeholder tax classes and tourist tax).`,
    );
  }

  const anyCharge = await read((tx) =>
    tx
      .select({ id: stayCharges.id })
      .from(stayCharges)
      .where(eq(stayCharges.businessUnitId, unitId))
      .limit(1),
  );
  if (anyCharge.length > 0) return;
  const guests = await read((tx) =>
    listReservations(tx, unitId, { statuses: ['in-house'] }, null, MAX_LIST_LIMIT),
  );
  let added = 0;
  // Every other guest in the house has had something; some of them two things.
  for (const [index, { reservation }] of guests.reservations.entries()) {
    if (index % 2 === 1) continue;
    for (const offset of index % 3 === 0 ? [0, 1] : [0]) {
      const sample = SAMPLE_CHARGES[(index + offset) % SAMPLE_CHARGES.length];
      if (sample === undefined) continue;
      const result = await asSystem(() =>
        addStayCharge(userDb, deps, {
          businessUnitId: unitId,
          reservationId: reservation.id,
          department: sample.department,
          description: sample.description,
          amount: sample.cents,
          clientRequestId: randomUUID(),
        }),
      );
      if (isOk(result)) added += 1;
    }
  }
  if (added > 0) console.info(`Seed: added ${added} charges to guests' bills at "${HOTEL}".`);
}
