import { randomUUID } from 'node:crypto';
import {
  type AccommodationDeps,
  type ChargeDepartment,
  type InvoicePaymentMethod,
  MAX_LIST_LIMIT,
  type ReservationCursor,
  type ReservationDetails,
  type ReservationPage,
  type ReservationStatusChange,
  addStayCharge,
  addStayGuest,
  assignHousekeepingTask,
  changeReservationStatus,
  checkInGuest,
  checkOutGuest,
  closeFoundItem,
  createMinibarItem,
  createRatePlan,
  createReservation,
  createRoom,
  createRoomType,
  createSimulatedGuestRegistration,
  foundItems,
  getBillSettings,
  listMinibarItems,
  listRatePlans,
  listReservations,
  listRoomTypes,
  listRooms,
  payStayBill,
  readHousekeepingBoard,
  readRoomBoard,
  registerFoundItem,
  setBillSettings,
  setRoomHousekeepingStatus,
  stayCharges,
} from '@bi/accommodation';
import { articleLookup } from '@bi/catalog';
import {
  type AccountId,
  type BusinessUnitId,
  type LegalEntityId,
  type RatePlanId,
  type Result,
  type RoomId,
  type RoomReservationId,
  type RoomTypeId,
  SYSTEM_ACTOR_ID,
  type TaxClassId,
  type TillShiftId,
  type TimeZone,
  isOk,
  localCalendarDateOf,
  money,
  parseBasisPoints,
  runWithTenantContext,
} from '@bi/core';
import { type Database, type TenantTx, withExplicitTenant } from '@bi/db';
import {
  accountLookup,
  cashRegisterLookup,
  createAccount,
  createTaxClass,
  findAccountByCode,
  ledgerPosting,
  legalEntityLookup,
  listTaxClasses,
  taxClassLookup,
} from '@bi/financial';
import {
  MAX_LIST_LIMIT as ORG_LIST_LIMIT,
  businessUnitLookup,
  createStaffMember,
  endStaffSession,
  listStaffMembers,
  parsePin,
  staffDirectory,
  staffSessionLookup,
  startStaffSession,
} from '@bi/org';
import {
  type TillDeps,
  closeTillShift,
  createReceiptIssuing,
  createSimulatedFiscalization,
  describeTillRegisters,
  findOpenTillShift,
  listReceipts,
  openTillShift,
} from '@bi/till';
import { eq } from 'drizzle-orm';
import { RECEPTION } from './seed-till-demo.js';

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
 * And, **only while the hotel has no reservation at all**, first eight
 * weeks of the hotel's past (`makeHistory`: guests who arrived from two
 * months ago and left by yesterday, more at the weekend, a few cancelled
 * or never come), then sixty reservations: fourteen stays that began in
 * the last three days and cover today, and the rest from a week ago to
 * four weeks ahead. Each is
 * made through `createReservation` with the clock set to the day each was taken, so
 * every one of them holds a room the way a real one does, and then
 * confirmed, cancelled or marked a no-show the same way. They come from
 * a fixed sequence, so the hotel looks the same after every reset; the
 * dates move with the day the seed is run.
 *
 * And what a guest's bill is worked out from (`seedBillSettings`): tax
 * classes for the hotel's company, an account for the tourist tax owed
 * on, and the venue's bill settings while it has none.
 *
 * And, **every time it runs**, the stays are walked forward to today
 * (`walkStaysForward`): a reservation whose arrival date has passed is
 * checked in, one whose stay is over is checked out too and its room
 * cleaned, each with the clock set to the hour it would have happened.
 * At each check-in the stay's guests are entered, with invented
 * particulars (`guestEntry`), so they are reported to the simulated
 * register while the stay is in the house, and again when it leaves.
 * So the front desk has guests in the house, some due out today, and
 * today's arrivals still to check in, also on a database seeded
 * before check-in existed. A reservation that arrives today or later
 * is never touched.
 *
 * **A stay that ends is paid**, the way the reception would take the
 * payment: through `payStayBill`, at the reception's register (which
 * `seed-till-demo.ts` makes), in a shift opened that morning, by the
 * demo receptionist. So the hotel has invoices, and revenue in the
 * owner's overview. That needs `BI_DEV_STAFF_PIN`, because a receipt
 * names a person who logged in. Without it every stay that ends leaves
 * with a note that nothing was paid, and stands in the list of stays
 * still to invoice. One stay in seven of the last two weeks
 * (`COMPANY_STAYS_OPEN_DAYS`) leaves that way in any case, as a
 * company's stay would; an older one is paid. After a run with the PIN the reception has a
 * shift open, so a payment can be taken from the web app at once.
 *
 * And, once, a few charges on the bills of guests in the house
 * (`seedCharges`).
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
/**
 * Where each invented guest is from, for their registration (ADR 0027).
 * Countries are ISO alpha-3, as the register wants them. Also invented.
 */
const GUEST_ORIGINS: Readonly<
  Record<(typeof GUESTS)[number], { sex: 'female' | 'male'; country: string; city: string }>
> = {
  'Marko Horvat': { sex: 'male', country: 'HRV', city: 'Zagreb' },
  'Ivana Kovačević': { sex: 'female', country: 'HRV', city: 'Split' },
  'Petra Babić': { sex: 'female', country: 'HRV', city: 'Rijeka' },
  'Luka Marić': { sex: 'male', country: 'HRV', city: 'Osijek' },
  'Ana Jurić': { sex: 'female', country: 'HRV', city: 'Zadar' },
  'Tomislav Novak': { sex: 'male', country: 'HRV', city: 'Varaždin' },
  'Maja Vuković': { sex: 'female', country: 'HRV', city: 'Vukovar' },
  'Josip Knežević': { sex: 'male', country: 'HRV', city: 'Slavonski Brod' },
  'Lucija Perić': { sex: 'female', country: 'HRV', city: 'Pula' },
  'Filip Matić': { sex: 'male', country: 'HRV', city: 'Karlovac' },
  'Hans Müller': { sex: 'male', country: 'DEU', city: 'München' },
  'Sophie Wagner': { sex: 'female', country: 'AUT', city: 'Wien' },
  'Giulia Rossi': { sex: 'female', country: 'ITA', city: 'Milano' },
  'Marco Bianchi': { sex: 'male', country: 'ITA', city: 'Torino' },
  'Emma Clarke': { sex: 'female', country: 'GBR', city: 'Manchester' },
  'James Turner': { sex: 'male', country: 'GBR', city: 'London' },
  'Katarina Šimić': { sex: 'female', country: 'HRV', city: 'Dubrovnik' },
  'Nikola Pavlović': { sex: 'male', country: 'SRB', city: 'Novi Sad' },
  'Elena Božić': { sex: 'female', country: 'SVN', city: 'Ljubljana' },
  'Dario Lovrić': { sex: 'male', country: 'HRV', city: 'Šibenik' },
  'Anna Schmidt': { sex: 'female', country: 'DEU', city: 'Berlin' },
  'Pierre Laurent': { sex: 'male', country: 'FRA', city: 'Lyon' },
  'Zsófia Nagy': { sex: 'female', country: 'HUN', city: 'Budapest' },
  'Jan Novák': { sex: 'male', country: 'CZE', city: 'Praha' },
};
/** Given names of the people who travel with a guest. Invented too. */
const COMPANIONS = {
  female: ['Ema', 'Lea', 'Sara', 'Nina', 'Mia', 'Klara'],
  male: ['Ivan', 'Leon', 'David', 'Matej', 'Petar', 'Noa'],
} as const;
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

/** The chart's account for VAT owed; the tourist tax owed on is put beside it. */
const TOURIST_TAX_ACCOUNT = {
  code: '2430',
  name: 'Obveze za turističku pristojbu',
  parentCode: '24',
} as const;
/** What the reception's drawer starts a day with, in cents. */
const FLOAT = 20000n;
/** What the history says of a stay the seed lets leave without paying. */
const LEFT_UNPAID = {
  company: 'Sample data: a company stay, to be invoiced',
  noDesk: 'Sample data: no payment was recorded',
} as const;

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How many reservations the seed tries to make. Some find no room free and are left out. */
const ATTEMPTS = 60;

/**
 * The hotel's past: the first night of history is this many days ago,
 * and the last stay of it leaves yesterday. Eight weeks, so the group
 * view's 28 days and the 28 before both have a hotel at work.
 */
const HISTORY_DAYS = 60;
/** A company's stay that ended within this many days is still to invoice; an older one was paid. */
const COMPANY_STAYS_OPEN_DAYS = 14;
/** Arrivals on a day of the week, Sunday first: more for the weekend. */
const HISTORY_ARRIVALS_BY_WEEKDAY = [5, 4, 4, 5, 6, 9, 8] as const;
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
  staffPin: string | undefined,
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
  const clock = () => moment;
  // The till as the composition root wires it, on the same clock: a
  // guest's invoice is a receipt of the till.
  const tillDeps: TillDeps = {
    clock,
    businessUnits: businessUnitLookup,
    staffSessions: staffSessionLookup,
    legalEntities: legalEntityLookup,
    accounts: accountLookup,
    cashRegisters: cashRegisterLookup,
    taxClasses: taxClassLookup,
    articles: articleLookup,
    ledger: ledgerPosting,
    fiscalization: createSimulatedFiscalization({ clock }),
  };
  const deps: AccommodationDeps = {
    clock,
    businessUnits: businessUnitLookup,
    taxClasses: taxClassLookup,
    accounts: accountLookup,
    receipts: createReceiptIssuing(tillDeps),
    staff: staffDirectory,
    // The seed's guests are reported to the simulator, as the API would.
    guestRegistration: createSimulatedGuestRegistration({ clock }),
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
    timeZone: unit.timeZone,
    now,
    today,
    deps,
    tillDeps,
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
    // The past first, so the stays around today take the rooms that are left.
    await makeHistory(world, typeIds, planIds);
    await makeReservations(world, typeIds, planIds);
  }
  await seedBillSettings(world, unit.legalEntityId);
  await seedMinibar(world);
  const desk = await openDesk(world, staffPin);
  await walkStaysForward(world, desk);
  if (desk !== null) await desk.finish();
  moment = now;
  await seedCharges(world);
  moment = now;
  await seedHousekeeper(world, staffPin);
  await seedFoundItems(world);
  moment = now;
}

/** What the minibar offers: cents, VAT included. Placeholder prices. */
const MINIBAR = [
  ['Mineral water 0.33 l', 250n],
  ['Cola 0.25 l', 350n],
  ['Beer 0.33 l', 450n],
  ['White wine 0.187 l', 900n],
  ['Nuts', 400n],
  ['Chocolate', 300n],
] as const;

/** The minibar's list, once, while the hotel has none (ADR 0025, "The minibar"). */
async function seedMinibar(world: SeedWorld): Promise<void> {
  const { userDb, unitId, deps, asSystem, read } = world;
  const existing = await read((tx) => listMinibarItems(tx, unitId, { includeInactive: true }));
  if (existing.length > 0) return;
  for (const [name, cents] of MINIBAR) {
    must(
      `minibar item "${name}"`,
      await asSystem(() =>
        createMinibarItem(userDb, deps, {
          businessUnitId: unitId,
          name,
          price: money(cents, 'EUR'),
        }),
      ),
    );
  }
  console.info(`Seed: added ${MINIBAR.length} minibar items at "${HOTEL}" (placeholder prices).`);
}

/** Things guests left behind. The last has gone back to its owner; the umbrella was in the lobby. */
const SAMPLE_FOUND: ReadonlyArray<{ description: string; storage: string; returned?: string }> = [
  { description: 'Phone charger, white', storage: 'Housekeeping office' },
  { description: 'Reading glasses in a brown case', storage: 'Reception' },
  { description: 'Child’s toy rabbit', storage: 'Housekeeping office' },
  { description: 'Grey scarf', storage: 'Housekeeping office', returned: 'Posted to the guest' },
];
const SAMPLE_FOUND_IN_LOBBY = { description: 'Black umbrella', storage: 'Reception' };

/**
 * A few found items, once, while the hotel has none (ADR 0024, "Lost
 * and found"): each in a room of its own that a guest left in the last
 * days, two hours after they did, so that the item names their stay.
 */
async function seedFoundItems(world: SeedWorld): Promise<void> {
  const { userDb, unitId, deps, asSystem, read, now, today } = world;
  const any = await read((tx) =>
    tx
      .select({ id: foundItems.id })
      .from(foundItems)
      .where(eq(foundItems.businessUnitId, unitId))
      .limit(1),
  );
  if (any.length > 0) return;

  const recent = await read((tx) =>
    listReservations(
      tx,
      unitId,
      { from: new Date(today.getTime() - 14 * 24 * 60 * 60 * 1000), statuses: ['checked-out'] },
      null,
      MAX_LIST_LIMIT,
    ),
  );
  // The last guest to leave each room, the latest departure first.
  const lastOut = new Map<RoomId, Date>();
  for (const { reservation } of recent.reservations) {
    const out = reservation.checkedOutAt;
    const known = lastOut.get(reservation.roomId);
    if (out !== null && (known === undefined || out > known)) lastOut.set(reservation.roomId, out);
  }
  const rooms = [...lastOut].sort(([, a], [, b]) => b.getTime() - a.getTime());
  const hoursLater = (moment: Date, hours: number) =>
    new Date(Math.min(moment.getTime() + hours * 60 * 60 * 1000, now.getTime()));

  let added = 0;
  const register = async (
    item: { description: string; storage: string },
    foundAt: Date,
    roomId?: RoomId,
  ) => {
    world.setClock(foundAt);
    added += 1;
    return must(
      `found item "${item.description}"`,
      await asSystem(() =>
        registerFoundItem(userDb, deps, {
          businessUnitId: unitId,
          clientRequestId: randomUUID(),
          description: item.description,
          storage: item.storage,
          ...(roomId === undefined ? {} : { roomId }),
        }),
      ),
    ).item;
  };
  for (const [index, sample] of SAMPLE_FOUND.entries()) {
    const room = rooms[index];
    if (room === undefined) break;
    const [roomId, leftAt] = room;
    const item = await register(sample, hoursLater(leftAt, 2), roomId);
    if (sample.returned === undefined) continue;
    const { returned } = sample;
    world.setClock(hoursLater(leftAt, 24));
    must(
      `return of "${sample.description}"`,
      await asSystem(() =>
        closeFoundItem(userDb, deps, {
          businessUnitId: unitId,
          id: item.id,
          outcome: 'returned',
          note: returned,
        }),
      ),
    );
  }
  await register(SAMPLE_FOUND_IN_LOBBY, new Date(now.getTime() - 3 * 60 * 60 * 1000));
  console.info(`Seed: added ${added} found items at "${HOTEL}".`);
}

/** The demo room attendant; the seed links the housekeeper's sign-in to her (seed-organization.ts). */
const DEMO_HOUSEKEEPER = 'Jasna (demo)';

/**
 * A room attendant for "My rooms" (ADR 0026, decision 17): the staff
 * member "Jasna (demo)" at the hotel, made only with the staff PIN like
 * every demo staff member, holding no staff permission (she cleans; she
 * issues no receipt). On every run she is given the rooms still to
 * clean that nobody has. On a day when nobody has left a room dirty she
 * would have none, and "Start cleaning" and "Report an issue" need one:
 * so while she has no room to clean, one free room that is ready and
 * that nobody is due into today is said to need a clean, and is hers.
 */
async function seedHousekeeper(world: SeedWorld, staffPin: string | undefined): Promise<void> {
  const { userDb, unitId, deps, asSystem, read } = world;
  const staff = await read((tx) =>
    listStaffMembers(tx, { includeInactive: true }, null, ORG_LIST_LIMIT),
  );
  let jasna = staff.staffMembers.find((member) => member.name === DEMO_HOUSEKEEPER);
  if (jasna === undefined) {
    if (staffPin === undefined || staffPin === '') {
      console.info(`Seed: BI_DEV_STAFF_PIN is not set, so "${DEMO_HOUSEKEEPER}" was not created.`);
      return;
    }
    const pin = parsePin(staffPin);
    // The reason only. A PIN is never printed.
    if (!isOk(pin))
      throw new Error(`Seed: BI_DEV_STAFF_PIN is not a valid PIN (${pin.error.reason}).`);
    jasna = must(
      `staff member "${DEMO_HOUSEKEEPER}"`,
      await asSystem(() =>
        createStaffMember(userDb, {
          name: DEMO_HOUSEKEEPER,
          pin: pin.value,
          businessUnitIds: [unitId],
        }),
      ),
    );
    console.info(`Seed: created staff member "${DEMO_HOUSEKEEPER}" at "${HOTEL}".`);
  }
  const attendant = jasna.id;
  const board = await read((tx) => readHousekeepingBoard(tx, deps, unitId));
  const unassigned = (board?.tasks ?? []).filter(
    (entry) =>
      entry.task.assigneeStaffMemberId === null &&
      (entry.task.status === 'pending' || entry.task.status === 'in-progress'),
  );
  for (const entry of unassigned) {
    must(
      `room ${entry.roomNumber} for "${DEMO_HOUSEKEEPER}"`,
      await asSystem(() =>
        assignHousekeepingTask(userDb, deps, {
          businessUnitId: unitId,
          taskId: entry.task.id,
          staffMemberId: attendant,
        }),
      ),
    );
  }
  console.info(
    `Seed: gave "${DEMO_HOUSEKEEPER}" ${unassigned.length} rooms to clean that nobody had.`,
  );

  const toDo = (entry: { task: { status: string } }) =>
    entry.task.status === 'pending' || entry.task.status === 'in-progress';
  const hasOne =
    unassigned.length > 0 ||
    (board?.tasks ?? []).some(
      (entry) => entry.task.assigneeStaffMemberId === attendant && toDo(entry),
    );
  if (hasOne) return;
  // From the top floor down, so that the rooms the reception sells first stay ready.
  const rooms = (await read((tx) => readRoomBoard(tx, deps, unitId)))?.rooms ?? [];
  const spare = [...rooms]
    .reverse()
    .find(
      (entry) =>
        (entry.status === 'clean' || entry.status === 'inspected') &&
        entry.guest === null &&
        (entry.next === null || entry.next.arrival.getTime() > world.today.getTime()),
    );
  if (spare === undefined) return;
  must(
    `room ${spare.room.number} to clean`,
    await asSystem(() =>
      setRoomHousekeepingStatus(userDb, deps, {
        businessUnitId: unitId,
        roomId: spare.room.id,
        status: 'dirty',
      }),
    ),
  );
  const task = (await read((tx) => readHousekeepingBoard(tx, deps, unitId)))?.tasks.find(
    (entry) => entry.task.roomId === spare.room.id && toDo(entry),
  );
  if (task === undefined) throw new Error(`Seed: room ${spare.room.number} got no cleaning task.`);
  must(
    `room ${spare.room.number} for "${DEMO_HOUSEKEEPER}"`,
    await asSystem(() =>
      assignHousekeepingTask(userDb, deps, {
        businessUnitId: unitId,
        taskId: task.task.id,
        staffMemberId: attendant,
      }),
    ),
  );
  console.info(
    `Seed: nobody had left a room to clean, so room ${spare.room.number} needs one and is "${DEMO_HOUSEKEEPER}"'s.`,
  );
}

/** What the two halves of the seed below share. `setClock` moves the clock the services read. */
type SeedWorld = {
  userDb: Database;
  unitId: BusinessUnitId;
  timeZone: TimeZone;
  now: Date;
  /** The hotel's own calendar date. */
  today: Date;
  deps: AccommodationDeps;
  tillDeps: TillDeps;
  setClock: (to: Date) => void;
  asSystem: <T>(fn: () => Promise<T>) => Promise<T>;
  read: <T>(fn: (tx: TenantTx) => Promise<T>) => Promise<T>;
};

/** A calendar date at an hour of it. Hours are UTC; the hotel is an hour or two ahead, the same day. */
const at = (date: Date, hour: number) => new Date(date.getTime() + hour * 60 * 60 * 1000);

/**
 * Eight weeks of the hotel's past (`HISTORY_DAYS`), made once with the
 * reservations around today: guests who arrived from two months ago and
 * left by yesterday, about as many on a day as a city hotel of this
 * size has, more at the weekend. Each is taken a few days before it
 * arrives, with the clock set to that morning, and a few are cancelled
 * or never come. The walk forward (`walkStaysForward`) then checks them
 * in and out in order and the reception takes each payment, so the
 * hotel has two months of invoices, revenue and occupancy. A fixed
 * sequence, so every reset gives the same past.
 */
async function makeHistory(
  world: SeedWorld,
  typeIds: ReadonlyMap<RoomTypeName, RoomTypeId>,
  planIds: readonly RatePlanId[],
): Promise<void> {
  const { userDb, unitId, today, deps, asSystem } = world;
  const next = sequence(1956);
  const pick = <T>(list: readonly T[]): T => {
    const item = list[Math.floor(next() * list.length)];
    if (item === undefined) throw new Error('Seed: an empty list to pick from.');
    return item;
  };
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
  for (let ago = HISTORY_DAYS; ago >= 2; ago -= 1) {
    const arrival = new Date(today.getTime() - ago * DAY_MS);
    const arrivals = HISTORY_ARRIVALS_BY_WEEKDAY[arrival.getUTCDay()] ?? 5;
    for (let k = 0; k < arrivals; k += 1) {
      // One to four nights, and gone by yesterday.
      const nights = Math.min(1 + Math.floor(next() * 4), ago - 1);
      const departure = new Date(arrival.getTime() + nights * DAY_MS);
      const typeName = pick(typeOrder);
      const type = ROOM_TYPES.find((t) => t.name === typeName);
      const roomTypeId = typeIds.get(typeName);
      if (type === undefined || roomTypeId === undefined) {
        throw new Error('Seed: a room type is missing.');
      }
      const adults = 1 + Math.floor(next() * Math.min(2, type.capacity));
      const children = type.capacity > adults && next() < 0.3 ? 1 : 0;
      const ratePlanId = pick(planIds);
      const guestName = pick(GUESTS);
      const channel = pick(CHANNELS);
      const requests = pick(REQUESTS);
      const takenOn = new Date(arrival.getTime() - (1 + Math.floor(next() * 14)) * DAY_MS);
      const fate = next();

      world.setClock(at(takenOn, 9));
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
        throw new Error(`Seed: a reservation of the past failed: ${created.error.kind}`);
      }
      made += 1;
      const status: ReservationStatusChange =
        fate < 0.08 ? 'cancelled' : fate < 0.12 ? 'no-show' : 'confirmed';
      world.setClock(status === 'no-show' ? at(arrival, 22) : at(takenOn, 15));
      must(
        `status ${status}`,
        await asSystem(() =>
          changeReservationStatus(userDb, deps, {
            businessUnitId: unitId,
            id: created.value.reservation.id,
            status,
          }),
        ),
      );
      tally[status] = (tally[status] ?? 0) + 1;
    }
  }
  world.setClock(world.now);
  const parts = Object.entries(tally)
    .map(([status, count]) => `${count} ${status}`)
    .join(', ');
  console.info(
    `Seed: made ${made} reservations of the last ${HISTORY_DAYS} days at "${HOTEL}" (${parts}); ${noRoom} more found no room free.`,
  );
}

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
 *   - a guest whose departure date has passed leaves that day at
 *     10:00 and the room is cleaned at noon. **Leaving is paying**:
 *     the bill is paid at the reception (`desk`), which ends the stay.
 *     One stay in seven, and every stay when there is no desk to pay
 *     at, leaves with a note instead and is still to invoice;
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
async function walkStaysForward(world: SeedWorld, desk: Desk | null): Promise<void> {
  const { userDb, unitId, now, today, deps, asSystem, read } = world;
  const yesterday = new Date(today.getTime() - DAY_MS);

  const due: ReservationDetails[] = [];
  const guests = guestEntry(world);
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
    /** The reservation's number: what the seed decides a stay's fate by. */
    number: number;
  };
  const steps: Step[] = [];
  for (const { reservation: r } of due) {
    const base = { id: r.id, roomId: r.roomId, number: r.number };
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
  let paid = 0;
  let unpaid = 0;
  // A guest leaves without paying: a company's stay, or no desk to pay at.
  const leave = (step: Step, unpaidReason: string) =>
    asSystem(() =>
      checkOutGuest(userDb, deps, { businessUnitId: unitId, id: step.id, unpaidReason }),
    );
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
      // A company's stay is still to invoice only while it is recent: older ones were invoiced since.
      const recent = now.getTime() - step.when.getTime() < COMPANY_STAYS_OPEN_DAYS * DAY_MS;
      if (desk === null || (step.number % 7 === 3 && recent)) {
        result = await leave(step, desk === null ? LEFT_UNPAID.noDesk : LEFT_UNPAID.company);
        if (isOk(result)) unpaid += 1;
      } else {
        const settled = await desk.settle(
          step.id,
          step.when,
          step.number % 3 === 0 ? 'cash' : 'card',
        );
        // Too soon after the register's last receipt to be before now: the guest stays in.
        if (settled === 'later') continue;
        if (settled === 'paid') {
          paid += 1;
          result = { kind: 'ok', value: null };
        } else {
          // Nothing to pay, or the reception cannot take it: the guest leaves all the same.
          world.setClock(step.when);
          result = await leave(step, LEFT_UNPAID.noDesk);
          if (isOk(result)) unpaid += 1;
        }
      }
    } else {
      result = await asSystem(() => checkInGuest(userDb, deps, input));
      if (!isOk(result) && result.error.kind === 'RoomNotReady') {
        // The seed is the housekeeping too.
        await clean(step.roomId);
        result = await asSystem(() => checkInGuest(userDb, deps, input));
      }
      // The reception enters the guests at check-in, from their documents.
      const details = due.find((entry) => entry.reservation.id === step.id);
      if (isOk(result) && details !== undefined) await guests.enter(details);
    }
    if (isOk(result)) done[step.what] += 1;
    else refused[result.error.kind] = (refused[result.error.kind] ?? 0) + 1;
  }
  world.setClock(now);

  if (steps.length === 0) return;
  guests.report();
  const skipped = Object.entries(refused)
    .map(([kind, count]) => `${count} ${kind}`)
    .join(', ');
  console.info(
    `Seed: at "${HOTEL}" checked in ${done['check-in']}, checked out ${done['check-out']} (${paid} paid at the reception, ${unpaid} left with the bill open), cleaned ${done.clean} rooms${skipped === '' ? '' : `; refused: ${skipped}`}.`,
  );
  if (desk === null && unpaid > 0) {
    console.info(
      'Seed: nobody could take a payment (BI_DEV_STAFF_PIN is not set, or the reception has no register), ' +
        'so those stays are listed as still to invoice.',
    );
  }
}

/**
 * The guests of the stays the walk checks in, entered at the moment of
 * check-in as a reception would (ADR 0027), so they are reported to the
 * register while the stay is in the house and again when it leaves.
 * The person who booked is the first; who travels with them shares the
 * surname, and a child is between three and sixteen on arrival (so some
 * pay half the tourist tax and the youngest none). Particulars come from
 * fixed tables and a fixed sequence: the same people after every reset.
 * Every document number is the seed's own and unique, so the register
 * never takes two arrivals for one person. All of it is invented.
 */
function guestEntry(world: SeedWorld): {
  enter: (details: ReservationDetails) => Promise<void>;
  report: () => void;
} {
  const { userDb, unitId, deps, asSystem } = world;
  const next = sequence(2771);
  let documents = 0;
  let entered = 0;
  const refused: Record<string, number> = {};
  const yearsBefore = (arrival: Date, years: number) => {
    const born = new Date(arrival.getTime());
    born.setUTCFullYear(born.getUTCFullYear() - years);
    born.setUTCDate(1 + Math.floor(next() * 28));
    born.setUTCMonth(Math.floor(next() * 12));
    return born;
  };
  return {
    async enter(details) {
      const r = details.reservation;
      const booker = GUEST_ORIGINS[r.guestName as (typeof GUESTS)[number]];
      if (booker === undefined) return;
      const [given = r.guestName, ...rest] = r.guestName.split(' ');
      const surname = rest.join(' ') || given;
      const people = r.adults + r.children;
      for (let n = 0; n < people; n += 1) {
        const child = n >= r.adults;
        const sex = n === 0 ? booker.sex : next() < 0.5 ? 'female' : 'male';
        const names = COMPANIONS[sex];
        const givenName = n === 0 ? given : (names[Math.floor(next() * names.length)] ?? names[0]);
        const age = child ? 3 + Math.floor(next() * 14) : 24 + Math.floor(next() * 46);
        documents += 1;
        const domestic = booker.country === 'HRV';
        const added = await asSystem(() =>
          addStayGuest(userDb, deps, {
            businessUnitId: unitId,
            reservationId: r.id,
            particulars: {
              givenName,
              surname,
              sex,
              dateOfBirth: yearsBefore(r.arrival, age),
              countryOfBirth: booker.country,
              cityOfBirth: booker.city,
              citizenship: booker.country,
              countryOfResidence: booker.country,
              cityOfResidence: booker.city,
              residenceAddress: null,
              documentType: domestic && !child ? 'identity-card' : 'passport',
              documentNumber: `${domestic && !child ? '1' : 'P'}${String(documents).padStart(8, '0')}`,
              taxExemption: null,
            },
          }),
        );
        if (isOk(added)) entered += 1;
        else refused[added.error.kind] = (refused[added.error.kind] ?? 0) + 1;
      }
    },
    report() {
      const skipped = Object.entries(refused)
        .map(([kind, count]) => `${count} ${kind}`)
        .join(', ');
      console.info(
        `Seed: entered ${entered} guests of the stays checked in at "${HOTEL}" (invented particulars)${skipped === '' ? '' : `; refused: ${skipped}`}.`,
      );
    },
  };
}

/**
 * The reception, when it can take a payment: its register, and the demo
 * receptionist, whom `seed-till-demo.ts` makes when the PIN is set.
 */
type Desk = {
  /**
   * Take the payment of a stay's bill at `when`, or as soon after the
   * register's last receipt as a receipt may be: on one register a
   * higher number never has an earlier time. `'later'` when that would
   * be in the future; anything else is why it was refused.
   */
  settle(
    id: RoomReservationId,
    when: Date,
    paymentMethod: InvoicePaymentMethod,
  ): Promise<'paid' | 'later' | string>;
  /** Count out the drawer of a day that is over, and leave a shift open for today. */
  finish(): Promise<void>;
};

/**
 * Who takes the payments, and how the drawer is kept:
 *
 *   - a shift is opened in the morning of the first payment of a day,
 *     with a float, and counted out that evening with what the cash
 *     payments put into it, so no closing has a difference;
 *   - a shift somebody else left open is used as it is and never
 *     closed here: that drawer is theirs to count;
 *   - when the walk is done, a shift is open for today.
 *
 * `null` when there is nobody to take a payment.
 */
async function openDesk(world: SeedWorld, staffPin: string | undefined): Promise<Desk | null> {
  const { userDb, unitId, timeZone, now, today, deps, tillDeps, asSystem, read } = world;

  const registers = await read((tx) =>
    describeTillRegisters(tx, tillDeps, unitId, { includeInactive: false }),
  );
  const register = registers[0]?.register;
  const staff = await read((tx) =>
    listStaffMembers(tx, { includeInactive: false }, null, ORG_LIST_LIMIT),
  );
  const receptionist = staff.staffMembers.find((s) => s.name === RECEPTION.waiter.name);
  // seedTillDemo has already said why, if the PIN is not one.
  const pin = staffPin === undefined || staffPin === '' ? null : parsePin(staffPin);
  if (register === undefined || receptionist === undefined || pin === null || !isOk(pin)) {
    return null;
  }

  // The last thing that happened at the register: nothing here is dated before it.
  const newest = await read((tx) =>
    listReceipts(tx, unitId, { tillRegisterId: register.id }, null, 1),
  );
  const found = await read((tx) => findOpenTillShift(tx, register.id));
  let last = Math.max(
    newest.receipts[0]?.issuedAt.getTime() ?? 0,
    found === null ? 0 : found.openedAt.getTime(),
  );
  let shift: { id: TillShiftId; day: Date; cash: bigint; mine: boolean } | null =
    found === null
      ? null
      : { id: found.id, day: localCalendarDateOf(found.openedAt, timeZone), cash: 0n, mine: false };
  let session: { token: string; from: number } | null = null;

  const notBeforeLast = (when: Date) => new Date(Math.max(when.getTime(), last + MINUTE_MS));
  // A log-in lasts sixteen hours, so the receptionist logs in again for another day.
  const tokenAt = async (when: Date): Promise<string> => {
    const age = session === null ? -1 : when.getTime() - session.from;
    if (session !== null && age >= 0 && age < 15 * 60 * MINUTE_MS) return session.token;
    world.setClock(when);
    const started = must(
      `log-in of ${receptionist.name} (is BI_DEV_STAFF_PIN their PIN?)`,
      await asSystem(() =>
        startStaffSession(
          userDb,
          { clock: tillDeps.clock },
          { businessUnitId: unitId, staffMemberId: receptionist.id, pin: pin.value },
        ),
      ),
    );
    if (session !== null) {
      const old = session.token;
      await asSystem(() => endStaffSession(userDb, { businessUnitId: unitId, token: old }));
    }
    session = { token: started.token, from: when.getTime() };
    return started.token;
  };
  const countOut = async (): Promise<void> => {
    if (shift === null || !shift.mine) return;
    const { id, cash, day } = shift;
    const when = notBeforeLast(at(day, 21));
    const token = await tokenAt(when);
    world.setClock(when);
    must(
      'closing the reception shift',
      await asSystem(() =>
        closeTillShift(userDb, tillDeps, {
          businessUnitId: unitId,
          staffSessionToken: token,
          shiftId: id,
          countedCash: cash,
        }),
      ),
    );
    last = when.getTime();
    shift = null;
  };
  /** A shift is open at `when`: the one that is, or a new one from that morning. */
  const countIn = async (when: Date): Promise<void> => {
    const day = localCalendarDateOf(when, timeZone);
    if (shift?.mine && shift.day.getTime() < day.getTime()) await countOut();
    if (shift !== null) return;
    const morning = notBeforeLast(at(day, 6));
    const openAt = morning.getTime() > when.getTime() ? when : morning;
    const token = await tokenAt(openAt);
    world.setClock(openAt);
    const opened = must(
      'opening the reception shift',
      await asSystem(() =>
        openTillShift(userDb, tillDeps, {
          businessUnitId: unitId,
          staffSessionToken: token,
          tillRegisterId: register.id,
          openingFloat: FLOAT,
        }),
      ),
    );
    last = openAt.getTime();
    shift = { id: opened.id, day, cash: FLOAT, mine: true };
  };

  return {
    async settle(id, when, paymentMethod) {
      const moment = notBeforeLast(when);
      if (moment.getTime() > now.getTime()) return 'later';
      await countIn(moment);
      const token = await tokenAt(moment);
      world.setClock(moment);
      const paid = await asSystem(() =>
        payStayBill(userDb, deps, {
          businessUnitId: unitId,
          reservationId: id,
          bill: 1,
          paymentMethod,
          tillRegisterId: register.id,
          staffSessionToken: token,
          clientRequestId: randomUUID(),
        }),
      );
      if (!isOk(paid)) {
        return paid.error.kind === 'ReceiptRefused' ? paid.error.error.kind : paid.error.kind;
      }
      last = moment.getTime();
      if (shift !== null && paymentMethod === 'cash') {
        shift = { ...shift, cash: shift.cash + paid.value.invoice.total.amount };
      }
      return 'paid';
    },
    async finish() {
      if (shift?.mine && shift.day.getTime() < today.getTime()) await countOut();
      // Today's drawer, so that a payment can be taken from the web app at once.
      const morning = notBeforeLast(at(today, 6));
      await countIn(morning.getTime() > now.getTime() ? now : morning);
      if (session !== null) {
        const { token } = session;
        await asSystem(() => endStaffSession(userDb, { businessUnitId: unitId, token }));
      }
      world.setClock(now);
    },
  };
}

/**
 * What a guest's bill is worked out from.
 *
 *   - Tax classes for the hotel's company, each only if a class of
 *     that name is not there.
 *   - An account for the tourist tax owed on, if the chart has none
 *     under that code: collected from the guest and passed on, so a
 *     liability and nobody's revenue.
 *   - The venue's bill settings, **only while it has none**: a later
 *     run does not overwrite what someone set by hand. Settings from
 *     before invoices existed get the tourist tax account and are
 *     otherwise left as they are.
 */
async function seedBillSettings(world: SeedWorld, legalEntityId: LegalEntityId): Promise<void> {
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

  let touristTaxAccountId: AccountId;
  const account = await read((tx) =>
    findAccountByCode(tx, legalEntityId, TOURIST_TAX_ACCOUNT.code),
  );
  if (account !== null) {
    touristTaxAccountId = account.id;
  } else {
    const parent = await read((tx) =>
      findAccountByCode(tx, legalEntityId, TOURIST_TAX_ACCOUNT.parentCode),
    );
    const created = must(
      `account ${TOURIST_TAX_ACCOUNT.code}`,
      await asSystem(() =>
        createAccount(userDb, {
          legalEntityId,
          code: TOURIST_TAX_ACCOUNT.code,
          name: TOURIST_TAX_ACCOUNT.name,
          accountType: 'liability',
          ...(parent === null ? {} : { parentId: parent.id }),
        }),
      ),
    );
    touristTaxAccountId = created.id;
    console.info(`Seed: created account ${created.code} "${created.name}".`);
  }

  const settings = await read((tx) => getBillSettings(tx, unitId));
  if (settings !== null && settings.touristTaxAccountId === null) {
    must(
      'bill settings',
      await asSystem(() =>
        setBillSettings(userDb, deps, {
          businessUnitId: unitId,
          roomTaxClassId: settings.roomTaxClassId,
          departmentTaxClasses: settings.departmentTaxClasses,
          touristTaxSummer: settings.touristTaxSummer,
          touristTaxWinter: settings.touristTaxWinter,
          touristTaxAccountId,
          metadata: settings.metadata,
        }),
      ),
    );
    console.info(`Seed: "${HOTEL}" now says which account the tourist tax is owed to.`);
  }
  if (settings === null) {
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
          touristTaxAccountId,
        }),
      ),
    );
    console.info(
      `Seed: set the bill settings of "${HOTEL}" (placeholder tax classes and tourist tax).`,
    );
  }
}

/**
 * A few charges on the bills of guests in the house, **only while the
 * hotel has no charge at all**.
 */
async function seedCharges(world: SeedWorld): Promise<void> {
  const { userDb, unitId, deps, asSystem, read } = world;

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
