import {
  type LegalEntityId,
  type PartyId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafePartyId,
  unsafePartyTaxIdId,
} from '@bi/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database, withExplicitTenant } from '../src/index.js';
import { findPartyById } from '../src/infrastructure/repositories/party-repository.js';
import { addPartyTaxId } from '../src/services/add-party-tax-id.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { createParty } from '../src/services/create-party.js';
import { deactivateParty } from '../src/services/deactivate-party.js';
import { removePartyTaxId } from '../src/services/remove-party-tax-id.js';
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
const OIB_PARTY_1 = '12345678903';
const OIB_PARTY_2 = '98765432106';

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

describe('addPartyTaxId: happy path', () => {
  it('adds an OIB tax_id to an existing Party', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        addPartyTaxId(userDb, {
          partyId,
          kind: 'oib',
          value: OIB_PARTY_1,
          country: 'HR',
        }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.kind).toBe('oib');
    expect(r.value.value).toBe(OIB_PARTY_1);

    // Refetch the Party to confirm hydration.
    const party = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPartyById(tx, partyId),
    );
    expect(party?.taxIds).toHaveLength(1);
  });

  it('adds a VAT tax_id', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        addPartyTaxId(userDb, {
          partyId,
          kind: 'vat',
          value: 'DE123456789',
          country: 'DE',
        }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.kind).toBe('vat');
    expect(r.value.country).toBe('DE');
  });
});

describe('addPartyTaxId: validation', () => {
  it('rejects malformed OIB with PartyTaxIdInvalidOib', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        addPartyTaxId(userDb, {
          partyId,
          kind: 'oib',
          value: 'NOT-AN-OIB',
          country: 'HR',
        }),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('PartyTaxIdInvalidOib');
  });

  it('returns PartyTaxIdAlreadyExists when the OIB is already used in the LegalEntity', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    // First party owns OIB_PARTY_1.
    const firstResult = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'First',
          displayName: 'First',
          taxIds: [{ kind: 'oib', value: OIB_PARTY_1, country: 'HR' }],
        }),
    );
    expect(isOk(firstResult)).toBe(true);

    // Second party tries to add the same OIB.
    const second = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId, 'Second');
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        addPartyTaxId(userDb, {
          partyId: second,
          kind: 'oib',
          value: OIB_PARTY_1,
          country: 'HR',
        }),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('PartyTaxIdAlreadyExists');
  });
});

describe('addPartyTaxId: rejection cases', () => {
  it('returns PartyNotFound for unknown PartyId', async () => {
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        addPartyTaxId(userDb, {
          partyId: unsafePartyId('00000000-0000-0000-0000-deadbeef0001'),
          kind: 'vat',
          value: 'DE99',
          country: 'DE',
        }),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('PartyNotFound');
  });

  it('rejects self-Party with CannotAddTaxIdToSelfParty', async () => {
    const leResult = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => createLegalEntity(userDb, { name: 'Self Holder', oib: OIB_LE }),
    );
    if (!isOk(leResult)) throw new Error('LE setup failed');
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        addPartyTaxId(userDb, {
          partyId: leResult.value.basePartyId,
          kind: 'vat',
          value: 'DE99',
          country: 'DE',
        }),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('CannotAddTaxIdToSelfParty');
  });

  it('rejects inactive Party with CannotAddTaxIdToInactiveParty (asymmetric — remove allows it)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyId = await setupParty(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leId);

    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, partyId),
    );
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        addPartyTaxId(userDb, {
          partyId,
          kind: 'vat',
          value: 'DE99',
          country: 'DE',
        }),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('CannotAddTaxIdToInactiveParty');
  });
});

describe('removePartyTaxId: happy path', () => {
  it('removes an existing tax_id', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyResult = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'With Tax',
          displayName: 'With Tax',
          taxIds: [{ kind: 'oib', value: OIB_PARTY_1, country: 'HR' }],
        }),
    );
    if (!isOk(partyResult)) throw new Error('createParty failed');
    const taxIdId = partyResult.value.taxIds[0]?.id;
    if (taxIdId === undefined) throw new Error('expected one tax id');

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => removePartyTaxId(userDb, taxIdId),
    );
    expect(isOk(r)).toBe(true);

    // Refetch — taxIds is empty.
    const partyAfter = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => findPartyById(tx, partyResult.value.id),
    );
    expect(partyAfter?.taxIds).toHaveLength(0);
  });

  it('allows removal even when the parent Party is inactive (asymmetric — add rejects it)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyResult = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'Will Inactivate',
          displayName: 'Will Inactivate',
          taxIds: [{ kind: 'oib', value: OIB_PARTY_2, country: 'HR' }],
        }),
    );
    if (!isOk(partyResult)) throw new Error('createParty failed');
    const taxIdId = partyResult.value.taxIds[0]?.id;
    if (taxIdId === undefined) throw new Error('expected one tax id');

    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateParty(userDb, partyResult.value.id, 'no longer dealing'),
    );

    // Even though the Party is inactive, we can still correct a typo by
    // removing the tax_id.
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => removePartyTaxId(userDb, taxIdId),
    );
    expect(isOk(r)).toBe(true);
  });
});

describe('removePartyTaxId: rejection cases', () => {
  it('returns PartyTaxIdNotFound for non-existent id', async () => {
    const fake = unsafePartyTaxIdId('00000000-0000-0000-0000-deadbeef0001');
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => removePartyTaxId(userDb, fake),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('PartyTaxIdNotFound');
  });

  it('returns PartyTaxIdNotFound for cross-tenant id (RLS)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const partyResult = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'Cross',
          displayName: 'Cross',
          taxIds: [{ kind: 'oib', value: OIB_PARTY_1, country: 'HR' }],
        }),
    );
    if (!isOk(partyResult)) throw new Error('createParty failed');
    const taxIdId = partyResult.value.taxIds[0]?.id;
    if (taxIdId === undefined) throw new Error('expected one tax id');

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_B, userId: FINANCIAL_USER_B, roles: [] },
      () => removePartyTaxId(userDb, taxIdId),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error.kind).toBe('PartyTaxIdNotFound');
  });
});
