import {
  type Database,
  type PartyRelationships,
  legalEntities,
  parties,
  tenants,
  userTenantAccess,
  withExplicitTenant,
} from '@bi/financial';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

const TENANT_A = '00000000-0000-0000-0000-00000000b001';
const TENANT_B = '00000000-0000-0000-0000-00000000b002';
const USER_A = '00000000-0000-0000-0000-0000000000b1';
const USER_B = '00000000-0000-0000-0000-0000000000b2';

const OIB_RAW_A = '18683136487';

let app: FastifyInstance;
let serviceDb: Database;
let userDb: Database;
let superuserDb: Database;

const DEFAULT_RELATIONSHIPS: PartyRelationships = {
  is_customer: false,
  is_supplier: false,
  is_employee: false,
  is_tax_authority: false,
  is_bank: false,
  is_self: false,
};

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql.raw(`delete from app.party_tax_ids where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
    );
    await tx.execute(
      sql.raw(`delete from app.parties where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
    );
    await tx.execute(
      sql.raw(`delete from app.legal_entities where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
    );
  });
}

async function seedLegalEntity(tenantId: string, oib: string, name = 'Test LE') {
  // Wrapped in a transaction so the deferred bidirectional FKs between
  // legal_entities and parties validate together at COMMIT.
  return serviceDb.transaction(async (tx) => {
    const inserted = await tx
      .insert(legalEntities)
      .values({
        tenantId,
        name,
        oib,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
        basePartyId: sql`gen_random_uuid()`,
      })
      .returning({ id: legalEntities.id, basePartyId: legalEntities.basePartyId });
    const row = inserted[0];
    if (!row) throw new Error('seedLegalEntity: returning() yielded no row');
    await tx.insert(parties).values({
      id: row.basePartyId,
      tenantId,
      legalEntityId: row.id,
      type: 'self',
      legalName: name,
      displayName: name,
      relationships: { ...DEFAULT_RELATIONSHIPS, is_self: true },
    });
    return row;
  });
}

async function seedParty(opts: {
  tenantId: string;
  legalEntityId: string;
  legalName: string;
  displayName?: string;
  relationships?: PartyRelationships;
  isActive?: boolean;
}) {
  const inserted = await serviceDb
    .insert(parties)
    .values({
      tenantId: opts.tenantId,
      // legalEntityId is a string in the test API for convenience; the
      // schema's branded column type narrows at the DB layer.
      legalEntityId: opts.legalEntityId as never,
      type: 'company',
      legalName: opts.legalName,
      displayName: opts.displayName ?? opts.legalName,
      relationships: opts.relationships ?? DEFAULT_RELATIONSHIPS,
      isActive: opts.isActive ?? true,
    })
    .returning({ id: parties.id });
  const row = inserted[0];
  if (!row) throw new Error('seedParty: returning() yielded no row');
  return row.id;
}

beforeAll(async () => {
  ({ app, serviceDb, userDb, superuserDb } = await buildTestApp());

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Parties Test Tenant A' },
      { id: TENANT_B, name: 'Parties Test Tenant B' },
    ])
    .onConflictDoNothing();

  for (const row of [
    { userId: USER_A, tenantId: TENANT_A, roles: ['owner'], isActive: true },
    { userId: USER_B, tenantId: TENANT_B, roles: ['owner'], isActive: true },
  ]) {
    await serviceDb
      .insert(userTenantAccess)
      .values(row)
      .onConflictDoUpdate({
        target: [userTenantAccess.userId, userTenantAccess.tenantId],
        set: { roles: row.roles, isActive: row.isActive },
      });
  }

  await cleanupTestData(superuserDb);
  await app.ready();
});

afterAll(async () => {
  await cleanupTestData(superuserDb);
  await app.close();
});

beforeEach(async () => {
  await cleanupTestData(superuserDb);
});

async function getJson<T>(token: string, url: string): Promise<{ status: number; body: T }> {
  const res = await app.inject({
    method: 'GET',
    url,
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: res.statusCode, body: res.json() as T };
}

describe('GET /v1/parties — auth boundary', () => {
  it('returns 401 with no Authorization header', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/parties' });
    expect(res.statusCode).toBe(401);
  });
});

describe('GET /v1/parties — listing', () => {
  it('returns an empty list for a fresh tenant', async () => {
    const token = await signTestJwt(USER_A);
    const { status, body } = await getJson<{ parties: unknown[]; nextCursor: string | null }>(
      token,
      '/v1/parties',
    );
    expect(status).toBe(200);
    expect(body.parties).toEqual([]);
    expect(body.nextCursor).toBeNull();
  });

  it('excludes self-Parties by default; includeSelf=true includes them', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await seedParty({ tenantId: TENANT_A, legalEntityId: le.id, legalName: 'Counterparty Co' });

    const defaultRes = await getJson<{ parties: { legalName: string }[] }>(token, '/v1/parties');
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.body.parties).toHaveLength(1);
    expect(defaultRes.body.parties[0]?.legalName).toBe('Counterparty Co');

    const withSelfRes = await getJson<{ parties: { legalName: string }[] }>(
      token,
      '/v1/parties?includeSelf=true',
    );
    expect(withSelfRes.body.parties).toHaveLength(2);
  });

  it('excludes inactive parties by default; includeInactive=true includes them', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await seedParty({ tenantId: TENANT_A, legalEntityId: le.id, legalName: 'Active Co' });
    await seedParty({
      tenantId: TENANT_A,
      legalEntityId: le.id,
      legalName: 'Inactive Co',
      isActive: false,
    });

    const activeOnly = await getJson<{ parties: { legalName: string }[] }>(token, '/v1/parties');
    expect(activeOnly.body.parties.map((p) => p.legalName)).toEqual(['Active Co']);

    const all = await getJson<{ parties: { legalName: string }[] }>(
      token,
      '/v1/parties?includeInactive=true',
    );
    expect(all.body.parties.map((p) => p.legalName).sort()).toEqual(['Active Co', 'Inactive Co']);
  });

  it('paginates with the cursor across multiple pages', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    for (const name of ['A Co', 'B Co', 'C Co', 'D Co', 'E Co']) {
      await seedParty({ tenantId: TENANT_A, legalEntityId: le.id, legalName: name });
    }

    const page1 = await getJson<{ parties: { legalName: string }[]; nextCursor: string | null }>(
      token,
      '/v1/parties?limit=2',
    );
    expect(page1.body.parties.map((p) => p.legalName)).toEqual(['A Co', 'B Co']);
    expect(page1.body.nextCursor).not.toBeNull();

    const cursor1 = page1.body.nextCursor;
    if (cursor1 === null) throw new Error('expected non-null cursor');
    const page2 = await getJson<{ parties: { legalName: string }[]; nextCursor: string | null }>(
      token,
      `/v1/parties?limit=2&cursor=${encodeURIComponent(cursor1)}`,
    );
    expect(page2.body.parties.map((p) => p.legalName)).toEqual(['C Co', 'D Co']);
    expect(page2.body.nextCursor).not.toBeNull();

    const cursor2 = page2.body.nextCursor;
    if (cursor2 === null) throw new Error('expected non-null cursor');
    const page3 = await getJson<{ parties: { legalName: string }[]; nextCursor: string | null }>(
      token,
      `/v1/parties?limit=2&cursor=${encodeURIComponent(cursor2)}`,
    );
    expect(page3.body.parties.map((p) => p.legalName)).toEqual(['E Co']);
    expect(page3.body.nextCursor).toBeNull();
  });

  it('paginates stably under name collisions via id tiebreaker', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = await seedParty({
        tenantId: TENANT_A,
        legalEntityId: le.id,
        legalName: 'Acme',
      });
      ids.push(id);
    }
    const sortedIds = [...ids].sort();

    let cursor: string | null = null;
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      const url =
        cursor === null
          ? '/v1/parties?limit=1'
          : `/v1/parties?limit=1&cursor=${encodeURIComponent(cursor)}`;
      const page = await getJson<{
        parties: { id: string }[];
        nextCursor: string | null;
      }>(token, url);
      expect(page.body.parties).toHaveLength(1);
      const partyRow = page.body.parties[0];
      if (!partyRow) throw new Error('expected one party row');
      seen.push(partyRow.id);
      cursor = page.body.nextCursor;
    }
    expect(seen).toEqual(sortedIds);
    expect(cursor).toBeNull();
  });

  it('filters by isCustomer=true|false (tri-state)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await seedParty({
      tenantId: TENANT_A,
      legalEntityId: le.id,
      legalName: 'Customer Co',
      relationships: { ...DEFAULT_RELATIONSHIPS, is_customer: true },
    });
    await seedParty({
      tenantId: TENANT_A,
      legalEntityId: le.id,
      legalName: 'Supplier Co',
      relationships: { ...DEFAULT_RELATIONSHIPS, is_supplier: true },
    });

    const customers = await getJson<{ parties: { legalName: string }[] }>(
      token,
      '/v1/parties?isCustomer=true',
    );
    expect(customers.body.parties.map((p) => p.legalName)).toEqual(['Customer Co']);

    const nonCustomers = await getJson<{ parties: { legalName: string }[] }>(
      token,
      '/v1/parties?isCustomer=false',
    );
    expect(nonCustomers.body.parties.map((p) => p.legalName)).toEqual(['Supplier Co']);

    const all = await getJson<{ parties: { legalName: string }[] }>(token, '/v1/parties');
    expect(all.body.parties).toHaveLength(2);
  });

  it('combines multiple filters with AND', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await seedParty({
      tenantId: TENANT_A,
      legalEntityId: le.id,
      legalName: 'Both Co',
      relationships: { ...DEFAULT_RELATIONSHIPS, is_customer: true, is_supplier: true },
    });
    await seedParty({
      tenantId: TENANT_A,
      legalEntityId: le.id,
      legalName: 'Customer Only Co',
      relationships: { ...DEFAULT_RELATIONSHIPS, is_customer: true },
    });

    const both = await getJson<{ parties: { legalName: string }[] }>(
      token,
      '/v1/parties?isCustomer=true&isSupplier=true',
    );
    expect(both.body.parties.map((p) => p.legalName)).toEqual(['Both Co']);
  });

  it('searches case-insensitively across legal_name and display_name', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await seedParty({
      tenantId: TENANT_A,
      legalEntityId: le.id,
      legalName: 'KAVANA PRIMORKA d.o.o.',
      displayName: 'Primorka',
    });
    await seedParty({
      tenantId: TENANT_A,
      legalEntityId: le.id,
      legalName: 'PRIMARY MATERIALS d.o.o.',
      displayName: 'Primary',
    });
    await seedParty({
      tenantId: TENANT_A,
      legalEntityId: le.id,
      legalName: 'Other Co',
      displayName: 'Other',
    });

    const matched = await getJson<{ parties: { legalName: string }[] }>(
      token,
      '/v1/parties?search=PRIM',
    );
    expect(matched.body.parties.map((p) => p.legalName).sort()).toEqual([
      'KAVANA PRIMORKA d.o.o.',
      'PRIMARY MATERIALS d.o.o.',
    ]);
  });

  it('escapes %, _, and \\ in search query', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await seedParty({ tenantId: TENANT_A, legalEntityId: le.id, legalName: '100% Pure' });
    await seedParty({ tenantId: TENANT_A, legalEntityId: le.id, legalName: '100 Plus' });

    // %25 is URL-encoded `%`. Without escaping in the LIKE pattern, this
    // would match '100 Plus' as well (substring '100' followed by anything).
    const res = await getJson<{ parties: { legalName: string }[] }>(
      token,
      '/v1/parties?search=100%25',
    );
    expect(res.body.parties.map((p) => p.legalName)).toEqual(['100% Pure']);
  });

  it('rejects search shorter than the minimum length with 400', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/parties?search=a',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string };
    expect(body.error).toBe('invalid_query');
  });

  it('rejects an unparseable cursor with 400', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/parties?cursor=not-a-real-cursor',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string };
    expect(body.error).toBe('invalid_cursor');
  });

  it('isolates listings across tenants (RLS)', async () => {
    const tokenA = await signTestJwt(USER_A);
    const tokenB = await signTestJwt(USER_B);
    const leA = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await seedParty({ tenantId: TENANT_A, legalEntityId: leA.id, legalName: 'A-only Co' });

    const fromA = await getJson<{ parties: { legalName: string }[] }>(tokenA, '/v1/parties');
    expect(fromA.body.parties).toHaveLength(1);

    const fromB = await getJson<{ parties: { legalName: string }[] }>(tokenB, '/v1/parties');
    expect(fromB.body.parties).toHaveLength(0);

    // Service-mode confirmation that the row really exists in tenant A.
    const verify = await withExplicitTenant(userDb, TENANT_A, USER_A, (tx) =>
      tx.select().from(parties),
    );
    expect(verify).toHaveLength(2); // self + A-only
  });
});

describe('GET /v1/parties/:id', () => {
  it('returns 200 with the hydrated party', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const partyId = await seedParty({
      tenantId: TENANT_A,
      legalEntityId: le.id,
      legalName: 'Hydrated Co',
    });

    const { status, body } = await getJson<{
      id: string;
      legalName: string;
      taxIds: unknown[];
      addresses: unknown[];
      contacts: unknown[];
      bankAccounts: unknown[];
      relationships: PartyRelationships;
      isActive: boolean;
    }>(token, `/v1/parties/${partyId}`);
    expect(status).toBe(200);
    expect(body.id).toBe(partyId);
    expect(body.legalName).toBe('Hydrated Co');
    expect(body.taxIds).toEqual([]);
    expect(body.addresses).toEqual([]);
    expect(body.contacts).toEqual([]);
    expect(body.bankAccounts).toEqual([]);
    expect(body.relationships.is_self).toBe(false);
    expect(body.isActive).toBe(true);
  });

  it('returns 404 for a non-existent UUID', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/parties/00000000-0000-0000-0000-000000000999',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
    const body = res.json() as { error: string };
    expect(body.error).toBe('party_not_found');
  });

  it('returns 400 for a non-UUID path parameter', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/parties/not-a-uuid',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
  });

  it('returns 404 when the party belongs to a different tenant (RLS)', async () => {
    const tokenB = await signTestJwt(USER_B);
    const leA = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const partyId = await seedParty({
      tenantId: TENANT_A,
      legalEntityId: leA.id,
      legalName: 'A-only Co',
    });

    const res = await app.inject({
      method: 'GET',
      url: `/v1/parties/${partyId}`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(res.statusCode).toBe(404);
  });
});
