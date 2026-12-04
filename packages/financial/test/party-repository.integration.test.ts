import { type LegalEntityId, type PartyId, isOk, parseOib } from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type PartyRelationships, parties, partyTaxIds } from '../src/index.js';
import {
  findPartyById,
  findPartyByOib,
  listParties,
} from '../src/infrastructure/repositories/party-repository.js';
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

// Module-scope helpers for non-self Party fixtures, used by the hydration,
// findPartyByOib, and listParties suites below. Service-mode inserts because
// there's no `createParty` service yet (Session 1.2c) and the bootstrap
// helper handles only self-Parties.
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
  displayName?: string;
  addresses?: unknown;
  contacts?: unknown;
  bankAccounts?: unknown;
  relationships?: PartyRelationships;
  metadata?: unknown;
  isActive?: boolean;
}): Promise<PartyId> {
  const inserted = await serviceDb
    .insert(parties)
    .values({
      tenantId: opts.tenantId,
      legalEntityId: opts.legalEntityId,
      type: 'company',
      legalName: opts.legalName,
      displayName: opts.displayName ?? opts.legalName,
      addresses: opts.addresses ?? [],
      contacts: opts.contacts ?? [],
      bankAccounts: opts.bankAccounts ?? [],
      relationships: opts.relationships ?? DEFAULT_RELATIONSHIPS,
      metadata: opts.metadata ?? {},
      isActive: opts.isActive ?? true,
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

describe('party-repository: findPartyByOib', () => {
  it('returns the party matching the OIB on the given LegalEntity', async () => {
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
    const partyA = await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Acme A',
    });
    const partyB = await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Acme B',
    });
    const oibA = '12345678903';
    const oibB = '98765432106';
    await seedTaxId({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      partyId: partyA,
      kind: 'oib',
      value: oibA,
    });
    await seedTaxId({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      partyId: partyB,
      kind: 'oib',
      value: oibB,
    });

    const oibAParsed = parseOib(oibA);
    if (!isOk(oibAParsed)) throw new Error('test fixture invalid');

    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPartyByOib(tx, le.id, oibAParsed.value),
    );
    expect(found?.id).toBe(partyA);
    expect(found?.legalName).toBe('Acme A');
  });

  it('returns null when no party matches the OIB', async () => {
    const le = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Empty LE',
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );
    const oib = parseOib('98765432106');
    if (!isOk(oib)) throw new Error('test fixture invalid');

    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPartyByOib(tx, le.id, oib.value),
    );
    expect(found).toBeNull();
  });

  it('does not match the parent LegalEntity OIB (self-Parties have no tax_id rows)', async () => {
    const le = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name: 'Self Only LE',
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );
    // The LegalEntity carries OIB_A on its own row, but the self-Party has no
    // party_tax_ids rows — so findPartyByOib(OIB_A) on this LE returns null.
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPartyByOib(tx, le.id, OIB_A),
    );
    expect(found).toBeNull();
  });
});

describe('party-repository: listParties', () => {
  // Helper for setting up a LegalEntity once per test.
  async function setupLE(name = 'List Test LE') {
    return withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestLegalEntity(tx, {
        tenantId: FINANCIAL_TENANT_A,
        name,
        oib: OIB_A,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
      }),
    );
  }

  it('returns no parties for a fresh tenant', async () => {
    const le = await setupLE();
    const page = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id }, null, 50),
    );
    expect(page.parties).toHaveLength(0);
    expect(page.nextCursor).toBeNull();
  });

  it('excludes self-Parties by default and includes them with includeSelf=true', async () => {
    const le = await setupLE();
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Counterparty Co',
    });

    const defaultPage = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listParties(tx, { legalEntityId: le.id }, null, 50),
    );
    expect(defaultPage.parties).toHaveLength(1);
    expect(defaultPage.parties[0]?.legalName).toBe('Counterparty Co');

    const withSelfPage = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listParties(tx, { legalEntityId: le.id, includeSelf: true }, null, 50),
    );
    expect(withSelfPage.parties).toHaveLength(2);
  });

  it('excludes inactive parties by default and includes them with includeInactive=true', async () => {
    const le = await setupLE();
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Active Co',
    });
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Inactive Co',
      isActive: false,
    });

    const activeOnly = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listParties(tx, { legalEntityId: le.id }, null, 50),
    );
    expect(activeOnly.parties).toHaveLength(1);
    expect(activeOnly.parties[0]?.legalName).toBe('Active Co');

    const includingInactive = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listParties(tx, { legalEntityId: le.id, includeInactive: true }, null, 50),
    );
    expect(includingInactive.parties).toHaveLength(2);
  });

  it('applies tri-state isCustomer correctly: true filters in, false filters out, absent applies no constraint', async () => {
    const le = await setupLE();
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Customer Co',
      relationships: { ...DEFAULT_RELATIONSHIPS, is_customer: true },
    });
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Supplier Co',
      relationships: { ...DEFAULT_RELATIONSHIPS, is_supplier: true },
    });

    const customers = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id, isCustomer: true }, null, 50),
    );
    expect(customers.parties).toHaveLength(1);
    expect(customers.parties[0]?.legalName).toBe('Customer Co');

    const nonCustomers = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listParties(tx, { legalEntityId: le.id, isCustomer: false }, null, 50),
    );
    expect(nonCustomers.parties).toHaveLength(1);
    expect(nonCustomers.parties[0]?.legalName).toBe('Supplier Co');

    const all = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id }, null, 50),
    );
    expect(all.parties).toHaveLength(2);
  });

  it('combines multiple boolean filters with AND', async () => {
    const le = await setupLE();
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Both Co',
      relationships: { ...DEFAULT_RELATIONSHIPS, is_customer: true, is_supplier: true },
    });
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Customer Only Co',
      relationships: { ...DEFAULT_RELATIONSHIPS, is_customer: true },
    });

    const both = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id, isCustomer: true, isSupplier: true }, null, 50),
    );
    expect(both.parties).toHaveLength(1);
    expect(both.parties[0]?.legalName).toBe('Both Co');
  });

  it('searches case-insensitively across legal_name and display_name', async () => {
    const le = await setupLE();
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'KAVANA PRIMORKA d.o.o.',
      displayName: 'Primorka',
    });
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'PRIMARY MATERIALS d.o.o.',
      displayName: 'Primary',
    });
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'Other Co',
      displayName: 'Other',
    });

    const primQuery = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id, search: 'prim' }, null, 50),
    );
    expect(primQuery.parties.map((p) => p.legalName).sort()).toEqual([
      'KAVANA PRIMORKA d.o.o.',
      'PRIMARY MATERIALS d.o.o.',
    ]);

    const upperQuery = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listParties(tx, { legalEntityId: le.id, search: 'PRIM' }, null, 50),
    );
    expect(upperQuery.parties).toHaveLength(2);

    // display_name match only
    const displayQuery = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listParties(tx, { legalEntityId: le.id, search: 'imary' }, null, 50),
    );
    expect(displayQuery.parties).toHaveLength(1);
    expect(displayQuery.parties[0]?.displayName).toBe('Primary');
  });

  it('escapes %, _, and \\ in search query', async () => {
    const le = await setupLE();
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: '100% Pure',
    });
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: '100 Plus',
    });

    // Without escaping, '100%' would match both ('100' followed by anything).
    // With escaping, '100%' literally matches only the row containing the
    // percent character.
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id, search: '100%' }, null, 50),
    );
    expect(found.parties).toHaveLength(1);
    expect(found.parties[0]?.legalName).toBe('100% Pure');
  });

  it('throws when search is shorter than the minimum length', async () => {
    const le = await setupLE();
    await expect(
      withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        listParties(tx, { legalEntityId: le.id, search: 'a' }, null, 50),
      ),
    ).rejects.toThrow(/search must be at least/);
  });

  it('paginates with composite cursor across multiple pages', async () => {
    const le = await setupLE();
    const names = ['A Co', 'B Co', 'C Co', 'D Co', 'E Co'];
    for (const name of names) {
      await seedNonSelfParty({
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        legalName: name,
      });
    }

    const page1 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id }, null, 2),
    );
    expect(page1.parties.map((p) => p.legalName)).toEqual(['A Co', 'B Co']);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id }, page1.nextCursor, 2),
    );
    expect(page2.parties.map((p) => p.legalName)).toEqual(['C Co', 'D Co']);
    expect(page2.nextCursor).not.toBeNull();

    const page3 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id }, page2.nextCursor, 2),
    );
    expect(page3.parties.map((p) => p.legalName)).toEqual(['E Co']);
    expect(page3.nextCursor).toBeNull();
  });

  it('paginates stably under name collisions via the id tiebreaker', async () => {
    const le = await setupLE();
    const ids: PartyId[] = [];
    for (let i = 0; i < 3; i++) {
      const id = await seedNonSelfParty({
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        legalName: 'Acme',
      });
      ids.push(id);
    }
    const sortedIds = [...ids].sort();

    const page1 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id }, null, 1),
    );
    expect(page1.parties).toHaveLength(1);
    expect(page1.parties[0]?.id).toBe(sortedIds[0]);

    const page2 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id }, page1.nextCursor, 1),
    );
    expect(page2.parties).toHaveLength(1);
    expect(page2.parties[0]?.id).toBe(sortedIds[1]);

    const page3 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id }, page2.nextCursor, 1),
    );
    expect(page3.parties).toHaveLength(1);
    expect(page3.parties[0]?.id).toBe(sortedIds[2]);
    expect(page3.nextCursor).toBeNull();
  });

  it('hydrates taxIds in bulk for a page (no N+1)', async () => {
    const le = await setupLE();
    const partyA = await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'A Co',
    });
    const partyB = await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'B Co',
    });
    await seedTaxId({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      partyId: partyA,
      kind: 'oib',
      value: '12345678903',
    });
    await seedTaxId({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      partyId: partyB,
      kind: 'oib',
      value: '98765432106',
    });

    const page = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listParties(tx, { legalEntityId: le.id }, null, 50),
    );
    expect(page.parties).toHaveLength(2);
    const aHydrated = page.parties.find((p) => p.id === partyA);
    const bHydrated = page.parties.find((p) => p.id === partyB);
    expect(aHydrated?.taxIds).toHaveLength(1);
    expect(aHydrated?.taxIds[0]?.value).toBe('12345678903');
    expect(bHydrated?.taxIds).toHaveLength(1);
    expect(bHydrated?.taxIds[0]?.value).toBe('98765432106');
  });

  it('isolates listings across tenants (RLS)', async () => {
    const le = await setupLE('Tenant A LE');
    await seedNonSelfParty({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: le.id,
      legalName: 'A-only Co',
    });

    const fromB = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      listParties(tx, { legalEntityId: le.id }, null, 50),
    );
    expect(fromB.parties).toHaveLength(0);
  });
});
