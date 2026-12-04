import { SYSTEM_ACTOR_ID, isOk, parseOib } from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  findSourceRecordByExternalId,
  findSourceRecordById,
  insertSourceRecord,
  isSourceRecordExternalIdUniqueViolation,
  isSourceRecordRecordTypeFormatCheckViolation,
  isSourceRecordSourceSystemCheckViolation,
  listSourceRecords,
  parseSourceSystem,
} from '../src/index.js';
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
const OIB_B = (() => {
  const r = parseOib('12345678903');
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

async function setupLE(
  tenantId = FINANCIAL_TENANT_A,
  userId = FINANCIAL_USER_A,
  oib = OIB_A,
  name = 'SourceRecord Test LE',
) {
  return withExplicitTenant(userDb, tenantId, userId, (tx) =>
    bootstrapTestLegalEntity(tx, {
      tenantId,
      name,
      oib,
      vatId: null,
      fiscalYearStart: { month: 1, day: 1 },
      defaultCurrency: 'EUR',
    }),
  );
}

const FIXED_HASH = 'a'.repeat(64);

describe('insertSourceRecord / findSourceRecordById', () => {
  it('round-trips a record via service-mode insert and user-mode find', async () => {
    const le = await setupLE();

    const inserted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertSourceRecord(tx, {
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        sourceSystem: 'manual_entry',
        sourceRecordType: 'bank_transaction',
        externalId: 'EXT-1',
        receivedAt: new Date('2026-05-01T12:00:00.000Z'),
        sourceTimestamp: null,
        rawPayload: { amount: 100 },
        payloadHash: FIXED_HASH,
        normalizedData: null,
        processingErrors: [],
        processedAt: new Date('2026-05-01T12:00:00.000Z'),
        notes: null,
        metadata: {},
        createdBy: FINANCIAL_USER_A,
      }),
    );

    expect(inserted.sourceSystem).toBe('manual_entry');
    expect(inserted.sourceRecordType).toBe('bank_transaction');
    expect(inserted.externalId).toBe('EXT-1');
    expect(inserted.payloadHash).toBe(FIXED_HASH);
    expect(inserted.processingErrors).toEqual([]);

    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findSourceRecordById(tx, inserted.id),
    );
    expect(found?.id).toBe(inserted.id);
  });
});

describe('findSourceRecordByExternalId', () => {
  it('is scoped to (tenant, source_system, external_id)', async () => {
    const le = await setupLE();

    const inserted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertSourceRecord(tx, {
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        sourceSystem: 'manual_entry',
        sourceRecordType: 'bank_transaction',
        externalId: 'EXT-A',
        receivedAt: new Date(),
        sourceTimestamp: null,
        rawPayload: { x: 1 },
        payloadHash: FIXED_HASH,
        normalizedData: null,
        processingErrors: [],
        processedAt: new Date(),
        notes: null,
        metadata: {},
        createdBy: FINANCIAL_USER_A,
      }),
    );

    const foundA = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findSourceRecordByExternalId(tx, 'manual_entry', 'EXT-A'),
    );
    expect(foundA?.id).toBe(inserted.id);

    // Setup a separate LE under tenant B and look up the same external_id
    // — must not see the row from tenant A.
    await setupLE(FINANCIAL_TENANT_B, FINANCIAL_USER_B, OIB_B, 'Tenant B LE');
    const foundB = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      findSourceRecordByExternalId(tx, 'manual_entry', 'EXT-A'),
    );
    expect(foundB).toBeNull();
  });
});

describe('listSourceRecords — cursor pagination on (received_at, id)', () => {
  it('pages forward without skipping or repeating', async () => {
    const le = await setupLE();
    // Insert 5 records with monotonically increasing receivedAt.
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const r = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        insertSourceRecord(tx, {
          tenantId: FINANCIAL_TENANT_A,
          legalEntityId: le.id,
          sourceSystem: 'manual_entry',
          sourceRecordType: 'bank_transaction',
          externalId: `EXT-${i}`,
          receivedAt: new Date(2026, 0, 1 + i),
          sourceTimestamp: null,
          rawPayload: { i },
          payloadHash: FIXED_HASH,
          normalizedData: null,
          processingErrors: [],
          processedAt: new Date(2026, 0, 1 + i),
          notes: null,
          metadata: {},
          createdBy: FINANCIAL_USER_A,
        }),
      );
      ids.push(r.id);
    }

    const page1 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listSourceRecords(tx, {}, null, 2),
    );
    expect(page1.sourceRecords).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    expect(page1.sourceRecords.map((r) => r.id)).toEqual(ids.slice(0, 2));

    const page2 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listSourceRecords(tx, {}, page1.nextCursor, 2),
    );
    expect(page2.sourceRecords).toHaveLength(2);
    expect(page2.sourceRecords.map((r) => r.id)).toEqual(ids.slice(2, 4));

    const page3 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listSourceRecords(tx, {}, page2.nextCursor, 2),
    );
    expect(page3.sourceRecords).toHaveLength(1);
    expect(page3.sourceRecords[0]?.id).toBe(ids[4]);
    expect(page3.nextCursor).toBeNull();
  });
});

describe('listSourceRecords — filters', () => {
  it('filters by payloadHash for duplicate detection', async () => {
    const le = await setupLE();
    const HASH_X = 'x'.repeat(64);
    const HASH_Y = 'y'.repeat(64);

    for (const [extId, hash] of [
      ['EXT-1', HASH_X],
      ['EXT-2', HASH_X],
      ['EXT-3', HASH_Y],
    ] as const) {
      await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        insertSourceRecord(tx, {
          tenantId: FINANCIAL_TENANT_A,
          legalEntityId: le.id,
          sourceSystem: 'manual_entry',
          sourceRecordType: 'bank_transaction',
          externalId: extId,
          receivedAt: new Date(),
          sourceTimestamp: null,
          rawPayload: { extId },
          payloadHash: hash,
          normalizedData: null,
          processingErrors: [],
          processedAt: new Date(),
          notes: null,
          metadata: {},
          createdBy: FINANCIAL_USER_A,
        }),
      );
    }

    const page = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listSourceRecords(tx, { payloadHash: HASH_X }, null, 50),
    );
    expect(page.sourceRecords).toHaveLength(2);
    expect(page.sourceRecords.map((r) => r.externalId).sort()).toEqual(['EXT-1', 'EXT-2']);
  });

  it('filters by receivedAfter / receivedBefore inclusive range', async () => {
    const le = await setupLE();
    for (const day of [1, 2, 3, 4, 5]) {
      await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        insertSourceRecord(tx, {
          tenantId: FINANCIAL_TENANT_A,
          legalEntityId: le.id,
          sourceSystem: 'manual_entry',
          sourceRecordType: 'bank_transaction',
          externalId: `D-${day}`,
          receivedAt: new Date(2026, 0, day),
          sourceTimestamp: null,
          rawPayload: { day },
          payloadHash: FIXED_HASH,
          normalizedData: null,
          processingErrors: [],
          processedAt: new Date(2026, 0, day),
          notes: null,
          metadata: {},
          createdBy: FINANCIAL_USER_A,
        }),
      );
    }
    const page = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listSourceRecords(
        tx,
        {
          receivedAfter: new Date(2026, 0, 2),
          receivedBefore: new Date(2026, 0, 4),
        },
        null,
        50,
      ),
    );
    expect(page.sourceRecords.map((r) => r.externalId)).toEqual(['D-2', 'D-3', 'D-4']);
  });

  it('filters by sourceRecordType exact match', async () => {
    const le = await setupLE();
    for (const [extId, type] of [
      ['A', 'bank_transaction'],
      ['B', 'pos_receipt'],
      ['C', 'bank_transaction'],
    ] as const) {
      await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        insertSourceRecord(tx, {
          tenantId: FINANCIAL_TENANT_A,
          legalEntityId: le.id,
          sourceSystem: 'manual_entry',
          sourceRecordType: type,
          externalId: extId,
          receivedAt: new Date(),
          sourceTimestamp: null,
          rawPayload: { extId },
          payloadHash: FIXED_HASH,
          normalizedData: null,
          processingErrors: [],
          processedAt: new Date(),
          notes: null,
          metadata: {},
          createdBy: FINANCIAL_USER_A,
        }),
      );
    }
    const page = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listSourceRecords(tx, { sourceRecordType: 'bank_transaction' }, null, 50),
    );
    expect(page.sourceRecords.map((r) => r.externalId).sort()).toEqual(['A', 'C']);
  });
});

describe('PG-error translators', () => {
  it('isSourceRecordExternalIdUniqueViolation: true on duplicate (tenant, system, external_id)', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertSourceRecord(tx, {
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        sourceSystem: 'manual_entry',
        sourceRecordType: 'bank_transaction',
        externalId: 'DUP',
        receivedAt: new Date(),
        sourceTimestamp: null,
        rawPayload: {},
        payloadHash: FIXED_HASH,
        normalizedData: null,
        processingErrors: [],
        processedAt: new Date(),
        notes: null,
        metadata: {},
        createdBy: FINANCIAL_USER_A,
      }),
    );
    let err: unknown;
    try {
      await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        insertSourceRecord(tx, {
          tenantId: FINANCIAL_TENANT_A,
          legalEntityId: le.id,
          sourceSystem: 'manual_entry',
          sourceRecordType: 'bank_transaction',
          externalId: 'DUP',
          receivedAt: new Date(),
          sourceTimestamp: null,
          rawPayload: {},
          payloadHash: FIXED_HASH,
          normalizedData: null,
          processingErrors: [],
          processedAt: new Date(),
          notes: null,
          metadata: {},
          createdBy: FINANCIAL_USER_A,
        }),
      );
    } catch (e) {
      err = e;
    }
    expect(isSourceRecordExternalIdUniqueViolation(err)).toBe(true);
  });

  it('isSourceRecordRecordTypeFormatCheckViolation: fires on bypass-the-service path', async () => {
    const le = await setupLE();
    let err: unknown;
    try {
      await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        insertSourceRecord(tx, {
          tenantId: FINANCIAL_TENANT_A,
          legalEntityId: le.id,
          sourceSystem: 'manual_entry',
          sourceRecordType: 'BadFormat', // mixed case → CHECK rejects
          externalId: 'X',
          receivedAt: new Date(),
          sourceTimestamp: null,
          rawPayload: {},
          payloadHash: FIXED_HASH,
          normalizedData: null,
          processingErrors: [],
          processedAt: new Date(),
          notes: null,
          metadata: {},
          createdBy: FINANCIAL_USER_A,
        }),
      );
    } catch (e) {
      err = e;
    }
    expect(isSourceRecordRecordTypeFormatCheckViolation(err)).toBe(true);
  });

  it('isSourceRecordSourceSystemCheckViolation translator structure (unit-style)', () => {
    // The CHECK is a single-allowed-value enum in 1.6 ('manual_entry').
    // Triggering it from the service path is impossible without bypassing
    // the closed-enum SourceSystem type, so this asserts the helper
    // structure on a synthesized error rather than via a real INSERT.
    const synthetic = {
      code: '23514',
      constraint_name: 'source_records_source_system_check',
    };
    expect(isSourceRecordSourceSystemCheckViolation(synthetic)).toBe(true);
    expect(isSourceRecordSourceSystemCheckViolation({ code: '23514' })).toBe(false);
    expect(isSourceRecordSourceSystemCheckViolation(null)).toBe(false);
  });
});

describe('parseSourceSystem (unit-style; row-mapper throw path)', () => {
  // Per the design note in source-record.ts: triggering the row-mapper
  // throw path via a real bad row would require dropping the DB CHECK
  // temporarily, which is heavyweight. Asserting the parser directly
  // covers the same surface — the row mapper just calls this.
  it('returns the typed value for known source_systems', () => {
    expect(parseSourceSystem('manual_entry')).toBe('manual_entry');
  });

  it('throws for unknown values', () => {
    expect(() => parseSourceSystem('erste_bank')).toThrow(/expected one of/);
    expect(() => parseSourceSystem('')).toThrow(/expected one of/);
    expect(() => parseSourceSystem(null)).toThrow(/expected one of/);
    expect(() => parseSourceSystem(123)).toThrow(/expected one of/);
  });
});

describe('cross-tenant RLS isolation', () => {
  it('tenant A cannot see tenant B records via user-mode', async () => {
    const leA = await setupLE();
    const leB = await setupLE(FINANCIAL_TENANT_B, FINANCIAL_USER_B, OIB_B, 'Tenant B LE');

    const insertedB = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      insertSourceRecord(tx, {
        tenantId: FINANCIAL_TENANT_B,
        legalEntityId: leB.id,
        sourceSystem: 'manual_entry',
        sourceRecordType: 'bank_transaction',
        externalId: 'TENANT-B',
        receivedAt: new Date(),
        sourceTimestamp: null,
        rawPayload: {},
        payloadHash: FIXED_HASH,
        normalizedData: null,
        processingErrors: [],
        processedAt: new Date(),
        notes: null,
        metadata: {},
        createdBy: FINANCIAL_USER_B,
      }),
    );

    const fromA = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findSourceRecordById(tx, insertedB.id),
    );
    expect(fromA).toBeNull();

    // Sanity: tenant A's count under user-mode is 0.
    const aPage = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listSourceRecords(tx, {}, null, 50),
    );
    expect(aPage.sourceRecords).toHaveLength(0);
    // Suppress unused-var warning for leA.
    expect(leA.id).toBeTruthy();
  });
});

describe('No DELETE permission (ADR 0009 carve-out)', () => {
  it('neither app_user nor app_service is granted DELETE on source_records', async () => {
    // Verify via information_schema rather than attempting a runtime
    // DELETE: a user-mode DELETE outside a tenant-context transaction
    // surfaces a noisy error from RLS evaluation rather than a clean
    // permission-denied. The grant audit is the definitive check.
    const result = await superuserDb.execute(
      sql.raw(
        `select grantee, privilege_type from information_schema.table_privileges where table_schema='app' and table_name='source_records' and grantee in ('app_user', 'app_service') order by grantee, privilege_type`,
      ),
    );
    const rows = (result as unknown as ReadonlyArray<Record<string, string>>).map((r) => ({
      grantee: r.grantee,
      privilege: r.privilege_type,
    }));
    expect(rows).toEqual([
      { grantee: 'app_service', privilege: 'INSERT' },
      { grantee: 'app_service', privilege: 'SELECT' },
      { grantee: 'app_service', privilege: 'UPDATE' },
      { grantee: 'app_user', privilege: 'INSERT' },
      { grantee: 'app_user', privilege: 'SELECT' },
      { grantee: 'app_user', privilege: 'UPDATE' },
    ]);
  });
});
