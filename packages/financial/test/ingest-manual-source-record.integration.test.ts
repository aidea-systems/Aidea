import { createHash } from 'node:crypto';
import {
  SYSTEM_ACTOR_ID,
  canonicalJsonStringify,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
} from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  findSourceRecordById,
  ingestManualSourceRecord,
  updateSourceRecordNotes,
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
  name = 'Manual Ingest Test LE',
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

function expectedHash(payload: unknown): string {
  return createHash('sha256').update(canonicalJsonStringify(payload), 'utf8').digest('hex');
}

describe('ingestManualSourceRecord — happy paths', () => {
  it('ingests an object payload', async () => {
    const le = await setupLE();
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'EXT-OBJECT',
          rawPayload: { vendor: 'Acme', amount: 1000 },
        }),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    expect(result.value.sourceSystem).toBe('manual_entry');
    expect(result.value.payloadHash).toBe(expectedHash({ vendor: 'Acme', amount: 1000 }));
    expect(result.value.processingErrors).toEqual([]);
    expect(result.value.createdBy).toBe(FINANCIAL_USER_A);
  });

  it('ingests an array payload', async () => {
    const le = await setupLE();
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'pos_receipt',
          externalId: 'EXT-ARRAY',
          rawPayload: [{ sku: 'A' }, { sku: 'B' }],
        }),
    );
    expect(isOk(result)).toBe(true);
  });

  it('ingests primitive payloads (string / number / boolean / null)', async () => {
    const le = await setupLE();
    for (const [key, payload] of [
      ['string', 'plain text'],
      ['number', 42],
      ['boolean', true],
      ['null', null],
    ] as const) {
      const result = await runWithTenantContext(
        { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
        () =>
          ingestManualSourceRecord(userDb, {
            legalEntityId: le.id,
            sourceRecordType: 'manual_note',
            externalId: `EXT-PRIM-${key}`,
            rawPayload: payload,
          }),
      );
      expect(isOk(result)).toBe(true);
    }
  });
});

describe('ingestManualSourceRecord — payload_hash determinism', () => {
  it('produces the same hash regardless of object key order', async () => {
    const le = await setupLE();
    const r1 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'ORD-1',
          rawPayload: { a: 1, b: 2, c: 3 },
        }),
    );
    const r2 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'ORD-2',
          rawPayload: { c: 3, a: 1, b: 2 },
        }),
    );
    expect(isOk(r1) && isOk(r2)).toBe(true);
    if (isOk(r1) && isOk(r2)) {
      expect(r1.value.payloadHash).toBe(r2.value.payloadHash);
    }
  });

  it('same payload twice (different external_ids) → identical hashes', async () => {
    const le = await setupLE();
    const payload = { x: 1 };
    const r1 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'A',
          rawPayload: payload,
        }),
    );
    const r2 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'B',
          rawPayload: payload,
        }),
    );
    if (isOk(r1) && isOk(r2)) {
      expect(r1.value.payloadHash).toBe(r2.value.payloadHash);
      expect(r1.value.payloadHash).toBe(expectedHash(payload));
    }
  });
});

describe('ingestManualSourceRecord — preservation = processing invariant', () => {
  it('processed_at strictly equals received_at for manual entries', async () => {
    // The service uses one `now()` call (a single new Date()) and
    // assigns it to both columns; the test pins literal equality (not
    // within-tolerance) to enforce that semantic.
    const le = await setupLE();
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'EQUAL',
          rawPayload: {},
        }),
    );
    if (isOk(result)) {
      expect(result.value.processedAt).not.toBeNull();
      expect(result.value.processedAt?.getTime()).toBe(result.value.receivedAt.getTime());
    }
  });
});

describe('ingestManualSourceRecord — error variants', () => {
  it('LegalEntityNotFound for unknown LE', async () => {
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: '00000000-0000-0000-0000-0000000000ff' as never,
          sourceRecordType: 'bank_transaction',
          externalId: 'X',
          rawPayload: {},
        }),
    );
    if (isErr(result)) {
      expect(result.error.kind).toBe('LegalEntityNotFound');
    } else {
      throw new Error('expected error');
    }
  });

  it('LegalEntityNotFound (collapsed) for inactive LE', async () => {
    const le = await setupLE();
    // Deactivate via direct UPDATE — there's no public deactivateLegalEntity yet.
    await superuserDb.execute(
      sql.raw(
        `update app.legal_entities set is_active=false, deactivated_at=now() where id='${le.id}'`,
      ),
    );
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'X',
          rawPayload: {},
        }),
    );
    if (isErr(result)) {
      expect(result.error.kind).toBe('LegalEntityNotFound');
    } else {
      throw new Error('expected error');
    }
  });

  it.each([
    ['mixed case', 'BankTransaction'],
    ['hyphen', 'bank-transaction'],
    ['leading digit', '1bank'],
    ['empty', ''],
    ['leading underscore', '_bank'],
  ])('InvalidSourceRecordType: %s', async (_label, badType) => {
    const le = await setupLE();
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: badType,
          externalId: 'X',
          rawPayload: {},
        }),
    );
    if (isErr(result)) {
      expect(result.error.kind).toBe('InvalidSourceRecordType');
    } else {
      throw new Error('expected error');
    }
  });

  it('InvalidRawPayload when raw_payload contains undefined', async () => {
    const le = await setupLE();
    const payload: Record<string, unknown> = { a: 1, b: undefined };
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'X',
          rawPayload: payload,
        }),
    );
    if (isErr(result)) {
      expect(result.error.kind).toBe('InvalidRawPayload');
    } else {
      throw new Error('expected error');
    }
  });

  it('DuplicateExternalId within tenant', async () => {
    const le = await setupLE();
    const ok1 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'DUP',
          rawPayload: { x: 1 },
        }),
    );
    expect(isOk(ok1)).toBe(true);
    const ok2 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'DUP',
          rawPayload: { x: 2 },
        }),
    );
    if (isErr(ok2)) {
      expect(ok2.error.kind).toBe('DuplicateExternalId');
    } else {
      throw new Error('expected error');
    }
  });

  it('cross-tenant duplicate external_id is allowed', async () => {
    const leA = await setupLE();
    const leB = await setupLE(FINANCIAL_TENANT_B, FINANCIAL_USER_B, OIB_B, 'Tenant B LE');
    const okA = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: leA.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'CROSS',
          rawPayload: {},
        }),
    );
    const okB = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_B, userId: FINANCIAL_USER_B, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: leB.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'CROSS',
          rawPayload: {},
        }),
    );
    expect(isOk(okA) && isOk(okB)).toBe(true);
  });
});

describe('ingestManualSourceRecord — created_by from tenant context', () => {
  it('uses ctx.userId for runWithTenantContext', async () => {
    const le = await setupLE();
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'CB',
          rawPayload: {},
        }),
    );
    if (isOk(result)) {
      expect(result.value.createdBy).toBe(FINANCIAL_USER_A);
    }
  });

  it('uses SYSTEM_ACTOR_ID under runWithTenantContext({ userId: SYSTEM_ACTOR_ID })', async () => {
    const le = await setupLE();
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: SYSTEM_ACTOR_ID, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'CB-SYS',
          rawPayload: {},
        }),
    );
    if (isOk(result)) {
      expect(result.value.createdBy).toBe(SYSTEM_ACTOR_ID);
    }
  });
});

describe('updateSourceRecordNotes', () => {
  it('null → string → null distinct', async () => {
    const le = await setupLE();
    const ingested = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'NOTES',
          rawPayload: {},
        }),
    );
    if (!isOk(ingested)) throw new Error('setup ingest failed');
    const id = ingested.value.id;

    const set = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateSourceRecordNotes(userDb, id, 'first note'),
    );
    if (isOk(set)) expect(set.value.notes).toBe('first note');

    const cleared = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateSourceRecordNotes(userDb, id, null),
    );
    if (isOk(cleared)) expect(cleared.value.notes).toBeNull();
  });

  it('empty string and null are distinct', async () => {
    const le = await setupLE();
    const ingested = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'EMPTY',
          rawPayload: {},
        }),
    );
    if (!isOk(ingested)) throw new Error('setup ingest failed');
    const id = ingested.value.id;

    const empty = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateSourceRecordNotes(userDb, id, ''),
    );
    if (isOk(empty)) expect(empty.value.notes).toBe('');

    const nulled = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateSourceRecordNotes(userDb, id, null),
    );
    if (isOk(nulled)) expect(nulled.value.notes).toBeNull();
  });

  it('idempotent on same value (updated_at preserved)', async () => {
    const le = await setupLE();
    const ingested = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: le.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'IDEM',
          rawPayload: {},
        }),
    );
    if (!isOk(ingested)) throw new Error('setup ingest failed');
    const id = ingested.value.id;
    const updatedAtBefore = ingested.value.updatedAt;

    const same = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateSourceRecordNotes(userDb, id, null),
    );
    if (isOk(same)) {
      expect(same.value.updatedAt.getTime()).toBe(updatedAtBefore.getTime());
    }
  });

  it('SourceRecordNotFound for unknown id', async () => {
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateSourceRecordNotes(userDb, '00000000-0000-0000-0000-0000000000ff' as never, 'x'),
    );
    if (isErr(result)) {
      expect(result.error.kind).toBe('SourceRecordNotFound');
    } else {
      throw new Error('expected error');
    }
  });

  it('SourceRecordNotFound for cross-tenant id (RLS hides it)', async () => {
    const leA = await setupLE();
    const ingested = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        ingestManualSourceRecord(userDb, {
          legalEntityId: leA.id,
          sourceRecordType: 'bank_transaction',
          externalId: 'XTNT',
          rawPayload: {},
        }),
    );
    if (!isOk(ingested)) throw new Error('setup ingest failed');
    await setupLE(FINANCIAL_TENANT_B, FINANCIAL_USER_B, OIB_B, 'Tenant B LE');
    const fromB = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_B, userId: FINANCIAL_USER_B, roles: [] },
      () => updateSourceRecordNotes(userDb, ingested.value.id, 'note'),
    );
    if (isErr(fromB)) {
      expect(fromB.error.kind).toBe('SourceRecordNotFound');
    } else {
      throw new Error('expected error');
    }
  });
});
