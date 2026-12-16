import { randomUUID } from 'node:crypto';
import { MAX_LIST_LIMIT as CATALOG_LIST_LIMIT, articleLookup, listArticles } from '@bi/catalog';
import {
  type ArticleId,
  type BusinessUnitId,
  type Result,
  SYSTEM_ACTOR_ID,
  type TimeZone,
  businessDateOf,
  isOk,
  runWithTenantContext,
} from '@bi/core';
import { type Database, type TenantTx, withExplicitTenant } from '@bi/db';
import {
  accountLookup,
  cashRegisterLookup,
  ledgerPosting,
  legalEntityLookup,
  taxClassLookup,
} from '@bi/financial';
import {
  MAX_LIST_LIMIT as ORG_LIST_LIMIT,
  type Pin,
  businessUnitLookup,
  endStaffSession,
  listStaffMembers,
  parsePin,
  staffSessionLookup,
  startStaffSession,
} from '@bi/org';
import { MAX_LIST_LIMIT as FLOOR_LIST_LIMIT, addToTab, listDiningTables } from '@bi/table-service';
import {
  type TillDeps,
  cancelReceipt,
  closeTillShift,
  createReceiptIssuing,
  createSimulatedFiscalization,
  describeTillRegisters,
  issueReceipt,
  listReceipts,
  openTillShift,
} from '@bi/till';

/**
 * Development data: eight weeks of trading for each demo venue, so that
 * the screens which compare today with last week, or add up a period,
 * have something to show on a fresh database, and the owner has two
 * venues to compare.
 *
 * Every day before today gets one till shift, opened and closed by the
 * venue's demo waiter, and its sales, paid in cash or by card, now and
 * then one cancelled a few minutes later. The venues trade differently
 * (`PROFILES`): the cafe in town is busy in the morning and late
 * afternoon; the hotel's bar has fewer guests who spend more, most of
 * them in the evening; the hotel's restaurant serves breakfast and is
 * busiest at lunch and dinner. Today is left alone, with no open shift,
 * so that the first sale of the day can be rung up by hand; only the
 * restaurant is left with three tables whose bills are open.
 *
 * Nothing is inserted directly. Each sale goes through the till's own
 * services with the clock set to its moment, so it has a real number,
 * tax lines, a ledger entry and a place in its shift's totals, and the
 * owner's overview shows the revenue.
 *
 * The same every time: the sales come from a fixed pattern, not from
 * chance, so figures seen once are the figures seen again after a reset.
 *
 * It runs only for a register that has issued nothing. A receipt's
 * number rises with its time, so a past cannot be put behind receipts
 * that already exist; and a run that was interrupted is not continued.
 * Reset the local database to get the history again.
 */

/** Eight weeks: the screens look at the last 28 completed days and compare them with the 28 before. */
const DAYS = 56;
const FLOAT = 5000n;
const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;

/** How one venue trades. Names are those of `DEMO_VENUES` in `./seed-till-demo.ts`. */
type Profile = {
  venue: string;
  waiter: string;
  /** Sales on a weekday, on a Friday or Saturday, and on a Sunday, before a little variation. */
  salesPerDay: { weekday: number; fridayOrSaturday: number; sunday: number };
  /** How busy each hour is, relative to the others. All between 07:00 and 22:59. */
  hourWeights: ReadonlyArray<readonly [hour: number, weight: number]>;
  /** What people order at an hour, by article name; a name listed twice is ordered twice as often. */
  ordersAt: (hour: number) => readonly string[];
  /** Makes this venue's pattern its own. */
  seed: number;
  /**
   * Tables left with a bill open, by table label and what is on it, so a
   * floor has something on it. Opened once, by the run that makes the
   * history, at the time of the run.
   */
  openTables?: ReadonlyArray<{
    table: string;
    order: ReadonlyArray<readonly [article: string, quantity: number]>;
  }>;
};

const PROFILES: readonly Profile[] = [
  {
    venue: 'Caffe bar Centar',
    waiter: 'Ana (demo)',
    salesPerDay: { weekday: 52, fridayOrSaturday: 80, sunday: 65 },
    hourWeights: [
      [7, 6],
      [8, 10],
      [9, 10],
      [10, 8],
      [11, 6],
      [12, 5],
      [13, 5],
      [14, 4],
      [15, 4],
      [16, 5],
      [17, 6],
      [18, 6],
      [19, 5],
      [20, 5],
      [21, 4],
      [22, 3],
    ],
    // Mornings are coffee, evenings beer.
    ordersAt: (hour) =>
      hour < 11
        ? ['Espresso', 'Espresso', 'Cappuccino', 'Cappuccino', 'Sok od naranče', 'Sendvič']
        : hour < 17
          ? ['Espresso', 'Cappuccino', 'Sok od naranče', 'Sendvič', 'Sendvič', 'Točeno pivo 0,5']
          : ['Točeno pivo 0,5', 'Točeno pivo 0,5', 'Točeno pivo 0,5', 'Sok od naranče', 'Espresso'],
    seed: 20261200,
  },
  {
    venue: 'Lobby bar',
    waiter: 'Ivan (demo)',
    salesPerDay: { weekday: 24, fridayOrSaturday: 40, sunday: 28 },
    hourWeights: [
      [7, 4],
      [8, 6],
      [9, 5],
      [10, 3],
      [11, 2],
      [12, 3],
      [13, 3],
      [14, 2],
      [15, 2],
      [16, 3],
      [17, 5],
      [18, 7],
      [19, 9],
      [20, 10],
      [21, 9],
      [22, 6],
    ],
    // Hotel guests: coffee before they leave, wine and cocktails when they are back.
    ordersAt: (hour) =>
      hour < 11
        ? ['Espresso', 'Espresso', 'Cappuccino', 'Cappuccino', 'Club sendvič']
        : hour < 17
          ? ['Espresso', 'Cappuccino', 'Club sendvič', 'Club sendvič', 'Graševina 0,1']
          : [
              'Gin tonic',
              'Gin tonic',
              'Graševina 0,1',
              'Graševina 0,1',
              'Club sendvič',
              'Espresso',
            ],
    seed: 20261300,
  },
  {
    venue: 'Restoran Dunav',
    waiter: 'Luka (demo)',
    salesPerDay: { weekday: 34, fridayOrSaturday: 58, sunday: 50 },
    hourWeights: [
      [7, 2],
      [8, 3],
      [9, 2],
      [11, 2],
      [12, 9],
      [13, 10],
      [14, 6],
      [15, 2],
      [17, 2],
      [18, 6],
      [19, 10],
      [20, 9],
      [21, 5],
      [22, 2],
    ],
    // Breakfast for the hotel's guests, then lunch and dinner.
    ordersAt: (hour) =>
      hour < 11
        ? ['Kajgana s pršutom', 'Kajgana s pršutom', 'Espresso', 'Espresso', 'Mineralna voda 0,25']
        : hour < 17
          ? [
              'Riblja juha',
              'Fiš paprikaš',
              'Čobanac',
              'Pohani odrezak',
              'Pohani odrezak',
              'Mineralna voda 0,25',
              'Točeno pivo 0,5',
              'Palačinke',
            ]
          : [
              'Salata od hobotnice',
              'Fiš paprikaš',
              'Šaran na rašljama',
              'Čobanac',
              'Graševina 0,2',
              'Graševina 0,2',
              'Orahnjača',
              'Palačinke',
              'Točeno pivo 0,5',
            ],
    seed: 20261400,
    openTables: [
      {
        table: '3',
        order: [
          ['Fiš paprikaš', 2],
          ['Graševina 0,2', 2],
        ],
      },
      {
        table: '7',
        order: [
          ['Čobanac', 3],
          ['Pohani odrezak', 2],
          ['Točeno pivo 0,5', 4],
          ['Mineralna voda 0,25', 1],
        ],
      },
      {
        table: 'T2',
        order: [
          ['Palačinke', 2],
          ['Espresso', 2],
        ],
      },
    ],
  },
];

function must<T, E>(what: string, result: Result<T, E>): T {
  if (!isOk(result)) {
    throw new Error(`Seed: ${what} failed: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

/** A small fixed sequence of numbers in [0, 1): the same for the same seed (mulberry32). */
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

/** The local clock hour of a moment in a time zone. */
function localHour(moment: Date, timeZone: TimeZone): number {
  return Number(
    new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(
      moment,
    ),
  );
}

/** The moment at which a venue's clock shows `hour:minute` on a calendar date (given at UTC midnight). */
function localMoment(date: Date, hour: number, minute: number, timeZone: TimeZone): Date {
  const guess = new Date(date.getTime() + (hour * 60 + minute) * MINUTE);
  // The guess reads the wall time as UTC; move it by how far the zone is from UTC at that moment.
  let offsetHours = localHour(guess, timeZone) - hour;
  if (offsetHours > 12) offsetHours -= 24;
  if (offsetHours < -12) offsetHours += 24;
  return new Date(guess.getTime() - offsetHours * 60 * MINUTE);
}

type Line = { articleId: ArticleId; quantity: number };
type Event =
  | { at: Date; kind: 'sale'; key: number; paymentMethod: 'cash' | 'card'; lines: Line[] }
  | { at: Date; kind: 'cancel'; key: number };

export async function seedTillHistory(
  userDb: Database,
  tenantId: string,
  unitIds: ReadonlyMap<string, BusinessUnitId>,
  staffPin: string | undefined,
  now: Date,
): Promise<void> {
  if (staffPin === undefined || staffPin === '') {
    console.info('Seed: BI_DEV_STAFF_PIN is not set, so no sales history was made.');
    return;
  }
  const parsedPin = parsePin(staffPin);
  if (!isOk(parsedPin)) return; // seedTillDemo has already said why.
  for (const profile of PROFILES) {
    const unitId = unitIds.get(profile.venue);
    if (unitId === undefined) continue;
    await seedVenueHistory(userDb, tenantId, unitId, profile, parsedPin.value, now);
  }
}

async function seedVenueHistory(
  userDb: Database,
  tenantId: string,
  unitId: BusinessUnitId,
  profile: Profile,
  pin: Pin,
  now: Date,
): Promise<void> {
  const VENUE = profile.venue;

  const asSystem = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithTenantContext({ tenantId, userId: SYSTEM_ACTOR_ID, roles: [] }, fn);
  const read = <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> =>
    withExplicitTenant(userDb, tenantId, SYSTEM_ACTOR_ID, fn);

  // The clock every service reads. It is moved to the moment of each event.
  let moment = now;
  const clock = () => moment;
  const deps: TillDeps = {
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

  const unit = await read((tx) => businessUnitLookup.findBusinessUnit(tx, unitId));
  const registers = await read((tx) =>
    describeTillRegisters(tx, deps, unitId, { includeInactive: false }),
  );
  const register = registers[0]?.register;
  const staffPage = await read((tx) =>
    listStaffMembers(tx, { includeInactive: false }, null, ORG_LIST_LIMIT),
  );
  const waiter = staffPage.staffMembers.find((s) => s.name === profile.waiter);
  if (unit === null || register === undefined || waiter === undefined) {
    console.info(`Seed: "${VENUE}" is not ready to sell, so it got no sales history.`);
    return;
  }

  const issued = await read((tx) =>
    listReceipts(tx, unitId, { tillRegisterId: register.id }, null, 1),
  );
  if (issued.receipts.length > 0) {
    console.info(
      `Seed: the register of "${VENUE}" has receipts already; its sales history was left as it is.`,
    );
    return;
  }

  const articlePage = await read((tx) =>
    listArticles(tx, unitId, { includeInactive: false }, null, CATALOG_LIST_LIMIT),
  );
  const articleIds = new Map(articlePage.articles.map((a) => [a.name, a.id]));
  const pick = (names: readonly string[], random: () => number): ArticleId => {
    const name = names[Math.floor(random() * names.length)] ?? '';
    const id = articleIds.get(name);
    if (id === undefined)
      throw new Error(`Seed: article "${name}" is missing from the price list.`);
    return id;
  };

  const logIn = async (): Promise<string> => {
    const started = must(
      `log-in of ${profile.waiter} (is BI_DEV_STAFF_PIN their PIN?)`,
      await asSystem(() =>
        startStaffSession(
          userDb,
          { clock },
          { businessUnitId: unitId, staffMemberId: waiter.id, pin },
        ),
      ),
    );
    return started.token;
  };

  const today = businessDateOf(now, unit.timeZone, unit.businessDayStartHour);
  const totalWeight = profile.hourWeights.reduce((sum, [, weight]) => sum + weight, 0);
  let receiptCount = 0;

  for (let back = DAYS; back >= 1; back -= 1) {
    const date = new Date(today.getTime() - back * DAY_MS);
    const at = (hour: number, minute: number) => localMoment(date, hour, minute, unit.timeZone);
    const random = sequence(profile.seed + back);
    const weekday = date.getUTCDay(); // 0 Sunday ... 6 Saturday
    const base =
      weekday === 5 || weekday === 6
        ? profile.salesPerDay.fridayOrSaturday
        : weekday === 0
          ? profile.salesPerDay.sunday
          : profile.salesPerDay.weekday;
    const sales = base + Math.floor(random() * 14) - 6;

    const events: Event[] = [];
    for (let key = 0; key < sales; key += 1) {
      let point = random() * totalWeight;
      let hour = 7;
      for (const [candidate, weight] of profile.hourWeights) {
        hour = candidate;
        point -= weight;
        if (point < 0) break;
      }
      const minute = Math.floor(random() * 60);
      const menu = profile.ordersAt(hour);
      const lines = new Map<ArticleId, number>();
      const lineCount = 1 + Math.floor(random() * 3);
      for (let n = 0; n < lineCount; n += 1) {
        const articleId = pick(menu, random);
        lines.set(articleId, (lines.get(articleId) ?? 0) + 1 + Math.floor(random() * 2));
      }
      const saleAt = at(hour, minute);
      events.push({
        at: saleAt,
        kind: 'sale',
        key,
        paymentMethod: random() < 0.55 ? 'cash' : 'card',
        lines: [...lines].map(([articleId, quantity]) => ({ articleId, quantity })),
      });
      // About one sale in forty is rung up wrongly and taken back a few minutes later.
      if (random() < 0.025) {
        events.push({ at: new Date(saleAt.getTime() + 3 * MINUTE), kind: 'cancel', key });
      }
    }
    events.sort((a, b) => a.at.getTime() - b.at.getTime() || a.key - b.key);

    // A staff session lasts sixteen hours at most, so the waiter logs in again in the afternoon.
    moment = at(6, 45);
    const morningToken = await logIn();
    moment = at(6, 50);
    const shift = must(
      'opening a shift',
      await asSystem(() =>
        openTillShift(userDb, deps, {
          businessUnitId: unitId,
          staffSessionToken: morningToken,
          tillRegisterId: register.id,
          openingFloat: FLOAT,
        }),
      ),
    );
    moment = at(15, 0);
    const afternoonToken = await logIn();
    const tokenAt = (time: Date) =>
      time.getTime() < at(15, 0).getTime() ? morningToken : afternoonToken;

    let cashInDrawer = FLOAT;
    const sold = new Map<
      number,
      { id: Parameters<typeof cancelReceipt>[2]['receiptId']; cash: bigint }
    >();
    for (const event of events) {
      moment = event.at;
      if (event.kind === 'sale') {
        const receipt = must(
          'a sale',
          await asSystem(() =>
            issueReceipt(userDb, deps, {
              businessUnitId: unitId,
              staffSessionToken: tokenAt(event.at),
              tillRegisterId: register.id,
              paymentMethod: event.paymentMethod,
              clientRequestId: randomUUID(),
              lines: event.lines,
            }),
          ),
        );
        const cash = event.paymentMethod === 'cash' ? receipt.receipt.total.amount : 0n;
        cashInDrawer += cash;
        sold.set(event.key, { id: receipt.receipt.id, cash });
        receiptCount += 1;
      } else {
        const original = sold.get(event.key);
        if (original === undefined) continue;
        must(
          'a cancellation',
          await asSystem(() =>
            cancelReceipt(userDb, deps, {
              businessUnitId: unitId,
              staffSessionToken: tokenAt(event.at),
              receiptId: original.id,
              reason: 'Wrong article',
              clientRequestId: randomUUID(),
            }),
          ),
        );
        cashInDrawer -= original.cash;
        receiptCount += 1;
      }
    }

    moment = at(23, 10);
    must(
      'closing a shift',
      await asSystem(() =>
        closeTillShift(userDb, deps, {
          businessUnitId: unitId,
          staffSessionToken: afternoonToken,
          shiftId: shift.id,
          countedCash: cashInDrawer,
        }),
      ),
    );
    await asSystem(() => endStaffSession(userDb, { businessUnitId: unitId, token: morningToken }));
    await asSystem(() =>
      endStaffSession(userDb, { businessUnitId: unitId, token: afternoonToken }),
    );
  }

  console.info(
    `Seed: made ${DAYS} days of trading for "${VENUE}": ${receiptCount} receipts, one closed shift a day. Today is left for you.`,
  );

  if (profile.openTables === undefined || profile.openTables.length === 0) return;
  // The bills are open now: a round put on each table at the time of the run.
  moment = now;
  const token = await logIn();
  const floorDeps = {
    clock,
    businessUnits: businessUnitLookup,
    staffSessions: staffSessionLookup,
    articles: articleLookup,
    receipts: createReceiptIssuing(deps),
  };
  const tablePage = await read((tx) =>
    listDiningTables(tx, unitId, { includeInactive: false }, null, FLOOR_LIST_LIMIT),
  );
  for (const entry of profile.openTables) {
    const table = tablePage.diningTables.find((t) => t.label === entry.table);
    if (table === undefined) throw new Error(`Seed: table "${entry.table}" is missing.`);
    must(
      `a round at table ${entry.table}`,
      await asSystem(() =>
        addToTab(userDb, floorDeps, {
          businessUnitId: unitId,
          staffSessionToken: token,
          diningTableId: table.id,
          clientRequestId: randomUUID(),
          lines: entry.order.map(([name, quantity]) => ({
            articleId: pick([name], () => 0),
            quantity,
          })),
        }),
      ),
    );
  }
  await asSystem(() => endStaffSession(userDb, { businessUnitId: unitId, token }));
  console.info(`Seed: left ${profile.openTables.length} tables at "${VENUE}" with a bill open.`);
}
