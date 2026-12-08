import {
  type ArticleGroupId,
  type BusinessUnitId,
  type LegalEntityId,
  type TaxClassId,
  createModuleRegistry,
  isErr,
  isOk,
  money,
  parseBasisPoints,
  parseOib,
  runWithTenantContext,
  unsafeArticleGroupId,
  unsafeArticleId,
  unsafeBusinessUnitId,
  unsafeTaxClassId,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  createLegalEntity,
  createTaxClass,
  deactivateTaxClass,
  financialModule,
  legalEntityLookup,
  taxClassLookup,
} from '@bi/financial';
import {
  INDUSTRIES,
  type Preset,
  businessUnitLookup,
  createBusinessUnit,
  deactivateBusinessUnit,
  orgModule,
} from '@bi/org';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type Article,
  type ArticleGroup,
  articleLookup,
  catalogModule,
  createArticle,
  createArticleGroup,
  deactivateArticle,
  deactivateArticleGroup,
  findArticleById,
  findArticleGroupById,
  listArticleGroups,
  listArticles,
  reactivateArticle,
  reactivateArticleGroup,
  updateArticle,
  updateArticleGroup,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  CATALOG_TENANT_A,
  CATALOG_TENANT_B,
  CATALOG_USER_A,
  CATALOG_USER_B,
  cleanupCatalogTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/**
 * The catalog end to end against the real database, with `org` and
 * `financial` wired in the way the composition root wires them: the
 * fixtures are created through their services, and the catalog services
 * receive their real lookups. That is why both are devDependencies of
 * this package while its production code imports only the `-api`
 * packages.
 */

const OIB_1 = '18683136487';
const OIB_2 = '12345678903';
const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

const registry = createModuleRegistry([financialModule, orgModule, catalogModule]);
// The services under test never look at a unit's module switches (the
// API guard does), so every industry gets an empty preset here.
const presets: readonly Preset[] = INDUSTRIES.map((key) => ({ key, name: key, modules: [] }));
const deps = { businessUnits: businessUnitLookup, taxClasses: taxClassLookup };

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;

/** The fixture every test starts from: one company, one cafe, one drinks tax class. */
let company: LegalEntityId;
let cafe: BusinessUnitId;
let drinksTax: TaxClassId;

type As = <T>(fn: () => Promise<T>) => Promise<T>;
const asA: As = (fn) =>
  runWithTenantContext({ tenantId: CATALOG_TENANT_A, userId: CATALOG_USER_A, roles: [] }, fn);
const asB: As = (fn) =>
  runWithTenantContext({ tenantId: CATALOG_TENANT_B, userId: CATALOG_USER_B, roles: [] }, fn);

async function legalEntity(as: As, name: string, oibRaw: string): Promise<LegalEntityId> {
  const oib = parseOib(oibRaw);
  if (!isOk(oib)) throw new Error('bad fixture OIB');
  const r = await as(() => createLegalEntity(userDb, { name, oib: oib.value }));
  if (!isOk(r)) throw new Error(`fixture legal entity: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

async function businessUnit(as: As, legalEntityId: LegalEntityId, name: string) {
  const r = await as(() =>
    createBusinessUnit(
      userDb,
      { legalEntities: legalEntityLookup, modules: registry, presets },
      { legalEntityId, name, industry: 'cafe' },
    ),
  );
  if (!isOk(r)) throw new Error(`fixture business unit: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

async function taxClass(as: As, legalEntityId: LegalEntityId, name: string, vat: number) {
  const vatRateBp = parseBasisPoints(vat);
  const zero = parseBasisPoints(0);
  if (!isOk(vatRateBp) || !isOk(zero)) throw new Error('bad fixture rate');
  const r = await as(() =>
    createTaxClass(userDb, {
      legalEntityId,
      name,
      vatRateBp: vatRateBp.value,
      consumptionTaxRateBp: zero.value,
    }),
  );
  if (!isOk(r)) throw new Error(`fixture tax class: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

async function group(name: string, businessUnitId: BusinessUnitId = cafe): Promise<ArticleGroup> {
  const r = await asA(() => createArticleGroup(userDb, deps, { businessUnitId, name }));
  if (!isOk(r)) throw new Error(`fixture group: ${JSON.stringify(r.error)}`);
  return r.value;
}

async function article(
  articleGroupId: ArticleGroupId,
  name: string,
  cents: bigint,
  overrides: Partial<Parameters<typeof createArticle>[2]> = {},
): Promise<Article> {
  const r = await asA(() =>
    createArticle(userDb, deps, {
      businessUnitId: cafe,
      articleGroupId,
      name,
      price: money(cents, 'EUR'),
      taxClassId: drinksTax,
      ...overrides,
    }),
  );
  if (!isOk(r)) throw new Error(`fixture article: ${JSON.stringify(r.error)}`);
  return r.value;
}

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupCatalogTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupCatalogTestData(superuserDb);
  company = await legalEntity(asA, 'Ugostiteljstvo d.o.o.', OIB_1);
  cafe = await businessUnit(asA, company, 'Caffe bar Centar');
  drinksTax = await taxClass(asA, company, 'Piće', 2500);
});

describe('article groups', () => {
  it('creates a group in a business unit and finds it there', async () => {
    const r = await asA(() =>
      createArticleGroup(userDb, deps, {
        businessUnitId: cafe,
        name: 'Kava',
        sortOrder: 2,
        metadata: { color: 'brown' },
      }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;

    expect(r.value).toMatchObject({
      tenantId: CATALOG_TENANT_A,
      businessUnitId: cafe,
      name: 'Kava',
      sortOrder: 2,
      isActive: true,
      deactivatedAt: null,
      metadata: { color: 'brown' },
    });
    const found = await asA(() =>
      withTenantTx(userDb, (tx) => findArticleGroupById(tx, cafe, r.value.id)),
    );
    expect(found).toEqual(r.value);
  });

  it('keeps names unique within a unit, ignoring case, and free across units', async () => {
    const coffee = await group('Kava');
    const dup = await asA(() =>
      createArticleGroup(userDb, deps, { businessUnitId: cafe, name: 'KAVA' }),
    );
    expect(isErr(dup) && dup.error).toEqual({
      kind: 'ArticleGroupNameAlreadyExists',
      name: 'KAVA',
    });

    const restaurant = await businessUnit(asA, company, 'Restoran');
    const elsewhere = await group('Kava', restaurant);
    expect(elsewhere.businessUnitId).toBe(restaurant);

    const beer = await group('Pivo');
    const renamed = await asA(() =>
      updateArticleGroup(userDb, deps, cafe, beer.id, { name: 'kava' }),
    );
    expect(isErr(renamed) && renamed.error.kind).toBe('ArticleGroupNameAlreadyExists');
    expect(coffee.name).toBe('Kava');
  });

  it('edits, deactivates and reactivates a group', async () => {
    const coffee = await group('Kava');

    const edited = await asA(() =>
      updateArticleGroup(userDb, deps, cafe, coffee.id, { name: 'Topli napici', sortOrder: 5 }),
    );
    expect(isOk(edited) && edited.value).toMatchObject({ name: 'Topli napici', sortOrder: 5 });

    const off = await asA(() => deactivateArticleGroup(userDb, deps, cafe, coffee.id, 'seasonal'));
    if (!isOk(off)) throw new Error('deactivate failed');
    expect(off.value.isActive).toBe(false);
    expect(off.value.deactivatedAt).toBeInstanceOf(Date);

    const again = await asA(() => deactivateArticleGroup(userDb, deps, cafe, coffee.id));
    expect(isOk(again) && again.value).toEqual(off.value);

    const inactiveEdit = await asA(() =>
      updateArticleGroup(userDb, deps, cafe, coffee.id, { name: 'x' }),
    );
    expect(isErr(inactiveEdit) && inactiveEdit.error.kind).toBe('CannotUpdateInactiveArticleGroup');

    const on = await asA(() => reactivateArticleGroup(userDb, deps, cafe, coffee.id, 'back'));
    if (!isOk(on)) throw new Error('reactivate failed');
    expect(on.value).toMatchObject({ isActive: true, deactivatedAt: null });
    expect(on.value.metadata.lifecycle_history).toMatchObject([
      { event: 'deactivate', reason: 'seasonal' },
      { event: 'reactivate', reason: 'back' },
    ]);
  });

  it('treats a group of another business unit as not found', async () => {
    const restaurant = await businessUnit(asA, company, 'Restoran');
    const theirs = await group('Vina', restaurant);

    const found = await asA(() =>
      withTenantTx(userDb, (tx) => findArticleGroupById(tx, cafe, theirs.id)),
    );
    expect(found).toBeNull();

    const edit = await asA(() => updateArticleGroup(userDb, deps, cafe, theirs.id, { name: 'x' }));
    expect(isErr(edit) && edit.error).toEqual({ kind: 'ArticleGroupNotFound', id: theirs.id });

    const off = await asA(() => deactivateArticleGroup(userDb, deps, cafe, theirs.id));
    expect(isErr(off) && off.error.kind).toBe('ArticleGroupNotFound');
  });

  it('lists the groups of a unit by name, hides inactive ones and pages', async () => {
    const restaurant = await businessUnit(asA, company, 'Restoran');
    const beer = await group('Pivo');
    const coffee = await group('Kava');
    const old = await group('Staro');
    await group('Vina', restaurant);
    await asA(() => deactivateArticleGroup(userDb, deps, cafe, old.id));

    const list = (
      includeInactive: boolean,
      cursor: Parameters<typeof listArticleGroups>[3],
      limit: number,
    ) =>
      asA(() =>
        withTenantTx(userDb, (tx) =>
          listArticleGroups(tx, cafe, { includeInactive }, cursor, limit),
        ),
      );

    expect((await list(false, null, 50)).articleGroups.map((g) => g.id)).toEqual([
      coffee.id,
      beer.id,
    ]);
    expect((await list(true, null, 50)).articleGroups).toHaveLength(3);

    const pageOne = await list(false, null, 1);
    const pageTwo = await list(false, pageOne.nextCursor, 1);
    expect(pageTwo.articleGroups.map((g) => g.id)).toEqual([beer.id]);
    expect(pageTwo.nextCursor).toBeNull();
  });
});

describe('articles', () => {
  it('creates an article with its price and takes the legal entity from the unit', async () => {
    const coffee = await group('Kava');
    const r = await asA(() =>
      createArticle(userDb, deps, {
        businessUnitId: cafe,
        articleGroupId: coffee.id,
        name: 'Espresso',
        price: money(180n, 'EUR'),
        taxClassId: drinksTax,
        sortOrder: 1,
      }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;

    expect(r.value).toMatchObject({
      tenantId: CATALOG_TENANT_A,
      businessUnitId: cafe,
      legalEntityId: company,
      articleGroupId: coffee.id,
      name: 'Espresso',
      price: money(180n, 'EUR'),
      taxClassId: drinksTax,
      sortOrder: 1,
      isActive: true,
      metadata: {},
    });
    const found = await asA(() =>
      withTenantTx(userDb, (tx) => findArticleById(tx, cafe, r.value.id)),
    );
    expect(found).toEqual(r.value);

    const free = await article(coffee.id, 'Čaša vode', 0n);
    expect(free.price).toEqual(money(0n, 'EUR'));
  });

  it('refuses a group that is missing, of another unit, or inactive', async () => {
    const restaurant = await businessUnit(asA, company, 'Restoran');
    const theirs = await group('Vina', restaurant);
    const closed = await group('Zatvoreno');
    await asA(() => deactivateArticleGroup(userDb, deps, cafe, closed.id));

    const create = (articleGroupId: ArticleGroupId) =>
      asA(() =>
        createArticle(userDb, deps, {
          businessUnitId: cafe,
          articleGroupId,
          name: 'Espresso',
          price: money(180n, 'EUR'),
          taxClassId: drinksTax,
        }),
      );

    for (const id of [unsafeArticleGroupId(UNKNOWN_ID), theirs.id]) {
      const r = await create(id);
      expect(isErr(r) && r.error).toEqual({ kind: 'ArticleGroupNotFound', articleGroupId: id });
    }
    const inactive = await create(closed.id);
    expect(isErr(inactive) && inactive.error).toEqual({
      kind: 'ArticleGroupInactive',
      articleGroupId: closed.id,
    });
  });

  it('refuses a tax class that is missing, of another company, or inactive', async () => {
    const coffee = await group('Kava');
    const otherCompany = await legalEntity(asA, 'Gradnja d.o.o.', OIB_2);
    const theirTax = await taxClass(asA, otherCompany, 'Usluge', 2500);
    const oldTax = await taxClass(asA, company, 'Staro', 500);
    await asA(() => deactivateTaxClass(userDb, oldTax));

    const create = (taxClassId: TaxClassId) =>
      asA(() =>
        createArticle(userDb, deps, {
          businessUnitId: cafe,
          articleGroupId: coffee.id,
          name: 'Espresso',
          price: money(180n, 'EUR'),
          taxClassId,
        }),
      );

    for (const id of [unsafeTaxClassId(UNKNOWN_ID), theirTax]) {
      const r = await create(id);
      expect(isErr(r) && r.error).toEqual({ kind: 'TaxClassNotFound', taxClassId: id });
    }
    const inactive = await create(oldTax);
    expect(isErr(inactive) && inactive.error).toEqual({
      kind: 'TaxClassInactive',
      taxClassId: oldTax,
    });
  });

  it('refuses a negative price and a name already used in the unit', async () => {
    const coffee = await group('Kava');
    await article(coffee.id, 'Espresso', 180n);

    const negative = await asA(() =>
      createArticle(userDb, deps, {
        businessUnitId: cafe,
        articleGroupId: coffee.id,
        name: 'Popust',
        price: money(-100n, 'EUR'),
        taxClassId: drinksTax,
      }),
    );
    expect(isErr(negative) && negative.error).toEqual({
      kind: 'NegativePrice',
      price: money(-100n, 'EUR'),
    });

    const dup = await asA(() =>
      createArticle(userDb, deps, {
        businessUnitId: cafe,
        articleGroupId: coffee.id,
        name: 'ESPRESSO',
        price: money(200n, 'EUR'),
        taxClassId: drinksTax,
      }),
    );
    expect(isErr(dup) && dup.error).toEqual({ kind: 'ArticleNameAlreadyExists', name: 'ESPRESSO' });
  });

  it('changes the price, the group and the tax class', async () => {
    const coffee = await group('Kava');
    const beer = await group('Pivo');
    const foodTax = await taxClass(asA, company, 'Hrana', 1300);
    const espresso = await article(coffee.id, 'Espresso', 180n);

    const r = await asA(() =>
      updateArticle(userDb, deps, cafe, espresso.id, {
        price: money(200n, 'EUR'),
        articleGroupId: beer.id,
        taxClassId: foodTax,
        name: 'Espresso dupli',
      }),
    );
    expect(isOk(r) && r.value).toMatchObject({
      name: 'Espresso dupli',
      price: money(200n, 'EUR'),
      articleGroupId: beer.id,
      taxClassId: foodTax,
    });

    const noop = await asA(() => updateArticle(userDb, deps, cafe, espresso.id, {}));
    expect(isOk(noop) && isOk(r) && noop.value).toEqual(isOk(r) ? r.value : null);
  });

  it('checks only what an edit changes, so an article keeps a tax class deactivated later', async () => {
    const coffee = await group('Kava');
    const espresso = await article(coffee.id, 'Espresso', 180n);
    await asA(() => deactivateTaxClass(userDb, drinksTax));

    const priceOnly = await asA(() =>
      updateArticle(userDb, deps, cafe, espresso.id, { price: money(190n, 'EUR') }),
    );
    expect(isOk(priceOnly) && priceOnly.value).toMatchObject({
      price: money(190n, 'EUR'),
      taxClassId: drinksTax,
    });

    const sameClassAgain = await asA(() =>
      updateArticle(userDb, deps, cafe, espresso.id, { taxClassId: drinksTax }),
    );
    expect(isErr(sameClassAgain) && sameClassAgain.error.kind).toBe('TaxClassInactive');

    const negative = await asA(() =>
      updateArticle(userDb, deps, cafe, espresso.id, { price: money(-1n, 'EUR') }),
    );
    expect(isErr(negative) && negative.error.kind).toBe('NegativePrice');
  });

  it('deactivates and reactivates an article, and refuses edits while inactive', async () => {
    const coffee = await group('Kava');
    const espresso = await article(coffee.id, 'Espresso', 180n);

    const off = await asA(() => deactivateArticle(userDb, deps, cafe, espresso.id, 'off the menu'));
    if (!isOk(off)) throw new Error('deactivate failed');
    expect(off.value.isActive).toBe(false);

    const edit = await asA(() =>
      updateArticle(userDb, deps, cafe, espresso.id, { price: money(1n, 'EUR') }),
    );
    expect(isErr(edit) && edit.error).toEqual({
      kind: 'CannotUpdateInactiveArticle',
      id: espresso.id,
    });

    const on = await asA(() => reactivateArticle(userDb, deps, cafe, espresso.id));
    expect(isOk(on) && on.value).toMatchObject({ isActive: true, deactivatedAt: null });

    const missing = unsafeArticleId(UNKNOWN_ID);
    const notFound = await asA(() => deactivateArticle(userDb, deps, cafe, missing));
    expect(isErr(notFound) && notFound.error).toEqual({ kind: 'ArticleNotFound', id: missing });
  });

  it('lists the articles of a unit, by group, hides inactive ones and pages', async () => {
    const coffee = await group('Kava');
    const beer = await group('Pivo');
    const macchiato = await article(coffee.id, 'Macchiato', 200n);
    const espresso = await article(coffee.id, 'Espresso', 180n);
    const lager = await article(beer.id, 'Točeno 0,5', 350n);
    const old = await article(coffee.id, 'Staro', 100n);
    await asA(() => deactivateArticle(userDb, deps, cafe, old.id));

    const list = (
      filters: Parameters<typeof listArticles>[2],
      cursor: Parameters<typeof listArticles>[3] = null,
      limit = 50,
    ) => asA(() => withTenantTx(userDb, (tx) => listArticles(tx, cafe, filters, cursor, limit)));

    expect((await list({})).articles.map((a) => a.id)).toEqual([
      espresso.id,
      macchiato.id,
      lager.id,
    ]);
    expect((await list({ articleGroupId: beer.id })).articles.map((a) => a.id)).toEqual([lager.id]);
    expect(
      (await list({ articleGroupId: coffee.id, includeInactive: true })).articles,
    ).toHaveLength(3);

    const pageOne = await list({}, null, 2);
    const pageTwo = await list({}, pageOne.nextCursor, 2);
    expect(pageTwo.articles.map((a) => a.id)).toEqual([lager.id]);
    expect(pageTwo.nextCursor).toBeNull();
  });
});

describe('catalog: business unit and tenant boundaries', () => {
  it('refuses every write for a unit that is missing or closed, and keeps reading it', async () => {
    const coffee = await group('Kava');
    const espresso = await article(coffee.id, 'Espresso', 180n);
    const missing = unsafeBusinessUnitId(UNKNOWN_ID);

    const unknown = await asA(() =>
      createArticleGroup(userDb, deps, { businessUnitId: missing, name: 'x' }),
    );
    expect(isErr(unknown) && unknown.error).toEqual({
      kind: 'BusinessUnitNotFound',
      businessUnitId: missing,
    });

    const off = await asA(() => deactivateBusinessUnit(userDb, cafe));
    expect(isOk(off)).toBe(true);

    const writes = await asA(async () => [
      await createArticleGroup(userDb, deps, { businessUnitId: cafe, name: 'Novo' }),
      await updateArticleGroup(userDb, deps, cafe, coffee.id, { name: 'x' }),
      await deactivateArticleGroup(userDb, deps, cafe, coffee.id),
      await createArticle(userDb, deps, {
        businessUnitId: cafe,
        articleGroupId: coffee.id,
        name: 'Novo',
        price: money(100n, 'EUR'),
        taxClassId: drinksTax,
      }),
      await updateArticle(userDb, deps, cafe, espresso.id, { price: money(1n, 'EUR') }),
      await deactivateArticle(userDb, deps, cafe, espresso.id),
    ]);
    expect(writes.map((r) => (isErr(r) ? r.error.kind : 'ok'))).toEqual(
      Array.from({ length: 6 }, () => 'BusinessUnitInactive'),
    );

    const stillThere = await asA(() =>
      withTenantTx(userDb, (tx) => listArticles(tx, cafe, {}, null, 50)),
    );
    expect(stillThere.articles.map((a) => a.id)).toEqual([espresso.id]);
  });

  it('shows another tenant nothing and lets it change nothing', async () => {
    const coffee = await group('Kava');
    const espresso = await article(coffee.id, 'Espresso', 180n);

    const seen = await asB(() =>
      withTenantTx(userDb, async (tx) => ({
        group: await findArticleGroupById(tx, cafe, coffee.id),
        article: await findArticleById(tx, cafe, espresso.id),
        groups: (await listArticleGroups(tx, cafe, { includeInactive: true }, null, 50))
          .articleGroups,
        articles: (await listArticles(tx, cafe, { includeInactive: true }, null, 50)).articles,
      })),
    );
    expect(seen).toEqual({ group: null, article: null, groups: [], articles: [] });

    const writes = await asB(async () => [
      await createArticleGroup(userDb, deps, { businessUnitId: cafe, name: 'Tuđe' }),
      await updateArticle(userDb, deps, cafe, espresso.id, { price: money(1n, 'EUR') }),
      await deactivateArticle(userDb, deps, cafe, espresso.id),
    ]);
    expect(writes.map((r) => (isErr(r) ? r.error.kind : 'ok'))).toEqual(
      Array.from({ length: 3 }, () => 'BusinessUnitNotFound'),
    );

    // Tenant B's own unit cannot hold an article that uses tenant A's group or tax class.
    const theirCompany = await legalEntity(asB, 'B d.o.o.', OIB_1);
    const theirUnit = await businessUnit(asB, theirCompany, 'B bar');
    const theirTax = await taxClass(asB, theirCompany, 'Piće', 2500);
    const theirGroup = await asB(() =>
      createArticleGroup(userDb, deps, { businessUnitId: theirUnit, name: 'Kava' }),
    );
    if (!isOk(theirGroup)) throw new Error('fixture failed');
    const crossGroup = await asB(() =>
      createArticle(userDb, deps, {
        businessUnitId: theirUnit,
        articleGroupId: coffee.id,
        name: 'x',
        price: money(1n, 'EUR'),
        taxClassId: theirTax,
      }),
    );
    expect(isErr(crossGroup) && crossGroup.error.kind).toBe('ArticleGroupNotFound');
    const crossTax = await asB(() =>
      createArticle(userDb, deps, {
        businessUnitId: theirUnit,
        articleGroupId: theirGroup.value.id,
        name: 'x',
        price: money(1n, 'EUR'),
        taxClassId: drinksTax,
      }),
    );
    expect(isErr(crossTax) && crossTax.error.kind).toBe('TaxClassNotFound');
  });
});

describe('articleLookup: what a module that sells is told', () => {
  it('returns the asked articles of the unit with group name and price, active or not', async () => {
    const coffee = await group('Kava');
    const juices = await group('Sokovi');
    const espresso = await article(coffee.id, 'Espresso', 180n);
    const juice = await article(juices.id, 'Sok od naranče', 350n);
    const unasked = await article(coffee.id, 'Cappuccino', 220n);
    const gone = await article(coffee.id, 'Bijela kava', 240n);
    const off = await asA(() => deactivateArticle(userDb, deps, cafe, gone.id));
    expect(isOk(off)).toBe(true);

    const found = await asA(() =>
      withTenantTx(userDb, (tx) =>
        articleLookup.findArticles(tx, cafe, [
          espresso.id,
          juice.id,
          gone.id,
          unsafeArticleId(UNKNOWN_ID),
        ]),
      ),
    );

    const byName = [...found].sort((a, b) => a.name.localeCompare(b.name));
    expect(byName).toEqual([
      {
        id: gone.id,
        businessUnitId: cafe,
        name: 'Bijela kava',
        articleGroupId: coffee.id,
        articleGroupName: 'Kava',
        price: money(240n, 'EUR'),
        taxClassId: drinksTax,
        isActive: false,
      },
      {
        id: espresso.id,
        businessUnitId: cafe,
        name: 'Espresso',
        articleGroupId: coffee.id,
        articleGroupName: 'Kava',
        price: money(180n, 'EUR'),
        taxClassId: drinksTax,
        isActive: true,
      },
      {
        id: juice.id,
        businessUnitId: cafe,
        name: 'Sok od naranče',
        articleGroupId: juices.id,
        articleGroupName: 'Sokovi',
        price: money(350n, 'EUR'),
        taxClassId: drinksTax,
        isActive: true,
      },
    ]);
    expect(found.map((a) => a.id)).not.toContain(unasked.id);
  });

  it('answers with nothing for an empty list, another unit, or another tenant', async () => {
    const coffee = await group('Kava');
    const espresso = await article(coffee.id, 'Espresso', 180n);
    const restaurant = await businessUnit(asA, company, 'Restoran');

    const none = await asA(() =>
      withTenantTx(userDb, (tx) => articleLookup.findArticles(tx, cafe, [])),
    );
    expect(none).toEqual([]);

    const otherUnit = await asA(() =>
      withTenantTx(userDb, (tx) => articleLookup.findArticles(tx, restaurant, [espresso.id])),
    );
    expect(otherUnit).toEqual([]);

    const otherTenant = await asB(() =>
      withTenantTx(userDb, (tx) => articleLookup.findArticles(tx, cafe, [espresso.id])),
    );
    expect(otherTenant).toEqual([]);
  });
});

describe('catalog migration 0000: what the database itself refuses', () => {
  function expectConstraintViolation(error: unknown, expectedName: string): void {
    if (typeof error !== 'object' || error === null) {
      throw new Error(`expected a Postgres error object, got ${JSON.stringify(error)}`);
    }
    const record = error as Record<string, unknown>;
    if (record.constraint_name === expectedName) return;
    throw new Error(
      `expected constraint ${expectedName}, got ${String(record.constraint_name)}: ${String(record.message)}`,
    );
  }

  async function refused(statement: ReturnType<typeof sql>): Promise<unknown> {
    try {
      await serviceDb.execute(statement);
    } catch (e: unknown) {
      return e;
    }
    throw new Error('expected the statement to be refused, but it succeeded');
  }

  const insertArticleRaw = (c: {
    unit?: string;
    legalEntity?: string;
    group: string;
    taxClass?: string;
    price?: number;
    name?: string;
  }) =>
    refused(sql`
      insert into app.articles
        (tenant_id, business_unit_id, legal_entity_id, article_group_id, name,
         price_amount, price_currency, tax_class_id)
      values
        (${CATALOG_TENANT_A}, ${c.unit ?? cafe}, ${c.legalEntity ?? company}, ${c.group},
         ${c.name ?? 'Raw'}, ${c.price ?? 100}, 'EUR', ${c.taxClass ?? drinksTax})
    `);

  it('refuses an article whose tax class belongs to another company', async () => {
    const coffee = await group('Kava');
    const otherCompany = await legalEntity(asA, 'Gradnja d.o.o.', OIB_2);
    const theirTax = await taxClass(asA, otherCompany, 'Usluge', 2500);

    expectConstraintViolation(
      await insertArticleRaw({ group: coffee.id, taxClass: theirTax }),
      'articles_tax_class_in_legal_entity_fk',
    );
    // Claiming the other company as the article's legal entity does not help:
    // then the business unit no longer matches.
    expectConstraintViolation(
      await insertArticleRaw({ group: coffee.id, taxClass: theirTax, legalEntity: otherCompany }),
      'articles_business_unit_in_legal_entity_fk',
    );
  });

  it('refuses an article whose group belongs to another business unit', async () => {
    const restaurant = await businessUnit(asA, company, 'Restoran');
    const theirs = await group('Vina', restaurant);
    expectConstraintViolation(
      await insertArticleRaw({ group: theirs.id }),
      'articles_group_in_business_unit_fk',
    );
  });

  it('refuses a negative price, a blank name and a negative sort order', async () => {
    const coffee = await group('Kava');
    expectConstraintViolation(
      await insertArticleRaw({ group: coffee.id, price: -1 }),
      'articles_price_not_negative_check',
    );
    expectConstraintViolation(
      await insertArticleRaw({ group: coffee.id, name: ' x' }),
      'articles_name_check',
    );
    const e = await refused(sql`
      insert into app.article_groups (tenant_id, business_unit_id, name, sort_order)
      values (${CATALOG_TENANT_A}, ${cafe}, 'Raw', -1)
    `);
    expectConstraintViolation(e, 'article_groups_sort_order_check');
  });

  it('gives the application role no way to delete a group or an article', async () => {
    const coffee = await group('Kava');
    const espresso = await article(coffee.id, 'Espresso', 180n);
    for (const statement of [
      sql`delete from app.articles where id = ${espresso.id}`,
      sql`delete from app.article_groups where id = ${coffee.id}`,
    ]) {
      await expect(asA(() => withTenantTx(userDb, (tx) => tx.execute(statement)))).rejects.toThrow(
        /permission denied/,
      );
    }
  });
});
