import { isOk, parseOib } from '@bi/core';
import { runWithTenantContext } from '@bi/core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database, withExplicitTenant } from '../src/index.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_USER_A,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/**
 * Direct DB-layer schema-invariant tests. Each case issues a raw SQL
 * insert designed to violate one named constraint and asserts the
 * Postgres error includes the expected `constraint_name`. Closes the
 * "Automated DB-level invariant tests" backlog item from Session 1.3a.
 *
 * Background: the application layer enforces these invariants too —
 * createAccount derives normal_balance via normalBalanceFor (so the
 * cross-field CHECK can't fire from the service path), and pre-checks
 * parent same-LE membership (so the composite FK can't fire from the
 * service path). The DB-layer rejection is the schema backstop; the
 * service layer can't exercise it. These tests are deliberately the
 * only place those rejections are observable in the test suite.
 */

const OIB_LE = mustOib('18683136487');
const OIB_LE_B = mustOib('11111111119');

function mustOib(input: string) {
  const r = parseOib(input);
  if (!isOk(r)) throw new Error(`fixture OIB ${input}`);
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

async function setupLE(name = 'Test LE', oib = OIB_LE) {
  const r = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () => createLegalEntity(userDb, { name, oib }),
  );
  if (!isOk(r)) throw new Error(`setupLE failed: ${JSON.stringify(r.error)}`);
  return r.value;
}

/**
 * Asserts a thrown postgres-js error has the expected constraint_name
 * (or the constraint name appears in the error message as a fallback —
 * the driver exposes structured fields on Postgres errors but the
 * message contains the constraint name too).
 */
function expectConstraintViolation(error: unknown, expectedName: string): void {
  if (typeof error !== 'object' || error === null) {
    throw new Error(`expected Postgres error object, got ${JSON.stringify(error)}`);
  }
  const record = error as Record<string, unknown>;
  const constraint = record.constraint_name ?? record.constraint;
  const message = String(record.message ?? '');
  if (constraint === expectedName) return;
  if (message.includes(expectedName)) return;
  throw new Error(
    `expected constraint ${expectedName}, got constraint=${String(constraint)} message=${message}`,
  );
}

describe('schema invariants — accounts cross-field coupling', () => {
  it('rejects (account_type=asset, normal_balance=credit)', async () => {
    const le = await setupLE();
    let caught: unknown;
    try {
      await serviceDb.execute(
        sql`INSERT INTO app.accounts (tenant_id, legal_entity_id, code, name, account_type, normal_balance) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${'CHK_ASSET_CREDIT'}, ${'bad pair'}, ${'asset'}, ${'credit'})`,
      );
      throw new Error('expected constraint violation, INSERT succeeded');
    } catch (e: unknown) {
      caught = e;
    }
    expectConstraintViolation(caught, 'accounts_type_balance_coupling_check');
  });

  it('rejects (account_type=liability, normal_balance=debit)', async () => {
    const le = await setupLE();
    let caught: unknown;
    try {
      await serviceDb.execute(
        sql`INSERT INTO app.accounts (tenant_id, legal_entity_id, code, name, account_type, normal_balance) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${'CHK_LIA_DEBIT'}, ${'bad pair'}, ${'liability'}, ${'debit'})`,
      );
      throw new Error('expected constraint violation');
    } catch (e: unknown) {
      caught = e;
    }
    expectConstraintViolation(caught, 'accounts_type_balance_coupling_check');
  });
});

describe('schema invariants — accounts cross-LE parent reference', () => {
  it('composite FK rejects parent in a different LegalEntity', async () => {
    const leA = await setupLE('LE A', OIB_LE);
    const leB = await setupLE('LE B', OIB_LE_B);

    // Create a root account in LE B.
    const parentInB = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      async (tx) => {
        const result = await tx.execute(
          sql`INSERT INTO app.accounts (tenant_id, legal_entity_id, code, name, account_type, normal_balance, is_postable) VALUES (${FINANCIAL_TENANT_A}, ${leB.id}, ${'PARENT_B'}, ${'B parent'}, ${'asset'}, ${'debit'}, ${false}) RETURNING id`,
        );
        const rows = Array.isArray(result) ? result : (result as { rows?: unknown[] }).rows;
        if (!Array.isArray(rows) || rows.length === 0) {
          throw new Error('parent insert returned no rows');
        }
        return rows[0] as { id: string };
      },
    );

    // Try to insert a child in LE A whose parent_id points at the LE B parent.
    let caught: unknown;
    try {
      await serviceDb.execute(
        sql`INSERT INTO app.accounts (tenant_id, legal_entity_id, code, name, parent_id, account_type, normal_balance) VALUES (${FINANCIAL_TENANT_A}, ${leA.id}, ${'CROSS_LE'}, ${'cross-LE child'}, ${parentInB.id}, ${'asset'}, ${'debit'})`,
      );
      throw new Error('expected FK violation');
    } catch (e: unknown) {
      caught = e;
    }
    expectConstraintViolation(caught, 'accounts_parent_fk');
  });
});

describe('schema invariants — accounts currency CHECK', () => {
  it('rejects an unknown currency code', async () => {
    const le = await setupLE();
    let caught: unknown;
    try {
      await serviceDb.execute(
        sql`INSERT INTO app.accounts (tenant_id, legal_entity_id, code, name, account_type, normal_balance, currency) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${'BAD_CCY'}, ${'unknown ccy'}, ${'asset'}, ${'debit'}, ${'XYZ'})`,
      );
      throw new Error('expected currency CHECK violation');
    } catch (e: unknown) {
      caught = e;
    }
    expectConstraintViolation(caught, 'accounts_currency_check');
  });
});

describe('schema invariants — party_tax_ids self-Party CHECK', () => {
  it('rejects party_type=self in party_tax_ids (the row CHECK)', async () => {
    // A self-Party row is created automatically as part of createLegalEntity.
    // We pull its id from the legal_entities table and try to insert a
    // party_tax_ids row referencing it with party_type='self'.
    const le = await setupLE();

    let caught: unknown;
    try {
      await serviceDb.execute(
        sql`INSERT INTO app.party_tax_ids (tenant_id, legal_entity_id, party_id, party_type, kind, value) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${le.basePartyId}, ${'self'}, ${'oib'}, ${'12345678903'})`,
      );
      throw new Error('expected CHECK violation');
    } catch (e: unknown) {
      caught = e;
    }
    expectConstraintViolation(caught, 'party_tax_ids_party_type_check');
  });
});
