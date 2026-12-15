import { articleLookup, catalogModule, createArticle, createArticleGroup } from '@bi/catalog';
import {
  type AccountId,
  type ArticleGroupId,
  type ArticleId,
  type BusinessUnitId,
  type CashRegisterId,
  type Currency,
  type LegalEntityId,
  type StaffMemberId,
  type TaxClassId,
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
  staffSessionLookup,
  startStaffSession,
} from '@bi/org';
import { STAFF_PERMISSIONS, type StaffPermission } from '@bi/org-api';
import {
  type TillDeps,
  type TillRegister,
  type TillShift,
  attachTillRegister,
  createSimulatedFiscalization,
  openTillShift,
  setTillSettings,
  tillModule,
} from '../../src/index.js';
import { TILL_TENANT_A, TILL_TENANT_B, TILL_USER_A, TILL_USER_B } from './test-tenants.js';

/**
 * Fixtures for the till's integration tests: `financial`, `org` and
 * `catalog` wired in the way the composition root wires them, and a
 * venue built through their services. That is why all three are
 * devDependencies of this package while its production code imports
 * only the `-api` packages.
 */

export const OIB_COMPANY = '18683136487';
export const OIB_OTHER_COMPANY = '12345678903';
export const OIB_WAITER = '34567890125';
export const OIB_SECOND_WAITER = '55500011128';
export const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';
export const PIN = '4821';

export type As = <T>(fn: () => Promise<T>) => Promise<T>;
export const asA: As = (fn) =>
  runWithTenantContext({ tenantId: TILL_TENANT_A, userId: TILL_USER_A, roles: [] }, fn);
export const asB: As = (fn) =>
  runWithTenantContext({ tenantId: TILL_TENANT_B, userId: TILL_USER_B, roles: [] }, fn);

const registry = createModuleRegistry([financialModule, orgModule, catalogModule, tillModule]);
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
export function tillDeps(clock: TestClock): TillDeps {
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
    fiscalization: createSimulatedFiscalization({ clock: clock.read }),
  };
}

function must<T, E>(what: string, r: { kind: 'ok'; value: T } | { kind: 'err'; error: E }): T {
  if (r.kind !== 'ok') throw new Error(`fixture ${what}: ${JSON.stringify(r.error)}`);
  return r.value;
}

function bp(value: number) {
  return must(`rate ${value}`, parseBasisPoints(value));
}

export async function legalEntity(db: Database, as: As, name: string, oibRaw: string) {
  const oib = must('OIB', parseOib(oibRaw));
  return must('legal entity', await as(() => createLegalEntity(db, { name, oib }))).id;
}

export async function account(
  db: Database,
  as: As,
  legalEntityId: LegalEntityId,
  code: string,
  accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense',
  overrides: { isPostable?: boolean; currency?: Currency } = {},
): Promise<AccountId> {
  const created = await as(() =>
    createAccount(db, {
      legalEntityId,
      code,
      name: `Account ${code}`,
      accountType,
      ...overrides,
    }),
  );
  return must(`account ${code}`, created).id;
}

export async function businessUnit(
  db: Database,
  as: As,
  legalEntityId: LegalEntityId,
  name: string,
  overrides: { businessDayStartHour?: number } = {},
): Promise<BusinessUnitId> {
  const created = await as(() =>
    createBusinessUnit(
      db,
      { legalEntities: legalEntityLookup, modules: registry, presets },
      { legalEntityId, name, industry: 'cafe', ...overrides },
    ),
  );
  return must(`business unit ${name}`, created).id;
}

export async function taxClass(
  db: Database,
  as: As,
  legalEntityId: LegalEntityId,
  name: string,
  vat: number,
  consumptionTax = 0,
): Promise<TaxClassId> {
  const created = await as(() =>
    createTaxClass(db, {
      legalEntityId,
      name,
      vatRateBp: bp(vat),
      consumptionTaxRateBp: bp(consumptionTax),
    }),
  );
  return must(`tax class ${name}`, created).id;
}

export async function premises(db: Database, as: As, legalEntityId: LegalEntityId, code: string) {
  const created = await as(() =>
    createBusinessPremises(db, {
      legalEntityId,
      code: must('premises code', parseBusinessPremisesCode(code)),
      name: `Premises ${code}`,
      address: { street: 'Trg 1', postalCode: '10000', city: 'Zagreb', country: 'HR' },
    }),
  );
  return must(`premises ${code}`, created).id;
}

export async function cashRegister(
  db: Database,
  as: As,
  businessPremisesId: Awaited<ReturnType<typeof premises>>,
  code: string,
  linkedAccountId: AccountId | null,
  currency: Currency = 'EUR',
): Promise<CashRegisterId> {
  const created = await as(() =>
    createCashRegister(db, {
      businessPremisesId,
      code: must('register code', parseCashRegisterCode(code)),
      name: `Register ${code}`,
      currency,
      ...(linkedAccountId === null ? {} : { linkedAccountId }),
    }),
  );
  return must(`cash register ${code}`, created).id;
}

export async function articleGroup(
  db: Database,
  as: As,
  businessUnitId: BusinessUnitId,
  name: string,
): Promise<ArticleGroupId> {
  const deps = { businessUnits: businessUnitLookup };
  return must(
    `group ${name}`,
    await as(() => createArticleGroup(db, deps, { businessUnitId, name })),
  ).id;
}

export async function article(
  db: Database,
  as: As,
  businessUnitId: BusinessUnitId,
  articleGroupId: ArticleGroupId,
  name: string,
  cents: bigint,
  taxClassId: TaxClassId,
  currency: Currency = 'EUR',
): Promise<ArticleId> {
  const deps = { businessUnits: businessUnitLookup, taxClasses: taxClassLookup };
  const created = await as(() =>
    createArticle(db, deps, {
      businessUnitId,
      articleGroupId,
      name,
      price: money(cents, currency),
      taxClassId,
    }),
  );
  return must(`article ${name}`, created).id;
}

/**
 * A staff member assigned to the given units, with the fixture PIN.
 * `oib: null` leaves it out. They hold every staff permission unless
 * `permissions` says otherwise, as everyone did before permissions
 * existed (ADR 0026, decision 16).
 */
export async function staffMember(
  db: Database,
  as: As,
  name: string,
  oibRaw: string | null,
  businessUnitIds: readonly BusinessUnitId[],
  permissions: readonly StaffPermission[] = STAFF_PERMISSIONS,
): Promise<StaffMemberId> {
  const pin = must('PIN', parsePin(PIN));
  const created = await as(() =>
    createStaffMember(db, {
      name,
      pin,
      businessUnitIds,
      permissions,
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

/** Open a shift on a register, as whoever the session token belongs to. */
export async function openShift(
  db: Database,
  as: As,
  clock: TestClock,
  businessUnitId: BusinessUnitId,
  tillRegisterId: TillRegister['id'],
  token: string,
  openingFloat = 0n,
): Promise<TillShift> {
  const opened = await as(() =>
    openTillShift(db, tillDeps(clock), {
      businessUnitId,
      staffSessionToken: token,
      tillRegisterId,
      openingFloat,
    }),
  );
  return must('till shift', opened);
}

/** The float of the shift the fixture venue starts with: 50.00. */
export const VENUE_FLOAT = 5000n;

/** The ledger accounts a venue's till posts to, plus the cash account of its register. */
export type VenueAccounts = {
  cash: AccountId;
  cardReceivables: AccountId;
  revenue: AccountId;
  vat: AccountId;
  consumptionTax: AccountId;
  /** For cash movements: the safe, and what is paid out of a drawer. */
  safe: AccountId;
  paidOut: AccountId;
};

/**
 * One company with one cafe that is ready to sell: chart accounts, till
 * settings (the two accounts for cash movements included), premises
 * `POSL1` with register `1` attached to the cafe,
 * two tax classes, three articles, a waiter with an OIB who is logged
 * in, and a shift she has opened on the register with a float of 50.00
 * (`shift` is null when the venue was asked for without one).
 *
 *   Espresso     1.80  drinks (VAT 25 %, consumption tax 3 %)
 *   Pivo         3.50  drinks
 *   Sendvič      4.20  food   (VAT 13 %, no consumption tax)
 */
export type Venue = {
  company: LegalEntityId;
  accounts: VenueAccounts;
  cafe: BusinessUnitId;
  premisesId: Awaited<ReturnType<typeof premises>>;
  cashRegisterId: CashRegisterId;
  register: TillRegister;
  drinksTax: TaxClassId;
  foodTax: TaxClassId;
  drinks: ArticleGroupId;
  food: ArticleGroupId;
  espresso: ArticleId;
  beer: ArticleId;
  sandwich: ArticleId;
  waiter: StaffMemberId;
  token: string;
  shift: TillShift | null;
};

export async function venue(
  db: Database,
  clock: TestClock,
  options: { shift: 'open' | 'none' } = { shift: 'open' },
): Promise<Venue> {
  const deps = tillDeps(clock);
  const company = await legalEntity(db, asA, 'Ugostiteljstvo d.o.o.', OIB_COMPANY);
  const accounts: VenueAccounts = {
    cash: await account(db, asA, company, '1000', 'asset'),
    cardReceivables: await account(db, asA, company, '1200', 'asset'),
    revenue: await account(db, asA, company, '7500', 'revenue'),
    vat: await account(db, asA, company, '2400', 'liability'),
    consumptionTax: await account(db, asA, company, '2410', 'liability'),
    safe: await account(db, asA, company, '1010', 'asset'),
    paidOut: await account(db, asA, company, '6290', 'expense'),
  };
  const cafe = await businessUnit(db, asA, company, 'Caffe bar Centar');
  must(
    'till settings',
    await asA(() =>
      setTillSettings(db, deps, {
        businessUnitId: cafe,
        revenueAccountId: accounts.revenue,
        vatAccountId: accounts.vat,
        consumptionTaxAccountId: accounts.consumptionTax,
        cardReceivablesAccountId: accounts.cardReceivables,
        safeAccountId: accounts.safe,
        paidOutAccountId: accounts.paidOut,
      }),
    ),
  );
  const premisesId = await premises(db, asA, company, 'POSL1');
  const cashRegisterId = await cashRegister(db, asA, premisesId, '1', accounts.cash);
  const register = must(
    'till register',
    await asA(() => attachTillRegister(db, deps, { businessUnitId: cafe, cashRegisterId })),
  );

  const drinksTax = await taxClass(db, asA, company, 'Piće', 2500, 300);
  const foodTax = await taxClass(db, asA, company, 'Hrana', 1300, 0);
  const drinks = await articleGroup(db, asA, cafe, 'Pića');
  const food = await articleGroup(db, asA, cafe, 'Hrana');
  const espresso = await article(db, asA, cafe, drinks, 'Espresso', 180n, drinksTax);
  const beer = await article(db, asA, cafe, drinks, 'Pivo', 350n, drinksTax);
  const sandwich = await article(db, asA, cafe, food, 'Sendvič', 420n, foodTax);

  const waiter = await staffMember(db, asA, 'Ana', OIB_WAITER, [cafe]);
  const token = await logIn(db, asA, clock, cafe, waiter);
  const shift =
    options.shift === 'open'
      ? await openShift(db, asA, clock, cafe, register.id, token, VENUE_FLOAT)
      : null;

  return {
    company,
    accounts,
    cafe,
    premisesId,
    cashRegisterId,
    register,
    drinksTax,
    foodTax,
    drinks,
    food,
    espresso,
    beer,
    sandwich,
    waiter,
    token,
    shift,
  };
}
