import { isOk, parseOib, runWithTenantContext, unsafeLegalEntityId } from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { legalEntityLookup } from '../src/api/legal-entity-lookup.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_TENANT_B,
  FINANCIAL_USER_A,
  FINANCIAL_USER_B,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/**
 * `legalEntityLookup` is what other modules get instead of access to the
 * financial module's tables. These tests pin the three things callers
 * rely on: it runs on the caller's transaction, RLS hides other tenants,
 * and inactive legal entities are reported rather than hidden.
 */

function mustOib(input: string) {
  const r = parseOib(input);
  if (!isOk(r)) throw new Error('bad fixture OIB');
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

async function createInTenantA(name: string) {
  const result = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () => createLegalEntity(userDb, { name, oib: mustOib('18683136487') }),
  );
  if (!isOk(result)) throw new Error(`fixture: ${JSON.stringify(result.error)}`);
  return result.value;
}

describe('legalEntityLookup.findLegalEntity', () => {
  it('returns the summary of a legal entity in the caller tenant', async () => {
    const created = await createInTenantA('Lookup Co');

    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      legalEntityLookup.findLegalEntity(tx, created.id),
    );

    expect(found).toEqual({
      id: created.id,
      name: 'Lookup Co',
      oib: '18683136487',
      isActive: true,
    });
  });

  it('returns null for an id that does not exist', async () => {
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      legalEntityLookup.findLegalEntity(
        tx,
        unsafeLegalEntityId('00000000-0000-0000-0000-000000099999'),
      ),
    );
    expect(found).toBeNull();
  });

  it('returns null for a legal entity that belongs to another tenant', async () => {
    const created = await createInTenantA('Tenant A Co');

    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      legalEntityLookup.findLegalEntity(tx, created.id),
    );

    expect(found).toBeNull();
  });

  it('reports an inactive legal entity instead of hiding it', async () => {
    const created = await createInTenantA('Dormant Co');
    // No deactivation service exists for LegalEntity yet; flip the flag
    // directly, as the superuser, the way the cleanup helpers work.
    await superuserDb.execute(
      sql`update app.legal_entities set is_active = false, deactivated_at = now() where id = ${created.id}`,
    );

    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      legalEntityLookup.findLegalEntity(tx, created.id),
    );

    expect(found).toEqual({
      id: created.id,
      name: 'Dormant Co',
      oib: '18683136487',
      isActive: false,
    });
  });
});
