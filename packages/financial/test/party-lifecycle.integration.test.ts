import {
  type LegalEntityId,
  type PartyId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafePartyId,
} from '@bi/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database, withExplicitTenant } from '../src/index.js';
import { findPartyById } from '../src/infrastructure/repositories/party-repository.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { createParty } from '../src/services/create-party.js';
import { deactivateParty } from '../src/services/deactivate-party.js';
import { reactivateParty } from '../src/services/reactivate-party.js';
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
): Promise<PartyId> {
  const r = await runWithTenantContext({ tenantId, userId, roles: [] }, () =>
    createParty(userDb, {
      legalEntityId,
      type: 'company',
      legalName: 'Counter Co',
      displayName: 'Counter',
    }),
  );
  if (!isOk(r)) throw new Error(`setupParty failed: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

function getHistory(metadata: Record<string, unknown>): Array<Record<string, unknown>> {
  const history = metadata.lifecycle_history;
  if (!Array.isArray(history)) return [];
  return history as Array<Record<string, unknown>>;
}

describe('deactivateParty: happy path', () => {
  it('flips is_active=false, sets deactivated_at, and appends history', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, partyId, 'Customer left'),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    expect(result.value.isActive).toBe(false);
    expect(result.value.deactivatedAt).not.toBeNull();
    const history = getHistory(result.value.metadata);
    expect(history).toHaveLength(1);
    expect(history[0]?.event).toBe('deactivate');
    expect(history[0]?.reason).toBe('Customer left');
    expect(typeof history[0]?.occurredAt).toBe('string');
  });

  it('records reason=null when not provided', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, partyId),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    const history = getHistory(result.value.metadata);
    expect(history).toHaveLength(1);
    expect(history[0]?.reason).toBeNull();
  });
});

describe('deactivateParty: idempotency', () => {
  it('already-inactive + no reason is a true no-op (updated_at preserved)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    // First deactivation.
    const r1 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, partyId, 'first reason'),
    );
    expect(isOk(r1)).toBe(true);
    if (!isOk(r1)) return;
    const updatedAt1 = r1.value.updatedAt.toISOString();

    // Second deactivation with no reason → no-op.
    const r2 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, partyId),
    );
    expect(isOk(r2)).toBe(true);
    if (!isOk(r2)) return;
    expect(r2.value.updatedAt.toISOString()).toBe(updatedAt1);
    const history = getHistory(r2.value.metadata);
    expect(history).toHaveLength(1); // unchanged
  });

  it('already-inactive + reason appends to history without flipping columns', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const r1 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, partyId, 'first reason'),
    );
    expect(isOk(r1)).toBe(true);
    if (!isOk(r1)) return;
    const deactivatedAt1 = r1.value.deactivatedAt;

    // Wait a tick so a re-deactivation would produce a different deactivated_at
    // if the row were rewritten. The point: it must NOT be rewritten.
    await new Promise((resolve) => setTimeout(resolve, 20));

    const r2 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, partyId, 'second reason'),
    );
    expect(isOk(r2)).toBe(true);
    if (!isOk(r2)) return;
    expect(r2.value.isActive).toBe(false);
    expect(r2.value.deactivatedAt?.toISOString()).toBe(deactivatedAt1?.toISOString());
    const history = getHistory(r2.value.metadata);
    expect(history).toHaveLength(2);
    expect(history[1]?.reason).toBe('second reason');
  });
});

describe('reactivateParty: happy path', () => {
  it('flips is_active=true, clears deactivated_at, appends history', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, partyId, 'turned away'),
    );
    const r2 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateParty(userDb, partyId, 'returning customer'),
    );
    expect(isOk(r2)).toBe(true);
    if (!isOk(r2)) return;
    expect(r2.value.isActive).toBe(true);
    expect(r2.value.deactivatedAt).toBeNull();
    const history = getHistory(r2.value.metadata);
    expect(history).toHaveLength(2);
    expect(history[0]?.event).toBe('deactivate');
    expect(history[1]?.event).toBe('reactivate');
    expect(history[1]?.reason).toBe('returning customer');
  });
});

describe('reactivateParty: idempotency', () => {
  it('already-active + no reason is a true no-op', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const before = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPartyById(tx, partyId),
    );

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateParty(userDb, partyId),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.updatedAt.toISOString()).toBe(before?.updatedAt.toISOString());
    expect(getHistory(r.value.metadata)).toHaveLength(0);
  });

  it('already-active + reason appends to history without flipping columns', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateParty(userDb, partyId, 'noted as still active'),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.isActive).toBe(true);
    expect(r.value.deactivatedAt).toBeNull();
    const history = getHistory(r.value.metadata);
    expect(history).toHaveLength(1);
    expect(history[0]?.event).toBe('reactivate');
    expect(history[0]?.reason).toBe('noted as still active');
  });
});

describe('lifecycle history accumulates across multiple transitions', () => {
  it('deactivate -> reactivate -> deactivate yields three ordered entries', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, partyId, 'first deactivation'),
    );
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateParty(userDb, partyId, 'reopening'),
    );
    const r3 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, partyId, 'final closure'),
    );
    expect(isOk(r3)).toBe(true);
    if (!isOk(r3)) return;
    const history = getHistory(r3.value.metadata);
    expect(history).toHaveLength(3);
    expect(history.map((h) => h.event)).toEqual(['deactivate', 'reactivate', 'deactivate']);
    expect(history.map((h) => h.reason)).toEqual([
      'first deactivation',
      'reopening',
      'final closure',
    ]);
  });
});

describe('rejection: self-Parties forbid both operations', () => {
  it('deactivateParty on self-Party returns CannotDeactivateSelfParty', async () => {
    const leResult = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => createLegalEntity(userDb, { name: 'Self Holder', oib: OIB_LE }),
    );
    if (!isOk(leResult)) throw new Error('LE setup failed');
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, leResult.value.basePartyId, 'should fail'),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('CannotDeactivateSelfParty');
  });

  it('reactivateParty on self-Party returns CannotReactivateSelfParty', async () => {
    const leResult = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => createLegalEntity(userDb, { name: 'Self Holder', oib: OIB_LE }),
    );
    if (!isOk(leResult)) throw new Error('LE setup failed');
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateParty(userDb, leResult.value.basePartyId, 'should fail'),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('CannotReactivateSelfParty');
  });
});

describe('rejection: not found / cross-tenant', () => {
  it('deactivateParty returns PartyNotFound for non-existent id', async () => {
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, unsafePartyId('00000000-0000-0000-0000-deadbeef0001')),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('PartyNotFound');
  });

  it('deactivateParty returns PartyNotFound for cross-tenant id (RLS)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_B, userId: FINANCIAL_USER_B, roles: [] },
      () => deactivateParty(userDb, partyId),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('PartyNotFound');
  });
});
