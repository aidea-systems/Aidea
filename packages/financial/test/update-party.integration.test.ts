import {
  type LegalEntityId,
  type PartyId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafePartyId,
} from '@bi/core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database, withExplicitTenant } from '../src/index.js';
import { findPartyById } from '../src/infrastructure/repositories/party-repository.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { createParty } from '../src/services/create-party.js';
import { updateParty } from '../src/services/update-party.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_TENANT_B,
  FINANCIAL_USER_A,
  FINANCIAL_USER_B,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

const OIB_LE = mustOib('18683136487');

function mustOib(input: string) {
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

async function setupLE(tenantId: string, userId: string): Promise<LegalEntityId> {
  const r = await runWithTenantContext({ tenantId, userId, roles: [] }, () =>
    createLegalEntity(userDb, { name: 'Parent Co', oib: OIB_LE }),
  );
  if (!isOk(r)) throw new Error(`setupLE failed: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

async function setupParty(
  tenantId: string,
  userId: string,
  legalEntityId: LegalEntityId,
  legalName = 'Counter Co',
): Promise<PartyId> {
  const r = await runWithTenantContext({ tenantId, userId, roles: [] }, () =>
    createParty(userDb, {
      legalEntityId,
      type: 'company',
      legalName,
      displayName: legalName,
    }),
  );
  if (!isOk(r)) throw new Error(`setupParty failed: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

describe('updateParty: happy path', () => {
  it('updates a single field', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateParty(userDb, partyId, { displayName: 'Renamed' }),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    expect(result.value.displayName).toBe('Renamed');
    expect(result.value.legalName).toBe('Counter Co'); // legalName is immutable
  });

  it('updates multiple fields at once', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        updateParty(userDb, partyId, {
          displayName: 'Multi',
          addresses: [
            {
              kind: 'billing',
              street: 'Ilica 1',
              city: 'Zagreb',
              postalCode: '10000',
              country: 'HR',
            },
          ],
          metadata: { tag: 'priority' },
        }),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    expect(result.value.displayName).toBe('Multi');
    expect(result.value.addresses).toHaveLength(1);
    expect(result.value.addresses[0]?.city).toBe('Zagreb');
    expect(result.value.metadata).toEqual({ tag: 'priority' });
  });

  it('replaces (does not merge) jsonb arrays — addresses', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const r1 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        updateParty(userDb, partyId, {
          addresses: [
            {
              kind: 'billing',
              street: 'Old St 1',
              city: 'Old City',
              postalCode: '00000',
              country: 'HR',
            },
          ],
        }),
    );
    expect(isOk(r1)).toBe(true);

    const r2 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        updateParty(userDb, partyId, {
          addresses: [
            {
              kind: 'shipping',
              street: 'New St 2',
              city: 'New City',
              postalCode: '11111',
              country: 'HR',
            },
          ],
        }),
    );
    expect(isOk(r2)).toBe(true);
    if (!isOk(r2)) return;
    expect(r2.value.addresses).toHaveLength(1);
    expect(r2.value.addresses[0]?.kind).toBe('shipping');
    expect(r2.value.addresses[0]?.street).toBe('New St 2');
  });

  it('replaces (does not merge) jsonb objects — metadata', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateParty(userDb, partyId, { metadata: { a: 1, b: 2 } }),
    );
    const r2 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateParty(userDb, partyId, { metadata: { c: 3 } }),
    );
    expect(isOk(r2)).toBe(true);
    if (!isOk(r2)) return;
    expect(r2.value.metadata).toEqual({ c: 3 });
    expect(r2.value.metadata).not.toHaveProperty('a');
  });

  it('updates relationships as a whole record (replace-not-merge)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        updateParty(userDb, partyId, {
          relationships: {
            is_customer: true,
            is_supplier: false,
            is_employee: false,
            is_tax_authority: false,
            is_bank: false,
            is_self: false,
          },
        }),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    expect(result.value.relationships.is_customer).toBe(true);
  });

  it('treats empty fields object as a no-op (returns unchanged)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const before = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPartyById(tx, partyId),
    );

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateParty(userDb, partyId, {}),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    expect(result.value.displayName).toBe(before?.displayName);
    // updated_at should be unchanged for a true no-op.
    expect(result.value.updatedAt.toISOString()).toBe(before?.updatedAt.toISOString());
  });

  it('idempotent: same update twice produces the same final state', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateParty(userDb, partyId, { displayName: 'Same' }),
    );
    const r2 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateParty(userDb, partyId, { displayName: 'Same' }),
    );
    expect(isOk(r2)).toBe(true);
    if (!isOk(r2)) return;
    expect(r2.value.displayName).toBe('Same');
  });
});

describe('updateParty: rejection cases', () => {
  it('rejects updates to self-Party with CannotUpdateSelfParty', async () => {
    const leResult = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => createLegalEntity(userDb, { name: 'Self Holder', oib: OIB_LE }),
    );
    if (!isOk(leResult)) throw new Error('LE setup failed');
    const selfPartyId = leResult.value.basePartyId;

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateParty(userDb, selfPartyId, { displayName: 'Should fail' }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('CannotUpdateSelfParty');
  });

  it('rejects updates to inactive Party with CannotUpdateInactiveParty', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    // Flip active=false directly via service-mode. The lifecycle service
    // (commit 3) is not yet wired; using raw SQL keeps this test
    // independent of the implementation order.
    await superuserDb.execute(
      sql.raw(
        `UPDATE app.parties SET is_active = false, deactivated_at = now() WHERE id = '${partyId}'`,
      ),
    );

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateParty(userDb, partyId, { displayName: 'Should fail' }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('CannotUpdateInactiveParty');
  });

  it('returns PartyNotFound for a non-existent id', async () => {
    const fake = unsafePartyId('00000000-0000-0000-0000-deadbeef0001');
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateParty(userDb, fake, { displayName: 'X' }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('PartyNotFound');
  });

  it('returns PartyNotFound for cross-tenant id (RLS)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_B, userId: FINANCIAL_USER_B, roles: [] },
      () => updateParty(userDb, partyId, { displayName: 'X' }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('PartyNotFound');
  });
});

describe('updateParty: type-layer enforcement', () => {
  // These are compile-time checks only — they document that immutable
  // fields cannot be passed via updateParty. The runtime never executes
  // the call (the test asserts shape but the @ts-expect-error gates it).
  it('rejects immutable fields at compile time', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    // We don't run these; the test IS the typecheck. The arrow function
    // that contains them is never invoked.
    const _typecheckOnly = async () => {
      await updateParty(userDb, partyId, {
        // @ts-expect-error - id is not in UpdatablePartyFields
        id: partyId,
      });
      await updateParty(userDb, partyId, {
        // @ts-expect-error - legalEntityId is not in UpdatablePartyFields
        legalEntityId: leId,
      });
      await updateParty(userDb, partyId, {
        // @ts-expect-error - type is not in UpdatablePartyFields
        type: 'company',
      });
      await updateParty(userDb, partyId, {
        // @ts-expect-error - taxIds is not in UpdatablePartyFields
        taxIds: [],
      });
      await updateParty(userDb, partyId, {
        // @ts-expect-error - isActive is not in UpdatablePartyFields
        isActive: false,
      });
      await updateParty(userDb, partyId, {
        // @ts-expect-error - legalName is not in UpdatablePartyFields
        legalName: 'New Legal Name',
      });
    };
    void _typecheckOnly;
    expect(true).toBe(true);
  });
});
