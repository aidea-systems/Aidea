import {
  type LegalEntityId,
  type PartyId,
  isErr,
  isOk,
  parseLegalEntityId,
  parseOib,
  runWithTenantContext,
} from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parties, partyTaxIds } from '../src/index.js';
import { findPartyById } from '../src/infrastructure/repositories/party-repository.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { createParty } from '../src/services/create-party.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_TENANT_B,
  FINANCIAL_USER_A,
  FINANCIAL_USER_B,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

const OIB_LE_A = mustOib('18683136487');
const OIB_LE_B = mustOib('11111111119');
const OIB_PARTY_1 = mustOib('12345678903');
const OIB_PARTY_2 = mustOib('98765432106');
const OIB_PARTY_1_RAW = '12345678903';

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

async function setupLE(tenantId: string, userId: string, oib = OIB_LE_A): Promise<LegalEntityId> {
  const r = await runWithTenantContext({ tenantId, userId, roles: [] }, () =>
    createLegalEntity(userDb, { name: 'Parent Co', oib }),
  );
  if (!isOk(r)) throw new Error(`setupLE failed: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

describe('createParty: happy path', () => {
  it('creates a non-self Party with minimal input (no taxIds, no jsonb)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'Acme d.o.o.',
          displayName: 'Acme',
        }),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;

    const created = result.value;
    expect(created.type).toBe('company');
    expect(created.legalName).toBe('Acme d.o.o.');
    expect(created.displayName).toBe('Acme');
    expect(created.legalEntityId).toBe(leId);
    expect(created.tenantId).toBe(FINANCIAL_TENANT_A);
    expect(created.taxIds).toEqual([]);
    expect(created.addresses).toEqual([]);
    expect(created.contacts).toEqual([]);
    expect(created.bankAccounts).toEqual([]);
    expect(created.metadata).toEqual({});
    expect(created.relationships).toEqual({
      is_customer: false,
      is_supplier: false,
      is_employee: false,
      is_tax_authority: false,
      is_bank: false,
      is_self: false,
    });
    expect(created.isActive).toBe(true);
    expect(created.deactivatedAt).toBeNull();
  });

  it('creates a Party with one OIB tax_id', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'WithOib Co',
          displayName: 'WithOib',
          taxIds: [{ kind: 'oib', value: OIB_PARTY_1_RAW, country: 'HR' }],
        }),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    expect(result.value.taxIds).toHaveLength(1);
    const oibEntry = result.value.taxIds[0];
    expect(oibEntry?.kind).toBe('oib');
    expect(oibEntry?.value).toBe(OIB_PARTY_1_RAW);
    expect(oibEntry?.country).toBe('HR');
  });

  it('creates a Party with multiple tax_ids of mixed kinds', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'Multi Co',
          displayName: 'Multi',
          taxIds: [
            { kind: 'oib', value: OIB_PARTY_1_RAW, country: 'HR' },
            { kind: 'vat', value: 'DE123456789', country: 'DE' },
          ],
        }),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    expect(result.value.taxIds).toHaveLength(2);
    const kinds = result.value.taxIds.map((t) => t.kind).sort();
    expect(kinds).toEqual(['oib', 'vat']);
  });

  it('merges relationships with all-false defaults and forces is_self=false', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'Cust Co',
          displayName: 'Cust',
          // is_self: true should be ignored — non-self parties always have is_self=false.
          relationships: { is_customer: true, is_supplier: true, is_self: true },
        }),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    expect(result.value.relationships).toEqual({
      is_customer: true,
      is_supplier: true,
      is_employee: false,
      is_tax_authority: false,
      is_bank: false,
      is_self: false,
    });
  });
});

describe('createParty: validation errors', () => {
  it('rejects malformed OIB in taxIds; nothing persists (atomicity)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'Bad OIB Co',
          displayName: 'Bad OIB',
          taxIds: [{ kind: 'oib', value: 'NOT-AN-OIB', country: 'HR' }],
        }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error.kind).toBe('PartyTaxIdInvalidOib');
    }

    // Verify DB state via service-mode (RLS-bypassing): no party row by this name.
    const partiesAfter = await serviceDb
      .select({ id: parties.id })
      .from(parties)
      .where(eq(parties.legalName, 'Bad OIB Co'));
    expect(partiesAfter).toHaveLength(0);
  });

  it('rolls back when the FIRST tax_id is a duplicate OIB (Party never persists)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    // Pre-populate a party with OIB_PARTY_1.
    const first = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'Original',
          displayName: 'Original',
          taxIds: [{ kind: 'oib', value: OIB_PARTY_1_RAW, country: 'HR' }],
        }),
    );
    expect(isOk(first)).toBe(true);

    // Second attempt: first taxId entry duplicates the OIB. Both the Party
    // row and any downstream tax_ids must be rolled back.
    const second = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'DupFirst',
          displayName: 'DupFirst',
          taxIds: [
            { kind: 'oib', value: OIB_PARTY_1_RAW, country: 'HR' },
            { kind: 'vat', value: 'DE99', country: 'DE' },
          ],
        }),
    );
    expect(isErr(second)).toBe(true);
    if (isErr(second)) {
      expect(second.error.kind).toBe('PartyTaxIdAlreadyExists');
      if (second.error.kind === 'PartyTaxIdAlreadyExists') {
        expect(second.error.oib).toBe(OIB_PARTY_1);
      }
    }

    // Post-call DB state: no DupFirst party row, no orphan VAT tax_id.
    const partiesAfter = await serviceDb
      .select({ id: parties.id })
      .from(parties)
      .where(eq(parties.legalName, 'DupFirst'));
    expect(partiesAfter).toHaveLength(0);
    const orphanVat = await serviceDb
      .select({ id: partyTaxIds.id })
      .from(partyTaxIds)
      .where(eq(partyTaxIds.value, 'DE99'));
    expect(orphanVat).toHaveLength(0);
  });

  it('rolls back when the SECOND tax_id is a duplicate OIB (Party + first tax_id never persist)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    // Pre-populate a party with OIB_PARTY_2 (will be the duplicate target).
    const first = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'Pre-existing',
          displayName: 'Pre-existing',
          taxIds: [{ kind: 'oib', value: '98765432106', country: 'HR' }],
        }),
    );
    expect(isOk(first)).toBe(true);

    // Second attempt: first taxId is fine (a vat), second is the dup.
    const second = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'DupSecond',
          displayName: 'DupSecond',
          taxIds: [
            { kind: 'vat', value: 'HR-FRESH', country: 'HR' },
            { kind: 'oib', value: '98765432106', country: 'HR' },
          ],
        }),
    );
    expect(isErr(second)).toBe(true);
    if (isErr(second)) {
      expect(second.error.kind).toBe('PartyTaxIdAlreadyExists');
      if (second.error.kind === 'PartyTaxIdAlreadyExists') {
        expect(second.error.oib).toBe(OIB_PARTY_2);
      }
    }

    // Post-call DB state: no DupSecond Party, no HR-FRESH vat (rolled back).
    const partiesAfter = await serviceDb
      .select({ id: parties.id })
      .from(parties)
      .where(eq(parties.legalName, 'DupSecond'));
    expect(partiesAfter).toHaveLength(0);
    const orphanVat = await serviceDb
      .select({ id: partyTaxIds.id })
      .from(partyTaxIds)
      .where(eq(partyTaxIds.value, 'HR-FRESH'));
    expect(orphanVat).toHaveLength(0);
  });

  it('allows the same OIB across different LegalEntities (uniqueness is per-LE)', async () => {
    const leA = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A, OIB_LE_A);
    // Need a second LE in the same tenant. Use a different OIB on the LE itself.
    const leBResult = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => createLegalEntity(userDb, { name: 'Second LE', oib: OIB_LE_B }),
    );
    expect(isOk(leBResult)).toBe(true);
    if (!isOk(leBResult)) return;

    const inA = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leA,
          type: 'company',
          legalName: 'Same OIB Co A',
          displayName: 'A',
          taxIds: [{ kind: 'oib', value: OIB_PARTY_1_RAW, country: 'HR' }],
        }),
    );
    expect(isOk(inA)).toBe(true);

    const inB = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leBResult.value.id,
          type: 'company',
          legalName: 'Same OIB Co B',
          displayName: 'B',
          taxIds: [{ kind: 'oib', value: OIB_PARTY_1_RAW, country: 'HR' }],
        }),
    );
    expect(isOk(inB)).toBe(true);
  });
});

describe('createParty: parent LegalEntity guard', () => {
  it('returns LegalEntityNotFound when the LegalEntity does not exist', async () => {
    // Need a valid-looking but non-existent legal_entity_id.
    const fakeIdResult = parseLegalEntityId('00000000-0000-0000-0000-deadbeef0001');
    if (!isOk(fakeIdResult)) throw new Error('test fixture invalid');

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: fakeIdResult.value,
          type: 'company',
          legalName: 'Orphan Co',
          displayName: 'Orphan',
        }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error.kind).toBe('LegalEntityNotFound');
    }
  });

  it('returns LegalEntityNotFound when the LegalEntity belongs to a different tenant (RLS)', async () => {
    const leA = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);

    // Try to use leA's id from tenant B's context.
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_B, userId: FINANCIAL_USER_B, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leA,
          type: 'company',
          legalName: 'Cross Tenant Co',
          displayName: 'Cross',
        }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error.kind).toBe('LegalEntityNotFound');
    }

    // Confirm RLS prevented any leak — no party row visible in tenant A either.
    const fromA = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      tx.select().from(parties).where(eq(parties.legalName, 'Cross Tenant Co')),
    );
    expect(fromA).toHaveLength(0);
  });
});

describe('createParty: type-layer enforcement', () => {
  it('rejects type=self at compile time', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    // The CreatePartyInput.type union excludes 'self'; passing it is a
    // compile error. The runtime call should never execute, but if the
    // type union ever regresses this test will start passing without
    // the @ts-expect-error and the comment will catch it.
    await expect(
      runWithTenantContext(
        { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
        () =>
          createParty(userDb, {
            legalEntityId: leId,
            // @ts-expect-error - type='self' is excluded from CreatePartyInput.type
            type: 'self',
            legalName: 'Should Not Compile',
            displayName: 'Should Not Compile',
          }),
      ),
      // Even if the typecheck ever regressed, the DB CHECK on parties.type
      // plus the parties_legal_entity_self_unique partial index would
      // reject this at runtime. We don't assert specific error text — the
      // contract is "compile fails."
    ).rejects.toThrow();
  });
});

describe('createParty: hydration', () => {
  it('returns a fully hydrated Party including tax_ids in one call', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createParty(userDb, {
          legalEntityId: leId,
          type: 'company',
          legalName: 'Hydrated Co',
          displayName: 'Hydrated',
          taxIds: [{ kind: 'oib', value: OIB_PARTY_1_RAW, country: 'HR' }],
          addresses: [
            {
              kind: 'billing',
              street: 'Ilica 1',
              city: 'Zagreb',
              postalCode: '10000',
              country: 'HR',
            },
          ],
          metadata: { source: 'manual' },
        }),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    expect(result.value.taxIds).toHaveLength(1);
    expect(result.value.addresses).toHaveLength(1);
    expect(result.value.metadata).toEqual({ source: 'manual' });

    // Round-trip via findPartyById: same shape.
    const partyId: PartyId = result.value.id;
    const fetched = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPartyById(tx, partyId),
    );
    expect(fetched?.taxIds).toHaveLength(1);
    expect(fetched?.addresses).toHaveLength(1);
  });
});
