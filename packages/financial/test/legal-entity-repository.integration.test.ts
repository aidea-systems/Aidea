import { isOk, parseOib } from '@bi/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database, withExplicitTenant } from '../src/index.js';
import {
  findLegalEntityById,
  findLegalEntityByOib,
  listActiveLegalEntities,
} from '../src/infrastructure/repositories/legal-entity-repository.js';
import { bootstrapTestLegalEntity } from './helpers/bootstrap-legal-entity.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_TENANT_B,
  FINANCIAL_USER_A,
  FINANCIAL_USER_B,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

// Three known-valid OIBs (verified against MOD 11,10).
const OIB_RAW_A = '18683136487';
const OIB_RAW_B = '12345678903';
const OIB_RAW_C = '98765432106';

const OIB_A = mustParseOib(OIB_RAW_A);
const OIB_B = mustParseOib(OIB_RAW_B);
const OIB_C = mustParseOib(OIB_RAW_C);

function mustParseOib(input: string) {
  const r = parseOib(input);
  if (!isOk(r)) throw new Error(`Test fixture OIB ${input} is invalid`);
  return r.value;
}

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
  await cleanupFinancialTestData(superuserDb);
});

afterAll(async () => {
  await cleanupFinancialTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupFinancialTestData(superuserDb);
});

describe('legal-entity-repository: insert + findById round-trip', () => {
  it('inserts both halves of the bootstrap and reads back the LegalEntity', async () => {
    const created = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Round-Trip Co',
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );

    const fetched = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findLegalEntityById(tx, created.id),
    );

    expect(fetched).not.toBeNull();
    expect(fetched?.id).toBe(created.id);
    expect(fetched?.tenantId).toBe(FINANCIAL_TENANT_A);
    expect(fetched?.name).toBe('Round-Trip Co');
    expect(fetched?.oib).toBe(OIB_A);
    expect(fetched?.defaultCurrency).toBe('EUR');
    expect(fetched?.basePartyId).toBe(created.basePartyId);
    expect(fetched?.isActive).toBe(true);
    expect(fetched?.deactivatedAt).toBeNull();
    expect(fetched?.fiscalYearStart).toEqual({ month: 1, day: 1 });
    expect(fetched?.vatId).toBeNull();
  });

  it('preserves an explicit vatId and a non-default fiscalYearStart', async () => {
    const created = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Fiscal-July Co',
        oib: OIB_A,
        vatId: { country: 'HR', value: OIB_RAW_A },
        fiscalYearStart: { month: 7, day: 1 },
        defaultCurrency: 'USD',
      }),
    );

    const fetched = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findLegalEntityById(tx, created.id),
    );

    expect(fetched?.vatId).toEqual({ country: 'HR', value: OIB_RAW_A });
    expect(fetched?.fiscalYearStart).toEqual({ month: 7, day: 1 });
    expect(fetched?.defaultCurrency).toBe('USD');
  });
});

describe('legal-entity-repository: findLegalEntityByOib', () => {
  it('returns the entity within the same tenant', async () => {
    const created = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'OIB Lookup Co',
        oib: OIB_B,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );

    const fetched = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findLegalEntityByOib(tx, OIB_B),
    );
    expect(fetched?.id).toBe(created.id);
  });

  it('returns null when the OIB exists in a DIFFERENT tenant (RLS isolation)', async () => {
    // Insert in tenant A.
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'A Co',
        oib: OIB_C,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );

    // Look up the same OIB from tenant B's context.
    const fetched = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      findLegalEntityByOib(tx, OIB_C),
    );
    expect(fetched).toBeNull();
  });

  it('returns null for a never-inserted OIB', async () => {
    const fetched = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findLegalEntityByOib(tx, OIB_A),
    );
    expect(fetched).toBeNull();
  });
});

describe('legal-entity-repository: cross-tenant RLS isolation', () => {
  it('findLegalEntityById returns null when querying with the wrong tenant context', async () => {
    const created = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Isolated Co',
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );

    // Same id, different tenant context — RLS hides the row.
    const fetched = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      findLegalEntityById(tx, created.id),
    );
    expect(fetched).toBeNull();
  });

  it('the same OIB can be used in two different tenants (uniqueness is per-tenant)', async () => {
    const inA = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Shared OIB Co A',
        oib: OIB_B,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );
    const inB = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_B,
        name: 'Shared OIB Co B',
        oib: OIB_B,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );

    expect(inA.id).not.toBe(inB.id);
    expect(inA.tenantId).toBe(FINANCIAL_TENANT_A);
    expect(inB.tenantId).toBe(FINANCIAL_TENANT_B);
  });
});

describe('legal-entity-repository: listActiveLegalEntities', () => {
  it('lists the entities created in the active tenant only', async () => {
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'List A1',
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'List A2',
        oib: OIB_B,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );
    // One in tenant B that should NOT show up in tenant A's list.
    await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_B,
        name: 'List B1',
        oib: OIB_C,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );

    const tenantAList = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listActiveLegalEntities(tx),
    );

    expect(tenantAList).toHaveLength(2);
    expect(tenantAList.map((le) => le.name).sort()).toEqual(['List A1', 'List A2']);
  });
});
