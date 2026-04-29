import { type LegalEntityId, type PartyId, isOk, parseOib } from '@bi/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type Database,
  type PartyRelationships,
  parties,
  partyTaxIds,
  withExplicitTenant,
} from '../src/index.js';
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
    // Empty defaults — bootstrap parties carry no tax_ids or jsonb data.
    expect(party?.taxIds).toEqual([]);
    expect(party?.addresses).toEqual([]);
    expect(party?.contacts).toEqual([]);
    expect(party?.bankAccounts).toEqual([]);
    expect(party?.metadata).toEqual({});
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

describe('party-repository: full hydration', () => {
  // Service-mode insert helper for non-self Party fixtures. Used because
  // there's no `createParty` service yet (Session 1.2c) and the bootstrap
  // helper is self-only.
  const DEFAULT_RELATIONSHIPS: PartyRelationships = {
    is_customer: false,
    is_supplier: false,
    is_employee: false,
    is_tax_authority: false,
    is_bank: false,
    is_self: false,
  };

  async function seedNonSelfParty(opts: {
    tenantId: string;
    legalEntityId: LegalEntityId;
    legalName: string;
    addresses?: unknown;
    contacts?: unknown;
    bankAccounts?: unknown;
    relationships?: PartyRelationships;
    metadata?: unknown;
  }): Promise<PartyId> {
    const inserted = await serviceDb
      .insert(parties)
      .values({
        tenantId: opts.tenantId,
        legalEntityId: opts.legalEntityId,
        type: 'company',
        legalName: opts.legalName,
        displayName: opts.legalName,
        addresses: opts.addresses ?? [],
        contacts: opts.contacts ?? [],
        bankAccounts: opts.bankAccounts ?? [],
        relationships: opts.relationships ?? DEFAULT_RELATIONSHIPS,
        metadata: opts.metadata ?? {},
      })
      .returning({ id: parties.id });
    const row = inserted[0];
    if (!row) throw new Error('seedNonSelfParty: returning() yielded no row');
    return row.id;
  }

  async function seedTaxId(opts: {
    tenantId: string;
    legalEntityId: LegalEntityId;
    partyId: PartyId;
    kind: 'oib' | 'vat' | 'other';
    value: string;
    country?: string | null;
  }): Promise<void> {
    await serviceDb.insert(partyTaxIds).values({
      tenantId: opts.tenantId,
      legalEntityId: opts.legalEntityId,
      partyId: opts.partyId,
      partyType: 'company',
      kind: opts.kind,
      value: opts.value,
      country: opts.country ?? null,
    });
  }

  it('hydrates taxIds from the party_tax_ids child table', async () => {
    const le = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Parent LE',
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );
    const partyId = await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Acme d.o.o.',
    });
    await seedTaxId({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      partyId,
      kind: 'oib',
      value: '12345678903',
      country: 'HR',
    });
    await seedTaxId({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      partyId,
      kind: 'vat',
      value: 'HR12345678903',
      country: 'HR',
    });

    const party = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPartyById(tx, partyId),
    );
    expect(party).not.toBeNull();
    expect(party?.taxIds).toHaveLength(2);
    const kinds = party?.taxIds.map((t) => t.kind).sort();
    expect(kinds).toEqual(['oib', 'vat']);
    const oibTaxId = party?.taxIds.find((t) => t.kind === 'oib');
    expect(oibTaxId?.value).toBe('12345678903');
    expect(oibTaxId?.country).toBe('HR');
    expect(oibTaxId?.partyId).toBe(partyId);
    expect(oibTaxId?.legalEntityId).toBe(le.id);
  });

  it('hydrates addresses, contacts, bankAccounts, relationships, and metadata', async () => {
    const le = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Parent LE',
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );
    const partyId = await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Hydration Co',
      addresses: [
        {
          kind: 'billing',
          street: 'Ilica 1',
          city: 'Zagreb',
          postalCode: '10000',
          country: 'HR',
        },
        {
          kind: 'shipping',
          street: 'Maksimirska 50',
          city: 'Zagreb',
          postalCode: '10000',
          country: 'HR',
        },
      ],
      contacts: [
        { name: 'Ana', email: 'ana@example.com', phone: '+38598123456', role: 'AP' },
        { name: 'Marko', email: null, phone: '+38598777777', role: null },
      ],
      bankAccounts: [
        {
          iban: 'HR1723600001101234567',
          swift: 'ZABAHR2X',
          bankName: 'Zagrebacka banka',
          currency: 'EUR',
          isPrimary: true,
        },
      ],
      relationships: {
        is_customer: true,
        is_supplier: true,
        is_employee: false,
        is_tax_authority: false,
        is_bank: false,
        is_self: false,
      },
      metadata: { lob: 'coffee_shop', loyalty_id: 'XYZ-001' },
    });

    const party = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPartyById(tx, partyId),
    );
    expect(party).not.toBeNull();
    expect(party?.addresses).toHaveLength(2);
    expect(party?.addresses[0]?.kind).toBe('billing');
    expect(party?.addresses[0]?.city).toBe('Zagreb');
    expect(party?.addresses[1]?.kind).toBe('shipping');
    expect(party?.contacts).toHaveLength(2);
    expect(party?.contacts[0]?.name).toBe('Ana');
    expect(party?.contacts[0]?.email).toBe('ana@example.com');
    expect(party?.contacts[1]?.email).toBeNull();
    expect(party?.contacts[1]?.role).toBeNull();
    expect(party?.bankAccounts).toHaveLength(1);
    expect(party?.bankAccounts[0]?.iban).toBe('HR1723600001101234567');
    expect(party?.bankAccounts[0]?.currency).toBe('EUR');
    expect(party?.bankAccounts[0]?.isPrimary).toBe(true);
    expect(party?.relationships).toEqual({
      is_customer: true,
      is_supplier: true,
      is_employee: false,
      is_tax_authority: false,
      is_bank: false,
      is_self: false,
    });
    expect(party?.metadata).toEqual({ lob: 'coffee_shop', loyalty_id: 'XYZ-001' });
  });

  it('throws when addresses jsonb violates the structural shape', async () => {
    const le = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Broken LE',
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );
    const partyId = await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Broken Co',
      addresses: [{ broken: true }],
    });

    await expect(
      withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        findPartyById(tx, partyId),
      ),
    ).rejects.toThrow(/Address\.kind/);
  });

  it('keeps tax_ids isolated across tenants (RLS)', async () => {
    const le = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Tenant A LE',
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );
    const partyId = await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'A-only Co',
    });
    await seedTaxId({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      partyId,
      kind: 'oib',
      value: '12345678903',
    });

    // Confirm A sees the tax id.
    const fromA = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPartyById(tx, partyId),
    );
    expect(fromA?.taxIds).toHaveLength(1);

    // Confirm direct user-mode read of party_tax_ids is empty under tenant B.
    const taxIdsFromB = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_B,
      FINANCIAL_USER_B,
      (tx) => tx.select().from(partyTaxIds).where(eq(partyTaxIds.partyId, partyId)),
    );
    expect(taxIdsFromB).toHaveLength(0);

    // And confirm the parties row is invisible too.
    const partiesFromB = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_B,
      FINANCIAL_USER_B,
      (tx) => tx.select().from(parties).where(eq(parties.id, partyId)),
    );
    expect(partiesFromB).toHaveLength(0);
  });
});
