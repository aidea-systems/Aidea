import {
  MAX_LIST_LIMIT as CATALOG_LIST_LIMIT,
  articleLookup,
  createArticle,
  createArticleGroup,
  listArticleGroups,
  listArticles,
} from '@bi/catalog';
import {
  type AccountId,
  type ArticleGroupId,
  type BusinessUnitId,
  type LegalEntityId,
  type Result,
  SYSTEM_ACTOR_ID,
  type TaxClassId,
  isOk,
  money,
  parseBasisPoints,
  parseBusinessPremisesCode,
  parseCashRegisterCode,
  parseOib,
  runWithTenantContext,
} from '@bi/core';
import { type Database, type TenantTx, withExplicitTenant } from '@bi/db';
import {
  MAX_LIST_LIMIT as FINANCIAL_LIST_LIMIT,
  accountLookup,
  cashRegisterLookup,
  createBusinessPremises,
  createCashRegister,
  createTaxClass,
  findAccountByCode,
  ledgerPosting,
  legalEntityLookup,
  listBusinessPremises,
  listCashRegisters,
  listTaxClasses,
  taxClassLookup,
} from '@bi/financial';
import {
  MAX_LIST_LIMIT as ORG_LIST_LIMIT,
  STAFF_PERMISSIONS,
  businessUnitLookup,
  createStaffMember,
  listStaffMembers,
  parsePin,
  staffSessionLookup,
} from '@bi/org';
import {
  type DiningTableShape,
  MAX_LIST_LIMIT as FLOOR_LIST_LIMIT,
  createDiningArea,
  createDiningTable,
  listDiningAreas,
  listDiningTables,
  parseTablePosition,
  updateDiningTable,
} from '@bi/table-service';
import {
  type TillDeps,
  attachTillRegister,
  createSimulatedFiscalization,
  describeTillRegisters,
  findTillSettings,
  setTillSettings,
} from '@bi/till';

/**
 * Development data for the till: three of the seeded venues made ready
 * to sell, so that a sale can be rung up against a local stack without
 * setting everything up by hand, and so that the owner has more than
 * one venue with figures to look at. They are a cafe in town, and the
 * bar and the restaurant inside the hotel (`DEMO_VENUES`).
 *
 * What it makes, each only if it is not there yet (checked record by
 * record, by its natural key):
 *
 *   - two tax classes on the company;
 *   - a small price list at each venue;
 *   - for each, a business premises and a cash register whose cash goes
 *     to the chart's `Blagajna` account;
 *   - each venue's till settings (the accounts for cash movements
 *     included) and its register;
 *   - each venue's dining areas and tables, all free, the restaurant's
 *     placed on a floor plan;
 *   - for each, a waiter with an OIB, if `BI_DEV_STAFF_PIN` is set. All
 *     have that one PIN.
 *
 * And the hotel's reception (`RECEPTION`), made ready the same way,
 * with nothing on a price list and no tables: a guest's invoice is a
 * receipt of the till, issued at a register of the reception's own
 * (ADR 0025). Its receptionist has the same PIN.
 *
 * Everything goes through the modules' own services on the user-mode
 * connection, like requests would.
 *
 * THE TAX RATES ARE PLACEHOLDERS. They are plausible, not verified: what
 * a real venue charges on which article is for its accountant to say
 * (see CLAUDE.md, TaxClass). Do not copy them into a customer's data.
 */

// Codes of the seeded chart (packages/financial/src/seed-data/kontni-plan.json).
const ACCOUNT_CODES = {
  cash: '1000',
  cardReceivables: '1210',
  revenue: '4110',
  vat: '2410',
  consumptionTax: '2420',
  // For cash movements: the safe, and what is paid out of a drawer.
  safe: '1010',
  paidOut: '6290',
} as const;

const TAX_CLASSES = [
  { name: 'Piće', vatRateBp: 2500, consumptionTaxRateBp: 300 },
  { name: 'Hrana', vatRateBp: 1300, consumptionTaxRateBp: 0 },
] as const;
type TaxClassName = (typeof TAX_CLASSES)[number]['name'];

/** A venue the seed makes ready to sell. Prices are in cents, tax included. */
export type DemoVenue = {
  /** The name of a business unit the organization seed creates. */
  name: string;
  priceList: ReadonlyArray<{
    group: string;
    articles: ReadonlyArray<{ name: string; cents: bigint; taxClass: TaxClassName }>;
  }>;
  premises: {
    code: string;
    name: string;
    address: { street: string; postalCode: string; city: string; country: string };
  };
  cashRegister: { code: string; name: string };
  /**
   * The venue's tables, area by area, in the order to show them. A
   * table with a `shape` and a place (`x`, `y`: percentages of its
   * area's plan) is put on the floor plan; one without is not placed.
   */
  floor: ReadonlyArray<{
    area: string;
    tables: ReadonlyArray<{
      label: string;
      seats: number;
      shape?: DiningTableShape;
      x?: number;
      y?: number;
    }>;
  }>;
  /** An invented person. The OIB passes the checksum and is plainly made up. */
  waiter: { name: string; oib: string };
};

export const DEMO_VENUES: readonly DemoVenue[] = [
  {
    name: 'Caffe bar Centar',
    priceList: [
      {
        group: 'Kava',
        articles: [
          { name: 'Espresso', cents: 180n, taxClass: 'Piće' },
          { name: 'Cappuccino', cents: 220n, taxClass: 'Piće' },
        ],
      },
      {
        group: 'Sokovi',
        articles: [{ name: 'Sok od naranče', cents: 350n, taxClass: 'Piće' }],
      },
      {
        group: 'Pivo',
        articles: [{ name: 'Točeno pivo 0,5', cents: 380n, taxClass: 'Piće' }],
      },
      {
        group: 'Hrana',
        articles: [{ name: 'Sendvič', cents: 450n, taxClass: 'Hrana' }],
      },
    ],
    premises: {
      code: 'POSL1',
      name: 'Caffe bar Centar',
      address: { street: 'Trg slobode 2', postalCode: '31000', city: 'Osijek', country: 'HR' },
    },
    cashRegister: { code: '1', name: 'Šank' },
    floor: [
      {
        area: 'Unutra',
        tables: [
          { label: '1', seats: 2 },
          { label: '2', seats: 2 },
          { label: '3', seats: 4 },
          { label: '4', seats: 4 },
          { label: '5', seats: 4 },
          { label: '6', seats: 6 },
        ],
      },
      {
        area: 'Terasa',
        tables: [
          { label: 'T1', seats: 4 },
          { label: 'T2', seats: 4 },
          { label: 'T3', seats: 4 },
          { label: 'T4', seats: 4 },
        ],
      },
    ],
    waiter: { name: 'Ana (demo)', oib: '11111111119' },
  },
  {
    // The bar inside the hotel: fewer guests, dearer drinks, busiest in the evening.
    name: 'Lobby bar',
    priceList: [
      {
        group: 'Kava',
        articles: [
          { name: 'Espresso', cents: 250n, taxClass: 'Piće' },
          { name: 'Cappuccino', cents: 320n, taxClass: 'Piće' },
        ],
      },
      {
        group: 'Vino i kokteli',
        articles: [
          { name: 'Graševina 0,1', cents: 450n, taxClass: 'Piće' },
          { name: 'Gin tonic', cents: 850n, taxClass: 'Piće' },
        ],
      },
      {
        group: 'Hrana',
        articles: [{ name: 'Club sendvič', cents: 1150n, taxClass: 'Hrana' }],
      },
    ],
    premises: {
      code: 'POSL2',
      name: 'Hotel Dunav',
      address: { street: 'Šetalište 4', postalCode: '31000', city: 'Osijek', country: 'HR' },
    },
    cashRegister: { code: '1', name: 'Lobby bar' },
    floor: [
      {
        area: 'Lobby',
        tables: [
          { label: '1', seats: 2 },
          { label: '2', seats: 2 },
          { label: '3', seats: 4 },
          { label: '4', seats: 4 },
          { label: '5', seats: 6 },
        ],
      },
    ],
    waiter: { name: 'Ivan (demo)', oib: '22222222226' },
  },
  {
    // The hotel's restaurant: Slavonian dishes, breakfast for the hotel, busiest at lunch and dinner.
    name: 'Restoran Dunav',
    priceList: [
      {
        group: 'Doručak',
        articles: [{ name: 'Kajgana s pršutom', cents: 750n, taxClass: 'Hrana' }],
      },
      {
        group: 'Predjela',
        articles: [
          { name: 'Riblja juha', cents: 650n, taxClass: 'Hrana' },
          { name: 'Salata od hobotnice', cents: 1250n, taxClass: 'Hrana' },
        ],
      },
      {
        group: 'Glavna jela',
        articles: [
          { name: 'Fiš paprikaš', cents: 1600n, taxClass: 'Hrana' },
          { name: 'Čobanac', cents: 1500n, taxClass: 'Hrana' },
          { name: 'Šaran na rašljama', cents: 1800n, taxClass: 'Hrana' },
          { name: 'Pohani odrezak', cents: 1300n, taxClass: 'Hrana' },
        ],
      },
      {
        group: 'Deserti',
        articles: [
          { name: 'Palačinke', cents: 550n, taxClass: 'Hrana' },
          { name: 'Orahnjača', cents: 450n, taxClass: 'Hrana' },
        ],
      },
      {
        group: 'Pića',
        articles: [
          { name: 'Graševina 0,2', cents: 600n, taxClass: 'Piće' },
          { name: 'Točeno pivo 0,5', cents: 400n, taxClass: 'Piće' },
          { name: 'Mineralna voda 0,25', cents: 300n, taxClass: 'Piće' },
          { name: 'Espresso', cents: 200n, taxClass: 'Piće' },
        ],
      },
    ],
    premises: {
      code: 'POSL4',
      name: 'Hotel Dunav, restoran',
      address: { street: 'Šetalište 4', postalCode: '31000', city: 'Osijek', country: 'HR' },
    },
    cashRegister: { code: '1', name: 'Restoran' },
    floor: [
      {
        // Two by the window, four in the middle, the long tables at the back.
        area: 'Sala',
        tables: [
          { label: '1', seats: 2, shape: 'round', x: 14, y: 20 },
          { label: '2', seats: 2, shape: 'round', x: 14, y: 50 },
          { label: '3', seats: 4, shape: 'square', x: 40, y: 20 },
          { label: '4', seats: 4, shape: 'square', x: 40, y: 50 },
          { label: '5', seats: 4, shape: 'square', x: 66, y: 20 },
          { label: '6', seats: 4, shape: 'square', x: 66, y: 50 },
          { label: '7', seats: 6, shape: 'rect', x: 30, y: 82 },
          { label: '8', seats: 8, shape: 'rect', x: 70, y: 82 },
        ],
      },
      {
        area: 'Terasa',
        tables: [
          { label: 'T1', seats: 4, shape: 'round', x: 28, y: 30 },
          { label: 'T2', seats: 4, shape: 'round', x: 72, y: 30 },
          { label: 'T3', seats: 4, shape: 'round', x: 28, y: 70 },
          { label: 'T4', seats: 4, shape: 'round', x: 72, y: 70 },
        ],
      },
    ],
    waiter: { name: 'Luka (demo)', oib: '44444444446' },
  },
];

/**
 * The hotel's reception: a register of its own to issue guests'
 * invoices at, and a receptionist with an OIB to issue them. It sells
 * nothing over a counter, so it has no price list and no tables.
 */
export const RECEPTION: DemoVenue = {
  name: 'Hotel Dunav',
  priceList: [],
  premises: {
    code: 'POSL3',
    name: 'Hotel Dunav, recepcija',
    address: { street: 'Šetalište 4', postalCode: '31000', city: 'Osijek', country: 'HR' },
  },
  cashRegister: { code: '1', name: 'Recepcija' },
  floor: [],
  waiter: { name: 'Marta (demo)', oib: '33333333335' },
};

function must<T, E>(what: string, result: Result<T, E>): T {
  if (!isOk(result)) {
    throw new Error(`Seed: ${what} failed: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

export async function seedTillDemo(
  userDb: Database,
  tenantId: string,
  legalEntityId: LegalEntityId,
  unitIds: ReadonlyMap<string, BusinessUnitId>,
  staffPin: string | undefined,
): Promise<void> {
  for (const venue of [...DEMO_VENUES, RECEPTION]) {
    const unitId = unitIds.get(venue.name);
    if (unitId === undefined) {
      throw new Error(`Seed: the venue "${venue.name}" does not exist.`);
    }
    await seedVenue(userDb, tenantId, legalEntityId, unitId, venue, staffPin);
  }
}

async function seedVenue(
  userDb: Database,
  tenantId: string,
  legalEntityId: LegalEntityId,
  unitId: BusinessUnitId,
  venue: DemoVenue,
  staffPin: string | undefined,
): Promise<void> {
  const VENUE = venue.name;
  const PRICE_LIST = venue.priceList;
  const PREMISES = venue.premises;
  const CASH_REGISTER = venue.cashRegister;
  const WAITER = venue.waiter;

  const asSystem = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithTenantContext({ tenantId, userId: SYSTEM_ACTOR_ID, roles: [] }, fn);
  const read = <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> =>
    withExplicitTenant(userDb, tenantId, SYSTEM_ACTOR_ID, fn);

  // The clock and the fiscalization are part of what the till needs but
  // nothing here issues a receipt, so neither is ever called.
  const clock = () => new Date();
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

  // --- Ledger accounts, from the chart `pnpm db:seed` imports. -------------
  const accountId = async (code: string): Promise<AccountId> => {
    const account = await read((tx) => findAccountByCode(tx, legalEntityId, code));
    if (account === null) {
      throw new Error(`Seed: account ${code} is missing. Run \`pnpm db:seed\` first.`);
    }
    return account.id;
  };
  const accounts = {
    cash: await accountId(ACCOUNT_CODES.cash),
    cardReceivables: await accountId(ACCOUNT_CODES.cardReceivables),
    revenue: await accountId(ACCOUNT_CODES.revenue),
    vat: await accountId(ACCOUNT_CODES.vat),
    consumptionTax: await accountId(ACCOUNT_CODES.consumptionTax),
    safe: await accountId(ACCOUNT_CODES.safe),
    paidOut: await accountId(ACCOUNT_CODES.paidOut),
  };

  // --- Tax classes (placeholder rates, see the note at the top). -----------
  const existingClasses = await read((tx) =>
    listTaxClasses(tx, { legalEntityId, includeInactive: true }, null, FINANCIAL_LIST_LIMIT),
  );
  const taxClassIds = new Map<string, TaxClassId>(
    existingClasses.taxClasses.map((c) => [c.name, c.id]),
  );
  for (const taxClass of TAX_CLASSES) {
    if (taxClassIds.has(taxClass.name)) continue;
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
    taxClassIds.set(created.name, created.id);
    console.info(`Seed: created tax class "${created.name}" (placeholder rates).`);
  }

  // --- The price list. -----------------------------------------------------
  const catalogDeps = { businessUnits: businessUnitLookup, taxClasses: taxClassLookup };
  const existingGroups = await read((tx) =>
    listArticleGroups(tx, unitId, { includeInactive: true }, null, CATALOG_LIST_LIMIT),
  );
  const groupIds = new Map<string, ArticleGroupId>(
    existingGroups.articleGroups.map((g) => [g.name, g.id]),
  );
  const existingArticles = await read((tx) =>
    listArticles(tx, unitId, { includeInactive: true }, null, CATALOG_LIST_LIMIT),
  );
  const articleNames = new Set(existingArticles.articles.map((a) => a.name));

  for (const [index, entry] of PRICE_LIST.entries()) {
    let groupId = groupIds.get(entry.group);
    if (groupId === undefined) {
      const group = must(
        `article group "${entry.group}"`,
        await asSystem(() =>
          createArticleGroup(userDb, catalogDeps, {
            businessUnitId: unitId,
            name: entry.group,
            sortOrder: index,
          }),
        ),
      );
      groupId = group.id;
      groupIds.set(group.name, group.id);
      console.info(`Seed: created article group "${group.name}".`);
    }
    const articleGroupId = groupId;
    for (const article of entry.articles) {
      if (articleNames.has(article.name)) continue;
      const taxClassId = taxClassIds.get(article.taxClass);
      if (taxClassId === undefined) {
        throw new Error(`Seed: tax class "${article.taxClass}" is missing.`);
      }
      must(
        `article "${article.name}"`,
        await asSystem(() =>
          createArticle(userDb, catalogDeps, {
            businessUnitId: unitId,
            articleGroupId,
            name: article.name,
            price: money(article.cents, 'EUR'),
            taxClassId,
          }),
        ),
      );
      console.info(`Seed: created article "${article.name}".`);
    }
  }

  // --- Premises and cash register. -----------------------------------------
  const premisesPage = await read((tx) =>
    listBusinessPremises(tx, { legalEntityId, includeInactive: true }, null, FINANCIAL_LIST_LIMIT),
  );
  let premises = premisesPage.businessPremises.find((p) => p.code === PREMISES.code);
  if (premises === undefined) {
    premises = must(
      `premises ${PREMISES.code}`,
      await asSystem(() =>
        createBusinessPremises(userDb, {
          legalEntityId,
          code: must('premises code', parseBusinessPremisesCode(PREMISES.code)),
          name: PREMISES.name,
          address: PREMISES.address,
        }),
      ),
    );
    console.info(`Seed: created business premises ${premises.code}.`);
  }
  const premisesId = premises.id;

  const registersPage = await read((tx) =>
    listCashRegisters(
      tx,
      { businessPremisesId: premisesId, includeInactive: true },
      null,
      FINANCIAL_LIST_LIMIT,
    ),
  );
  let cashRegister = registersPage.cashRegisters.find((r) => r.code === CASH_REGISTER.code);
  if (cashRegister === undefined) {
    cashRegister = must(
      `cash register ${CASH_REGISTER.code}`,
      await asSystem(() =>
        createCashRegister(userDb, {
          businessPremisesId: premisesId,
          code: must('register code', parseCashRegisterCode(CASH_REGISTER.code)),
          name: CASH_REGISTER.name,
          currency: 'EUR',
          linkedAccountId: accounts.cash,
        }),
      ),
    );
    console.info(`Seed: created cash register ${cashRegister.code} in ${premises.code}.`);
  }
  const cashRegisterId = cashRegister.id;

  // --- The till itself. ----------------------------------------------------
  const settings = await read((tx) => findTillSettings(tx, unitId));
  if (settings === null) {
    must(
      'till settings',
      await asSystem(() =>
        setTillSettings(userDb, deps, {
          businessUnitId: unitId,
          revenueAccountId: accounts.revenue,
          vatAccountId: accounts.vat,
          consumptionTaxAccountId: accounts.consumptionTax,
          cardReceivablesAccountId: accounts.cardReceivables,
          safeAccountId: accounts.safe,
          paidOutAccountId: accounts.paidOut,
        }),
      ),
    );
    console.info(`Seed: set the till's ledger accounts for "${VENUE}".`);
  } else if (settings.safeAccountId === null || settings.paidOutAccountId === null) {
    // Settings from before cash movements existed: the four accounts of
    // a sale stay as they are, and the two missing ones are filled in.
    must(
      'till settings',
      await asSystem(() =>
        setTillSettings(userDb, deps, {
          businessUnitId: unitId,
          revenueAccountId: settings.revenueAccountId,
          vatAccountId: settings.vatAccountId,
          consumptionTaxAccountId: settings.consumptionTaxAccountId,
          cardReceivablesAccountId: settings.cardReceivablesAccountId,
          safeAccountId: settings.safeAccountId ?? accounts.safe,
          paidOutAccountId: settings.paidOutAccountId ?? accounts.paidOut,
        }),
      ),
    );
    console.info(`Seed: added the accounts for cash movements to the till of "${VENUE}".`);
  }

  const attached = await read((tx) =>
    describeTillRegisters(tx, deps, unitId, { includeInactive: true }),
  );
  if (!attached.some((d) => d.register.cashRegisterId === cashRegisterId)) {
    must(
      'till register',
      await asSystem(() =>
        attachTillRegister(userDb, deps, { businessUnitId: unitId, cashRegisterId }),
      ),
    );
    console.info(`Seed: "${VENUE}" now sells from register ${CASH_REGISTER.code}.`);
  }

  // --- Tables to serve. ----------------------------------------------------
  // Area by area and table by table, each only if it is not there yet.
  // Nothing is put on a table: the floor starts free. A table the list
  // gives a place gets it when it is made, and one that exists without a
  // place is put on the plan; a place someone set is never moved.
  const floorDeps = { businessUnits: businessUnitLookup };
  const areas = await read((tx) =>
    listDiningAreas(tx, unitId, { includeInactive: true }, null, FLOOR_LIST_LIMIT),
  );
  const tables = await read((tx) =>
    listDiningTables(tx, unitId, { includeInactive: true }, null, FLOOR_LIST_LIMIT),
  );
  const tablesByLabel = new Map(tables.diningTables.map((t) => [t.label.toLowerCase(), t]));
  const placeOf = (table: { x?: number; y?: number }) =>
    table.x === undefined || table.y === undefined
      ? null
      : must('table position', parseTablePosition({ x: table.x, y: table.y }));
  for (const [areaIndex, entry] of venue.floor.entries()) {
    let area = areas.diningAreas.find((a) => a.name.toLowerCase() === entry.area.toLowerCase());
    if (area === undefined) {
      area = must(
        `dining area "${entry.area}"`,
        await asSystem(() =>
          createDiningArea(userDb, floorDeps, {
            businessUnitId: unitId,
            name: entry.area,
            sortOrder: areaIndex,
          }),
        ),
      );
      console.info(`Seed: created dining area "${area.name}" at "${VENUE}".`);
    }
    const areaId = area.id;
    let made = 0;
    let placed = 0;
    for (const [tableIndex, table] of entry.tables.entries()) {
      const position = placeOf(table);
      const existing = tablesByLabel.get(table.label.toLowerCase());
      if (existing !== undefined) {
        if (position !== null && existing.position === null && existing.isActive) {
          must(
            `placing table "${table.label}"`,
            await asSystem(() =>
              updateDiningTable(userDb, floorDeps, unitId, existing.id, {
                position,
                ...(table.shape === undefined ? {} : { shape: table.shape }),
              }),
            ),
          );
          placed += 1;
        }
        continue;
      }
      must(
        `table "${table.label}"`,
        await asSystem(() =>
          createDiningTable(userDb, floorDeps, {
            businessUnitId: unitId,
            diningAreaId: areaId,
            label: table.label,
            seats: table.seats,
            sortOrder: tableIndex,
            position,
            ...(table.shape === undefined ? {} : { shape: table.shape }),
          }),
        ),
      );
      made += 1;
    }
    if (made > 0) {
      console.info(`Seed: created ${made} tables in "${area.name}" at "${VENUE}".`);
    }
    if (placed > 0) {
      console.info(`Seed: put ${placed} tables of "${area.name}" at "${VENUE}" on the floor plan.`);
    }
  }

  // --- Someone to sell. ----------------------------------------------------
  const staffPage = await read((tx) =>
    listStaffMembers(tx, { includeInactive: true }, null, ORG_LIST_LIMIT),
  );
  if (staffPage.staffMembers.some((s) => s.name === WAITER.name)) {
    console.info(`Seed: staff member "${WAITER.name}" exists; left as they are.`);
    return;
  }
  if (staffPin === undefined || staffPin === '') {
    console.info(
      'Seed: BI_DEV_STAFF_PIN is not set, so no demo staff member was created. ' +
        'Set it to 4 to 8 digits and run again to get one.',
    );
    return;
  }
  const pin = parsePin(staffPin);
  if (!isOk(pin)) {
    // The reason only. A PIN is never printed.
    throw new Error(`Seed: BI_DEV_STAFF_PIN is not a valid PIN (${pin.error.reason}).`);
  }
  must(
    `staff member "${WAITER.name}"`,
    await asSystem(() =>
      createStaffMember(userDb, {
        name: WAITER.name,
        pin: pin.value,
        oib: must('demo OIB', parseOib(WAITER.oib)),
        businessUnitIds: [unitId],
        // The demo staff may do everything at a till (ADR 0026, decision 16).
        permissions: STAFF_PERMISSIONS,
      }),
    ),
  );
  console.info(`Seed: created staff member "${WAITER.name}" at "${VENUE}".`);
}
