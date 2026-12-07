import {
  type BasisPoints,
  type LegalEntityId,
  type TaxClassId,
  isErr,
  isOk,
  money,
  parseBasisPoints,
  splitTaxInclusive,
  unsafeLegalEntityId,
  unsafeTaxClassId,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type TaxClass,
  createTaxClass,
  deactivateTaxClass,
  findTaxClassById,
  listTaxClasses,
  reactivateTaxClass,
  taxClassLookup,
  updateTaxClass,
} from '../src/index.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { ACTOR_A, ACTOR_B, type Actor, OIB_ONE, OIB_TWO, as } from './helpers/ledger-fixture.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_USER_A,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let legalEntityId: LegalEntityId;

function bp(value: number): BasisPoints {
  const r = parseBasisPoints(value);
  if (!isOk(r)) throw new Error(`fixture rate ${value} is invalid`);
  return r.value;
}

async function createLe(actor: Actor, oib = OIB_ONE, name = 'Tax Test Co'): Promise<LegalEntityId> {
  const r = await as(actor, () => createLegalEntity(userDb, { name, oib }));
  if (!isOk(r)) throw new Error(`createLe: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

/** A drinks class at 25% VAT and 3% consumption tax, unless overridden. */
async function createOk(
  overrides: Partial<Parameters<typeof createTaxClass>[1]> = {},
  actor: Actor = ACTOR_A,
): Promise<TaxClass> {
  const r = await as(actor, () =>
    createTaxClass(userDb, {
      legalEntityId,
      name: 'Piće',
      vatRateBp: bp(2500),
      consumptionTaxRateBp: bp(300),
      ...overrides,
    }),
  );
  if (!isOk(r)) throw new Error(`createOk: ${JSON.stringify(r.error)}`);
  return r.value;
}

function find(id: TaxClassId, actor: Actor = ACTOR_A): Promise<TaxClass | null> {
  return as(actor, () => withTenantTx(userDb, (tx) => findTaxClassById(tx, id)));
}

function rateHistory(taxClass: TaxClass): unknown[] {
  const history = taxClass.metadata.rate_history;
  return Array.isArray(history) ? history : [];
}

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupFinancialTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupFinancialTestData(superuserDb);
  legalEntityId = await createLe(ACTOR_A);
});

describe('createTaxClass', () => {
  it('creates an active class with the rates given', async () => {
    const r = await as(ACTOR_A, () =>
      createTaxClass(userDb, {
        legalEntityId,
        name: 'Piće',
        vatRateBp: bp(2500),
        consumptionTaxRateBp: bp(300),
        metadata: { note: 'Osijek' },
      }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;

    expect(r.value).toMatchObject({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId,
      name: 'Piće',
      vatRateBp: 2500,
      consumptionTaxRateBp: 300,
      isActive: true,
      deactivatedAt: null,
      metadata: { note: 'Osijek' },
    });
    expect(await find(r.value.id)).toEqual(r.value);
  });

  it('accepts a rate of 0 for a tax that is not charged', async () => {
    const food = await createOk({
      name: 'Hrana',
      vatRateBp: bp(1300),
      consumptionTaxRateBp: bp(0),
    });
    expect([food.vatRateBp, food.consumptionTaxRateBp]).toEqual([1300, 0]);

    const untaxed = await createOk({
      name: 'Neoporezivo',
      vatRateBp: bp(0),
      consumptionTaxRateBp: bp(0),
    });
    expect([untaxed.vatRateBp, untaxed.consumptionTaxRateBp]).toEqual([0, 0]);
    expect(untaxed.metadata).toEqual({});
  });

  it('reports a legal entity that is missing or in another tenant as not found', async () => {
    const missing = unsafeLegalEntityId(MISSING_UUID);
    const r = await as(ACTOR_A, () =>
      createTaxClass(userDb, {
        legalEntityId: missing,
        name: 'Piće',
        vatRateBp: bp(2500),
        consumptionTaxRateBp: bp(0),
      }),
    );
    expect(isErr(r) && r.error).toEqual({ kind: 'LegalEntityNotFound', legalEntityId: missing });

    // Tenant B naming tenant A's legal entity.
    const fromB = await as(ACTOR_B, () =>
      createTaxClass(userDb, {
        legalEntityId,
        name: 'Piće',
        vatRateBp: bp(2500),
        consumptionTaxRateBp: bp(0),
      }),
    );
    expect(isErr(fromB) && fromB.error).toEqual({ kind: 'LegalEntityNotFound', legalEntityId });
  });

  it('refuses a name already used in the legal entity, ignoring case and counting inactive classes', async () => {
    const first = await createOk({ name: 'Piće' });

    for (const name of ['Piće', 'piće', 'PIĆE']) {
      const r = await as(ACTOR_A, () =>
        createTaxClass(userDb, {
          legalEntityId,
          name,
          vatRateBp: bp(1300),
          consumptionTaxRateBp: bp(0),
        }),
      );
      expect(isErr(r) && r.error).toEqual({
        kind: 'TaxClassNameAlreadyExists',
        legalEntityId,
        name,
      });
    }

    const d = await as(ACTOR_A, () => deactivateTaxClass(userDb, first.id));
    expect(isOk(d)).toBe(true);
    const afterDeactivation = await as(ACTOR_A, () =>
      createTaxClass(userDb, {
        legalEntityId,
        name: 'Piće',
        vatRateBp: bp(2500),
        consumptionTaxRateBp: bp(0),
      }),
    );
    expect(isErr(afterDeactivation) && afterDeactivation.error.kind).toBe(
      'TaxClassNameAlreadyExists',
    );
  });

  it('allows the same name in another legal entity of the same tenant', async () => {
    await createOk({ name: 'Piće' });
    const second = await createLe(ACTOR_A, OIB_TWO, 'Second Co');
    const other = await createOk({ legalEntityId: second, name: 'Piće' });
    expect(other.legalEntityId).toBe(second);
  });
});

describe('tax classes: tenant isolation', () => {
  it('hides a class from another tenant and lets it change nothing', async () => {
    const taxClass = await createOk();

    expect(await find(taxClass.id, ACTOR_B)).toBeNull();

    const page = await as(ACTOR_B, () =>
      withTenantTx(userDb, (tx) => listTaxClasses(tx, { includeInactive: true }, null, 50)),
    );
    expect(page.taxClasses).toEqual([]);

    const update = await as(ACTOR_B, () =>
      updateTaxClass(userDb, taxClass.id, { vatRateBp: bp(0) }),
    );
    expect(isErr(update) && update.error).toEqual({ kind: 'TaxClassNotFound', id: taxClass.id });

    const deactivate = await as(ACTOR_B, () => deactivateTaxClass(userDb, taxClass.id));
    expect(isErr(deactivate) && deactivate.error.kind).toBe('TaxClassNotFound');

    expect(await find(taxClass.id)).toEqual(taxClass);
  });
});

describe('updateTaxClass', () => {
  it('renames a class without touching the rates or the rate history', async () => {
    const taxClass = await createOk();
    const r = await as(ACTOR_A, () =>
      updateTaxClass(userDb, taxClass.id, { name: 'Pića i napici' }),
    );

    expect(isOk(r) && r.value).toMatchObject({
      name: 'Pića i napici',
      vatRateBp: 2500,
      consumptionTaxRateBp: 300,
    });
    if (isOk(r)) expect(rateHistory(r.value)).toEqual([]);
  });

  it('changes a rate and records the old and new values, who and when', async () => {
    const taxClass = await createOk();
    const r = await as(ACTOR_A, () =>
      updateTaxClass(userDb, taxClass.id, { consumptionTaxRateBp: bp(200) }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;

    expect([r.value.vatRateBp, r.value.consumptionTaxRateBp]).toEqual([2500, 200]);
    const history = rateHistory(r.value);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      vatRateBp: { from: 2500, to: 2500 },
      consumptionTaxRateBp: { from: 300, to: 200 },
      by: FINANCIAL_USER_A,
    });
    expect(history[0]).toHaveProperty('occurredAt');

    // A second change appends; the first entry stays.
    const again = await as(ACTOR_A, () =>
      updateTaxClass(userDb, taxClass.id, { vatRateBp: bp(1300), consumptionTaxRateBp: bp(0) }),
    );
    if (!isOk(again)) throw new Error('second update failed');
    expect(rateHistory(again.value)).toHaveLength(2);
    expect(rateHistory(again.value)[1]).toMatchObject({
      vatRateBp: { from: 2500, to: 1300 },
      consumptionTaxRateBp: { from: 200, to: 0 },
    });
  });

  it('records nothing when a rate is sent unchanged', async () => {
    const taxClass = await createOk();
    const r = await as(ACTOR_A, () =>
      updateTaxClass(userDb, taxClass.id, { vatRateBp: bp(2500), consumptionTaxRateBp: bp(300) }),
    );
    expect(isOk(r) && rateHistory(r.value)).toEqual([]);
  });

  it('keeps the rate change on record when metadata is replaced in the same call', async () => {
    const taxClass = await createOk({ metadata: { note: 'old' } });
    const r = await as(ACTOR_A, () =>
      updateTaxClass(userDb, taxClass.id, { vatRateBp: bp(1300), metadata: { note: 'new' } }),
    );
    if (!isOk(r)) throw new Error('update failed');
    expect(r.value.metadata.note).toBe('new');
    expect(rateHistory(r.value)).toHaveLength(1);
  });

  it('replaces metadata wholesale when no rate moves', async () => {
    const taxClass = await createOk({ metadata: { a: 1, b: 2 } });
    const r = await as(ACTOR_A, () => updateTaxClass(userDb, taxClass.id, { metadata: { c: 3 } }));
    expect(isOk(r) && r.value.metadata).toEqual({ c: 3 });
  });

  it('treats an empty change as a no-op', async () => {
    const taxClass = await createOk();
    const r = await as(ACTOR_A, () => updateTaxClass(userDb, taxClass.id, {}));
    expect(isOk(r) && r.value).toEqual(taxClass);
  });

  it('refuses a class that does not exist, an inactive class and a taken name', async () => {
    const missing = unsafeTaxClassId(MISSING_UUID);
    const notFound = await as(ACTOR_A, () => updateTaxClass(userDb, missing, { name: 'x' }));
    expect(isErr(notFound) && notFound.error).toEqual({ kind: 'TaxClassNotFound', id: missing });

    const drinks = await createOk({ name: 'Piće' });
    const food = await createOk({
      name: 'Hrana',
      vatRateBp: bp(1300),
      consumptionTaxRateBp: bp(0),
    });

    const taken = await as(ACTOR_A, () => updateTaxClass(userDb, food.id, { name: 'piće' }));
    expect(isErr(taken) && taken.error).toEqual({
      kind: 'TaxClassNameAlreadyExists',
      name: 'piće',
    });

    const d = await as(ACTOR_A, () => deactivateTaxClass(userDb, drinks.id));
    expect(isOk(d)).toBe(true);
    const inactive = await as(ACTOR_A, () =>
      updateTaxClass(userDb, drinks.id, { vatRateBp: bp(1300) }),
    );
    expect(isErr(inactive) && inactive.error).toEqual({
      kind: 'CannotUpdateInactiveTaxClass',
      id: drinks.id,
    });
    expect((await find(drinks.id))?.vatRateBp).toBe(2500);
  });

  it('records every one of several concurrent rate changes', async () => {
    const taxClass = await createOk({ vatRateBp: bp(0), consumptionTaxRateBp: bp(0) });
    const newRates = [100, 200, 300, 400, 500, 600];

    const results = await Promise.all(
      newRates.map((rate) =>
        as(ACTOR_A, () => updateTaxClass(userDb, taxClass.id, { vatRateBp: bp(rate) })),
      ),
    );
    expect(results.every(isOk)).toBe(true);

    const final = await find(taxClass.id);
    if (final === null) throw new Error('class disappeared');
    const history = rateHistory(final) as Array<{ vatRateBp: { from: number; to: number } }>;

    // Six edits, six entries, and each starts where the previous one ended.
    expect(history).toHaveLength(newRates.length);
    expect(history.map((h) => h.vatRateBp.to).sort((a, b) => a - b)).toEqual(newRates);
    expect(history[0]?.vatRateBp.from).toBe(0);
    for (let i = 1; i < history.length; i += 1) {
      expect(history[i]?.vatRateBp.from).toBe(history[i - 1]?.vatRateBp.to);
    }
    expect(final.vatRateBp).toBe(history[history.length - 1]?.vatRateBp.to);
  });
});

describe('deactivateTaxClass / reactivateTaxClass', () => {
  it('deactivates and reactivates, recording the reasons', async () => {
    const taxClass = await createOk();

    const off = await as(ACTOR_A, () => deactivateTaxClass(userDb, taxClass.id, 'rate abolished'));
    if (!isOk(off)) throw new Error('deactivate failed');
    expect(off.value.isActive).toBe(false);
    expect(off.value.deactivatedAt).toBeInstanceOf(Date);
    expect(off.value.metadata.lifecycle_history).toMatchObject([
      { event: 'deactivate', reason: 'rate abolished' },
    ]);

    const on = await as(ACTOR_A, () => reactivateTaxClass(userDb, taxClass.id, 'needed again'));
    if (!isOk(on)) throw new Error('reactivate failed');
    expect(on.value).toMatchObject({ isActive: true, deactivatedAt: null, name: 'Piće' });
    expect(on.value.metadata.lifecycle_history).toMatchObject([
      { event: 'deactivate', reason: 'rate abolished' },
      { event: 'reactivate', reason: 'needed again' },
    ]);
  });

  it('is idempotent: repeating without a reason changes nothing', async () => {
    const taxClass = await createOk();

    const alreadyActive = await as(ACTOR_A, () => reactivateTaxClass(userDb, taxClass.id));
    expect(isOk(alreadyActive) && alreadyActive.value).toEqual(taxClass);

    const first = await as(ACTOR_A, () => deactivateTaxClass(userDb, taxClass.id));
    const second = await as(ACTOR_A, () => deactivateTaxClass(userDb, taxClass.id));
    if (!isOk(first) || !isOk(second)) throw new Error('deactivate failed');
    expect(second.value).toEqual(first.value);

    // Repeating with a reason records the attempt and keeps the original time.
    const third = await as(ACTOR_A, () => deactivateTaxClass(userDb, taxClass.id, 'again'));
    if (!isOk(third)) throw new Error('deactivate failed');
    expect(third.value.deactivatedAt).toEqual(first.value.deactivatedAt);
    expect(third.value.metadata.lifecycle_history).toHaveLength(2);
  });

  it('reports a class that does not exist', async () => {
    const missing = unsafeTaxClassId(MISSING_UUID);
    const off = await as(ACTOR_A, () => deactivateTaxClass(userDb, missing));
    const on = await as(ACTOR_A, () => reactivateTaxClass(userDb, missing));
    expect(isErr(off) && off.error).toEqual({ kind: 'TaxClassNotFound', id: missing });
    expect(isErr(on) && on.error).toEqual({ kind: 'TaxClassNotFound', id: missing });
  });
});

describe('listTaxClasses', () => {
  const list = (
    filters: Parameters<typeof listTaxClasses>[1],
    cursor: Parameters<typeof listTaxClasses>[2] = null,
    limit = 50,
  ) => as(ACTOR_A, () => withTenantTx(userDb, (tx) => listTaxClasses(tx, filters, cursor, limit)));

  it('lists by name, filters by legal entity and hides inactive classes by default', async () => {
    const second = await createLe(ACTOR_A, OIB_TWO, 'Second Co');
    const drinks = await createOk({ name: 'Piće' });
    const food = await createOk({
      name: 'Hrana',
      vatRateBp: bp(1300),
      consumptionTaxRateBp: bp(0),
    });
    const old = await createOk({ name: 'Staro', vatRateBp: bp(500), consumptionTaxRateBp: bp(0) });
    const elsewhere = await createOk({ legalEntityId: second, name: 'Piće' });
    const d = await as(ACTOR_A, () => deactivateTaxClass(userDb, old.id));
    expect(isOk(d)).toBe(true);

    const mine = await list({ legalEntityId });
    expect(mine.taxClasses.map((c) => c.id)).toEqual([food.id, drinks.id]);
    expect(mine.nextCursor).toBeNull();

    const withInactive = await list({ legalEntityId, includeInactive: true });
    expect(withInactive.taxClasses.map((c) => c.name)).toEqual(['Hrana', 'Piće', 'Staro']);

    const other = await list({ legalEntityId: second });
    expect(other.taxClasses.map((c) => c.id)).toEqual([elsewhere.id]);

    const all = await list({});
    expect(all.taxClasses).toHaveLength(3);
  });

  it('pages with a cursor', async () => {
    const a = await createOk({ name: 'A' });
    const b = await createOk({ name: 'B' });
    const c = await createOk({ name: 'C' });

    const pageOne = await list({ legalEntityId }, null, 2);
    expect(pageOne.taxClasses.map((t) => t.id)).toEqual([a.id, b.id]);
    expect(pageOne.nextCursor).toEqual({ name: 'B', id: b.id });

    const pageTwo = await list({ legalEntityId }, pageOne.nextCursor, 2);
    expect(pageTwo.taxClasses.map((t) => t.id)).toEqual([c.id]);
    expect(pageTwo.nextCursor).toBeNull();
  });
});

describe('a stored tax class splits a price', () => {
  it('can be handed to splitTaxInclusive as it is', async () => {
    const drinks = await createOk();
    const stored = await find(drinks.id);
    if (stored === null) throw new Error('class disappeared');

    const parts = splitTaxInclusive(money(1000n, 'EUR'), stored);
    expect([parts.net.amount, parts.vat.amount, parts.consumptionTax.amount]).toEqual([
      782n,
      195n,
      23n,
    ]);
  });
});

describe('app.tax_classes: what the database itself refuses', () => {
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

  async function rawInsert(columns: {
    name?: string;
    vat?: number;
    consumption?: number;
    isActive?: boolean;
  }): Promise<unknown> {
    try {
      await serviceDb.execute(sql`
        insert into app.tax_classes
          (tenant_id, legal_entity_id, name, vat_rate_bp, consumption_tax_rate_bp, is_active)
        values
          (${FINANCIAL_TENANT_A}, ${legalEntityId}, ${columns.name ?? 'Raw'},
           ${columns.vat ?? 2500}, ${columns.consumption ?? 0}, ${columns.isActive ?? true})
      `);
    } catch (e: unknown) {
      return e;
    }
    throw new Error('expected the insert to be refused, but it succeeded');
  }

  it('refuses rates outside 0 to 10000', async () => {
    for (const vat of [-1, 10_001]) {
      expectConstraintViolation(await rawInsert({ vat }), 'tax_classes_vat_rate_bp_check');
    }
    for (const consumption of [-1, 10_001]) {
      expectConstraintViolation(
        await rawInsert({ consumption }),
        'tax_classes_consumption_tax_rate_bp_check',
      );
    }
  });

  it('refuses a name that is empty, untrimmed or too long', async () => {
    for (const name of ['', ' Piće', 'Piće ', 'x'.repeat(121)]) {
      expectConstraintViolation(await rawInsert({ name }), 'tax_classes_name_check');
    }
  });

  it('refuses an inactive row without a deactivation time', async () => {
    expectConstraintViolation(
      await rawInsert({ isActive: false }),
      'tax_classes_deactivation_consistency_check',
    );
  });

  it('gives the application role no way to delete a class', async () => {
    const taxClass = await createOk();
    await expect(
      as(ACTOR_A, () =>
        withTenantTx(userDb, (tx) =>
          tx.execute(sql`delete from app.tax_classes where id = ${taxClass.id}`),
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    expect(await find(taxClass.id)).not.toBeNull();
  });
});

describe('taxClassLookup (the interface other modules call)', () => {
  const lookup = (id: TaxClassId, actor: Actor = ACTOR_A) =>
    as(actor, () => withTenantTx(userDb, (tx) => taxClassLookup.findTaxClass(tx, id)));

  it('returns the class with its legal entity and rates, and reports an inactive one', async () => {
    const drinks = await createOk();

    const found = await lookup(drinks.id);
    expect(found).toEqual({
      id: drinks.id,
      legalEntityId,
      name: 'Piće',
      vatRateBp: 2500,
      consumptionTaxRateBp: 300,
      isActive: true,
    });

    // The summary can be handed to the split as it is.
    if (found === null) throw new Error('not found');
    expect(splitTaxInclusive(money(1280n, 'EUR'), found).net.amount).toBe(1000n);

    const d = await as(ACTOR_A, () => deactivateTaxClass(userDb, drinks.id));
    expect(isOk(d)).toBe(true);
    expect(await lookup(drinks.id)).toMatchObject({ isActive: false });
  });

  it('finds nothing for an unknown id or a class of another tenant', async () => {
    const drinks = await createOk();
    expect(await lookup(unsafeTaxClassId(MISSING_UUID))).toBeNull();
    expect(await lookup(drinks.id, ACTOR_B)).toBeNull();
  });
});
