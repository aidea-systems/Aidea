import { isOk, parseOib } from '@bi/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database, withExplicitTenant } from '../src/index.js';
import { findPartyById } from '../src/infrastructure/repositories/party-repository.js';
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

const OIB_A = (() => {
  const r = parseOib('18683136487');
  if (!isOk(r)) throw new Error('Test fixture OIB invalid');
  return r.value;
})();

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

describe('party-repository: bootstrap-created self-Party', () => {
  it('findPartyById returns the self-Party with correct shape', async () => {
    const le = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Self-Party Co',
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );

    const party = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPartyById(tx, le.basePartyId),
    );

    expect(party).not.toBeNull();
    expect(party?.id).toBe(le.basePartyId);
    expect(party?.legalEntityId).toBe(le.id);
    expect(party?.tenantId).toBe(FINANCIAL_TENANT_A);
    expect(party?.type).toBe('self');
    expect(party?.legalName).toBe('Self-Party Co');
    expect(party?.displayName).toBe('Self-Party Co');
    expect(party?.relationships.is_self).toBe(true);
    expect(party?.relationships.is_customer).toBe(false);
    expect(party?.isActive).toBe(true);
  });

  it('findPartyById returns null when querying with the wrong tenant context (RLS)', async () => {
    const le = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Isolated Party Co',
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );

    const fromOtherTenant = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_B,
      FINANCIAL_USER_B,
      (tx) => findPartyById(tx, le.basePartyId),
    );
    expect(fromOtherTenant).toBeNull();
  });
});
