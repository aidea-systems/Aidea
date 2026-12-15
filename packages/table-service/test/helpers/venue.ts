import {
  articleLookup,
  catalogModule,
  createArticle,
  createArticleGroup,
  deactivateArticle,
} from '@bi/catalog';
import {
  type ArticleId,
  type BusinessUnitId,
  type DiningAreaId,
  type DiningTableId,
  type LegalEntityId,
  type StaffMemberId,
  type TillRegisterId,
  type TillShiftId,
  createModuleRegistry,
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
  type TableServiceDeps,
  createDiningArea,
  createDiningTable,
  tableServiceModule,
} from '../../src/index.js';
import { TS_TENANT_A, TS_TENANT_B, TS_USER_A, TS_USER_B } from './test-tenants.js';

/**
 * Fixtures for the table-service integration tests: `financial`, `org`,
 * `catalog` and `till` wired in the way the composition root wires
 * them, and a venue with tables built through their services. That is
 * why all four are devDependencies of this package while its production
 * code imports only the `-api` packages.
 */

export const OIB_COMPANY = '18683136487';
export const OIB_WAITER = '34567890125';
export const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';
export const PIN = '4821';

export type As = <T>(fn: () => Promise<T>) => Promise<T>;
export const asA: As = (fn) =>
  runWithTenantContext({ tenantId: TS_TENANT_A, userId: TS_USER_A, roles: [] }, fn);
export const asB: As = (fn) =>
  runWithTenantContext({ tenantId: TS_TENANT_B, userId: TS_USER_B, roles: [] }, fn);

const registry = createModuleRegistry([
  financialModule,
  orgModule,
  catalogModule,
  tillModule,
  tableServiceModule,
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
 * Table service's dependencies as `apps/api` supplies them: the real
 * catalog and org lookups, and the till's own `ReceiptIssuing` built
 * from the till's dependencies.
 */
export function tableServiceDeps(
  clock: TestClock,
  fiscalization?: FiscalizationPort,
): TableServiceDeps {
  return {
    clock: clock.read,
    businessUnits: businessUnitLookup,
    staffSessions: staffSessionLookup,
    articles: articleLookup,
    receipts: createReceiptIssuing(tillDeps(clock, fiscalization)),
  };
}

export function must<T, E>(
  what: string,
  r: { kind: 'ok'; value: T } | { kind: 'err'; error: E },
): T {
  if (r.kind !== 'ok') throw new Error(`fixture ${what}: ${JSON.stringify(r.error)}`);
  return r.value;
}

/** A staff member assigned to the given units, with the fixture PIN. `oib: null` leaves it out. */
export async function staffMember(
  db: Database,
  as: As,
  name: string,
  oibRaw: string | null,
  businessUnitIds: readonly BusinessUnitId[],
): Promise<StaffMemberId> {
  const pin = must('PIN', parsePin(PIN));
  const created = await as(() =>
    createStaffMember(db, {
      name,
      pin,
      businessUnitIds,
      // Every staff permission, as everyone held before they existed (ADR 0026).
      permissions: STAFF_PERMISSIONS,
      ...(oibRaw === null ? {} : { oib: must('OIB', parseOib(oibRaw)) }),
    }),
  );
  return must(`staff member ${name}`, created).id;
}

/** Log a staff member in at a unit and return the session token. */
export async function logIn(
  db: Database,
  as: As,
  clock: TestClock,
  businessUnitId: BusinessUnitId,
  staffMemberId: StaffMemberId,
): Promise<string> {
  const pin = must('PIN', parsePin(PIN));
  const started = await as(() =>
    startStaffSession(db, { clock: clock.read }, { businessUnitId, staffMemberId, pin }),
  );
  return must('staff session', started).token;
}

export async function diningArea(
  db: Database,
  as: As,
  businessUnitId: BusinessUnitId,
  name: string,
): Promise<DiningAreaId> {
  const created = await as(() =>
    createDiningArea(db, { businessUnits: businessUnitLookup }, { businessUnitId, name }),
  );
  return must(`area ${name}`, created).id;
}

export async function diningTable(
  db: Database,
  as: As,
  businessUnitId: BusinessUnitId,
  diningAreaId: DiningAreaId,
  label: string,
  seats = 4,
): Promise<DiningTableId> {
  const created = await as(() =>
    createDiningTable(
      db,
      { businessUnits: businessUnitLookup },
      { businessUnitId, diningAreaId, label, seats },
    ),
  );
  return must(`table ${label}`, created).id;
}

/** Take an article off sale. */
export async function takeOffSale(
  db: Database,
  as: As,
  businessUnitId: BusinessUnitId,
  articleId: ArticleId,
): Promise<void> {
  must(
    'deactivate article',
    await as(() =>
      deactivateArticle(db, { businessUnits: businessUnitLookup }, businessUnitId, articleId),
    ),
  );
}

/**
 * One company with one cafe that serves tables and is ready to sell:
 * chart accounts, till settings, premises `POSL1` with register `1`
 * attached to the cafe, two tax classes, three articles, a waiter with
 * an OIB who is logged in, a shift she has opened on the register, and
 * two areas with three tables.
 *
 *   Espresso     1.80  drinks (VAT 25 %, consumption tax 3 %)
 *   Pivo         3.50  drinks
 *   Sendvič      4.20  food   (VAT 13 %, no consumption tax)
 *
 *   Unutra: tables 1 and 2      Terasa: table T1
 */
export type Venue = {
  company: LegalEntityId;
  cafe: BusinessUnitId;
  tillRegisterId: TillRegisterId;
  shiftId: TillShiftId;
  espresso: ArticleId;
  beer: ArticleId;
  sandwich: ArticleId;
  waiter: StaffMemberId;
  token: string;
  inside: DiningAreaId;
  terrace: DiningAreaId;
  table1: DiningTableId;
  table2: DiningTableId;
  tableT1: DiningTableId;
};

export async function venue(db: Database, clock: TestClock): Promise<Venue> {
  const deps = tillDeps(clock);
  const bp = (value: number) => must(`rate ${value}`, parseBasisPoints(value));

  const company = must(
    'legal entity',
    await asA(() =>
      createLegalEntity(db, {
        name: 'Ugostiteljstvo d.o.o.',
        oib: must('OIB', parseOib(OIB_COMPANY)),
      }),
    ),
  ).id;
  const account = async (code: string, accountType: 'asset' | 'liability' | 'revenue') =>
    must(
      `account ${code}`,
      await asA(() =>
        createAccount(db, { legalEntityId: company, code, name: `Account ${code}`, accountType }),
      ),
    ).id;
  const cash = await account('1000', 'asset');
  const cardReceivables = await account('1200', 'asset');
  const revenue = await account('7500', 'revenue');
  const vat = await account('2400', 'liability');
  const consumptionTax = await account('2410', 'liability');

  const cafe = must(
    'business unit',
    await asA(() =>
      createBusinessUnit(
        db,
        { legalEntities: legalEntityLookup, modules: registry, presets },
        { legalEntityId: company, name: 'Caffe bar Centar', industry: 'cafe' },
      ),
    ),
  ).id;
  must(
    'till settings',
    await asA(() =>
      setTillSettings(db, deps, {
        businessUnitId: cafe,
        revenueAccountId: revenue,
        vatAccountId: vat,
        consumptionTaxAccountId: consumptionTax,
        cardReceivablesAccountId: cardReceivables,
      }),
    ),
  );
  const premisesId = must(
    'premises',
    await asA(() =>
      createBusinessPremises(db, {
        legalEntityId: company,
        code: must('premises code', parseBusinessPremisesCode('POSL1')),
        name: 'Premises POSL1',
        address: { street: 'Trg 1', postalCode: '10000', city: 'Zagreb', country: 'HR' },
      }),
    ),
  ).id;
  const cashRegisterId = must(
    'cash register',
    await asA(() =>
      createCashRegister(db, {
        businessPremisesId: premisesId,
        code: must('register code', parseCashRegisterCode('1')),
        name: 'Register 1',
        currency: 'EUR',
        linkedAccountId: cash,
      }),
    ),
  ).id;
  const register = must(
    'till register',
    await asA(() => attachTillRegister(db, deps, { businessUnitId: cafe, cashRegisterId })),
  );

  const taxClass = async (name: string, vatRate: number, consumptionRate: number) =>
    must(
      `tax class ${name}`,
      await asA(() =>
        createTaxClass(db, {
          legalEntityId: company,
          name,
          vatRateBp: bp(vatRate),
          consumptionTaxRateBp: bp(consumptionRate),
        }),
      ),
    ).id;
  const drinksTax = await taxClass('Piće', 2500, 300);
  const foodTax = await taxClass('Hrana', 1300, 0);

  const groupDeps = { businessUnits: businessUnitLookup };
  const articleDeps = { businessUnits: businessUnitLookup, taxClasses: taxClassLookup };
  const group = async (name: string) =>
    must(
      `group ${name}`,
      await asA(() => createArticleGroup(db, groupDeps, { businessUnitId: cafe, name })),
    ).id;
  const drinks = await group('Pića');
  const food = await group('Hrana');
  const article = async (
    articleGroupId: typeof drinks,
    name: string,
    cents: bigint,
    taxClassId: typeof drinksTax,
  ) =>
    must(
      `article ${name}`,
      await asA(() =>
        createArticle(db, articleDeps, {
          businessUnitId: cafe,
          articleGroupId,
          name,
          price: money(cents, 'EUR'),
          taxClassId,
        }),
      ),
    ).id;
  const espresso = await article(drinks, 'Espresso', 180n, drinksTax);
  const beer = await article(drinks, 'Pivo', 350n, drinksTax);
  const sandwich = await article(food, 'Sendvič', 420n, foodTax);

  const waiter = await staffMember(db, asA, 'Ana', OIB_WAITER, [cafe]);
  const token = await logIn(db, asA, clock, cafe, waiter);
  const shift = must(
    'till shift',
    await asA(() =>
      openTillShift(db, deps, {
        businessUnitId: cafe,
        staffSessionToken: token,
        tillRegisterId: register.id,
        openingFloat: 5000n,
      }),
    ),
  );

  const inside = await diningArea(db, asA, cafe, 'Unutra');
  const terrace = await diningArea(db, asA, cafe, 'Terasa');
  const table1 = await diningTable(db, asA, cafe, inside, '1');
  const table2 = await diningTable(db, asA, cafe, inside, '2');
  const tableT1 = await diningTable(db, asA, cafe, terrace, 'T1', 6);

  return {
    company,
    cafe,
    tillRegisterId: register.id,
    shiftId: shift.id,
    espresso,
    beer,
    sandwich,
    waiter,
    token,
    inside,
    terrace,
    table1,
    table2,
    tableT1,
  };
}
