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
  businessUnitLookup,
  createStaffMember,
  listStaffMembers,
  parsePin,
  staffSessionLookup,
} from '@bi/org';
import {
  type TillDeps,
  attachTillRegister,
  createSimulatedFiscalization,
  describeTillRegisters,
  findTillSettings,
  setTillSettings,
} from '@bi/till';

/**
 * Development data for the till: one of the seeded venues made ready to
 * sell, so that a sale can be rung up against a local stack without
 * setting everything up by hand.
 *
 * What it makes, each only if it is not there yet (checked record by
 * record, by its natural key):
 *
 *   - two tax classes on the company;
 *   - a small price list at the venue;
 *   - a business premises and a cash register whose cash goes to the
 *     chart's `Blagajna` account;
 *   - the venue's till settings (the accounts for cash movements
 *     included) and its register;
 *   - a waiter with an OIB, if `BI_DEV_STAFF_PIN` is set.
 *
 * Everything goes through the modules' own services on the user-mode
 * connection, like requests would.
 *
 * THE TAX RATES ARE PLACEHOLDERS. They are plausible, not verified: what
 * a real venue charges on which article is for its accountant to say
 * (see CLAUDE.md, TaxClass). Do not copy them into a customer's data.
 */

const VENUE = 'Caffe bar Centar';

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

// Prices in cents, tax included.
const PRICE_LIST: ReadonlyArray<{
  group: string;
  articles: ReadonlyArray<{ name: string; cents: bigint; taxClass: TaxClassName }>;
}> = [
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
];

const PREMISES = {
  code: 'POSL1',
  name: VENUE,
  address: { street: 'Trg slobode 2', postalCode: '31000', city: 'Osijek', country: 'HR' },
};
const CASH_REGISTER = { code: '1', name: 'Šank' };

// An invented person. The OIB passes the checksum and is plainly made up.
const WAITER = { name: 'Ana (demo)', oib: '11111111119' };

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
  const unitId = unitIds.get(VENUE);
  if (unitId === undefined) {
    throw new Error(`Seed: the venue "${VENUE}" does not exist.`);
  }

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
      }),
    ),
  );
  console.info(`Seed: created staff member "${WAITER.name}" at "${VENUE}".`);
}
