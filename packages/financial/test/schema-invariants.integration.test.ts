import { isOk, parseOib } from '@bi/core';
import { runWithTenantContext } from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

describe('schema invariants — transactions reversal CHECKs', () => {
  it('rejects setting both reverses_transaction_id and reversed_by_transaction_id (mutual exclusion)', async () => {
    const le = await setupLE();
    let caught: unknown;
    try {
      await serviceDb.execute(
        sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, status, reverses_transaction_id, reversed_by_transaction_id, created_by) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${1001}, ${'2026-04-15'}::date, ${'EUR'}, ${'reversal'}, ${'posted'}, ${'00000000-0000-0000-0000-000000099001'}, ${'00000000-0000-0000-0000-000000099002'}, ${FINANCIAL_USER_A})`,
      );
      throw new Error('expected mutual-exclusion CHECK violation');
    } catch (e: unknown) {
      caught = e;
    }
    expectConstraintViolation(caught, 'transactions_reversal_mutual_exclusion_check');
  });

  it("rejects source_kind='invoice_issued' with reverses_transaction_id set", async () => {
    const le = await setupLE();
    let caught: unknown;
    try {
      // Create a stub Transaction first so the composite reversal self-FK
      // can resolve — we want the cross-field CHECK to be the failure
      // mode, not the FK.
      const result = await serviceDb.execute(
        sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, status, created_by) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${1002}, ${'2026-04-15'}::date, ${'EUR'}, ${'system'}, ${'posted'}, ${FINANCIAL_USER_A}) RETURNING id`,
      );
      const rows = (result as unknown as Array<{ id: string }>) ?? [];
      const target = rows[0]?.id;
      if (!target) throw new Error('stub transaction insert returned no row');

      await serviceDb.execute(
        sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, status, reverses_transaction_id, created_by) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${1003}, ${'2026-04-15'}::date, ${'EUR'}, ${'invoice_issued'}, ${'posted'}, ${target}, ${FINANCIAL_USER_A})`,
      );
      throw new Error('expected source_kind/reverses CHECK violation');
    } catch (e: unknown) {
      caught = e;
    }
    expectConstraintViolation(caught, 'transactions_reversal_source_kind_consistency_check');
  });

  it("rejects source_kind='reversal' with reverses_transaction_id NULL", async () => {
    const le = await setupLE();
    let caught: unknown;
    try {
      await serviceDb.execute(
        sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, status, created_by) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${1004}, ${'2026-04-15'}::date, ${'EUR'}, ${'reversal'}, ${'posted'}, ${FINANCIAL_USER_A})`,
      );
      throw new Error('expected source_kind/reverses CHECK violation');
    } catch (e: unknown) {
      caught = e;
    }
    expectConstraintViolation(caught, 'transactions_reversal_source_kind_consistency_check');
  });
});

describe('schema invariants — transactions module_document source (migration 0019)', () => {
  const DOCUMENT = '00000000-0000-0000-0000-0000000d0c99';

  /** A header-only insert; the balance trigger has nothing to check without legs. */
  const insert = (
    legalEntityId: string,
    number: number,
    sourceKind: string,
    sourceModule: string | null,
    sourceId: string | null,
  ) =>
    serviceDb.execute(
      sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, source_module, source_id, status, created_by) VALUES (${FINANCIAL_TENANT_A}, ${legalEntityId}, ${number}, ${'2026-04-15'}::date, ${'EUR'}, ${sourceKind}, ${sourceModule}, ${sourceId}, ${'posted'}, ${FINANCIAL_USER_A})`,
    );

  const violationOf = async (run: () => Promise<unknown>): Promise<unknown> => {
    try {
      await run();
    } catch (e: unknown) {
      return e;
    }
    throw new Error('expected a constraint violation');
  };

  it('accepts module_document with a module and a document', async () => {
    const le = await setupLE();
    await insert(le.id, 1101, 'module_document', 'till', DOCUMENT);
  });

  it('rejects module_document without a module or without a document', async () => {
    const le = await setupLE();
    expectConstraintViolation(
      await violationOf(() => insert(le.id, 1102, 'module_document', null, DOCUMENT)),
      'transactions_module_document_source_check',
    );
    expectConstraintViolation(
      await violationOf(() => insert(le.id, 1103, 'module_document', 'till', null)),
      'transactions_module_document_source_check',
    );
  });

  it('rejects a module on any other kind', async () => {
    const le = await setupLE();
    expectConstraintViolation(
      await violationOf(() => insert(le.id, 1104, 'adjustment', 'till', null)),
      'transactions_module_document_source_check',
    );
  });

  it('rejects a module that is not in the module key format', async () => {
    const le = await setupLE();
    expectConstraintViolation(
      await violationOf(() => insert(le.id, 1105, 'module_document', 'Till Module', DOCUMENT)),
      'transactions_source_module_format_check',
    );
  });

  it('rejects a second Transaction for one document, and allows the id under another module', async () => {
    const le = await setupLE();
    await insert(le.id, 1106, 'module_document', 'till', DOCUMENT);

    const duplicate = await violationOf(() =>
      insert(le.id, 1107, 'module_document', 'till', DOCUMENT),
    );
    expect(duplicate).toMatchObject({
      code: '23505',
      constraint_name: 'transactions_module_document_unique',
    });

    await insert(le.id, 1108, 'module_document', 'table-service', DOCUMENT);
  });
});

describe('schema invariants — transactions transaction_number uniqueness per LE+year', () => {
  it('two rows with identical (legal_entity_id, year_of_effective_date, transaction_number) collide', async () => {
    const le = await setupLE();
    await serviceDb.execute(
      sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, status, created_by) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${2001}, ${'2026-04-15'}::date, ${'EUR'}, ${'system'}, ${'posted'}, ${FINANCIAL_USER_A})`,
    );

    let caught: unknown;
    try {
      await serviceDb.execute(
        sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, status, created_by) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${2001}, ${'2026-08-30'}::date, ${'EUR'}, ${'system'}, ${'posted'}, ${FINANCIAL_USER_A})`,
      );
      throw new Error('expected unique violation');
    } catch (e: unknown) {
      caught = e;
    }
    expectConstraintViolation(caught, 'transactions_le_year_number_unique');
  });

  it('same number across different years is allowed', async () => {
    const le = await setupLE();
    await serviceDb.execute(
      sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, status, created_by) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${3001}, ${'2026-04-15'}::date, ${'EUR'}, ${'system'}, ${'posted'}, ${FINANCIAL_USER_A})`,
    );
    // Different year, same number — should succeed.
    await serviceDb.execute(
      sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, status, created_by) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${3001}, ${'2025-04-15'}::date, ${'EUR'}, ${'system'}, ${'posted'}, ${FINANCIAL_USER_A})`,
    );
    // No throw expected; success is implicit.
  });
});

describe('schema invariants — transactions year_of_effective_date generated column', () => {
  it('rejects INSERT specifying year_of_effective_date directly', async () => {
    const le = await setupLE();
    let caught: unknown;
    try {
      await serviceDb.execute(
        sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, year_of_effective_date, currency, source_kind, status, created_by) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${4001}, ${'2026-04-15'}::date, ${9999}, ${'EUR'}, ${'system'}, ${'posted'}, ${FINANCIAL_USER_A})`,
      );
      throw new Error('expected generated-column rejection');
    } catch (e: unknown) {
      caught = e;
    }
    // Generated-column violations come back with sqlstate 428C9 ("cannot
    // insert a non-DEFAULT value into column"); the message contains the
    // column name. No constraint_name is set for this class of error;
    // assert via message text.
    if (typeof caught !== 'object' || caught === null) {
      throw new Error('expected error object');
    }
    expect(String((caught as { message?: string }).message ?? '')).toMatch(
      /year_of_effective_date/,
    );
  });

  it('SELECT round-trip yields the computed year', async () => {
    const le = await setupLE();
    const result = await serviceDb.execute(
      sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, status, created_by) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${4002}, ${'2027-12-31'}::date, ${'EUR'}, ${'system'}, ${'posted'}, ${FINANCIAL_USER_A}) RETURNING year_of_effective_date`,
    );
    const rows = (result as unknown as Array<{ year_of_effective_date: number }>) ?? [];
    expect(rows[0]?.year_of_effective_date).toBe(2027);
  });
});

describe('schema invariants — transaction_legs amount + cross-LE FKs', () => {
  it('rejects amount = 0', async () => {
    const le = await setupLE();
    // Need a parent Transaction first.
    const txResult = await serviceDb.execute(
      sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, status, created_by) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${5001}, ${'2026-04-15'}::date, ${'EUR'}, ${'system'}, ${'posted'}, ${FINANCIAL_USER_A}) RETURNING id`,
    );
    const txRows = (txResult as unknown as Array<{ id: string }>) ?? [];
    const txId = txRows[0]?.id;
    if (!txId) throw new Error('parent insert returned no row');

    // Need an account.
    const accResult = await serviceDb.execute(
      sql`INSERT INTO app.accounts (tenant_id, legal_entity_id, code, name, account_type, normal_balance) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${'BAD_AMOUNT_CASH'}, ${'cash'}, ${'asset'}, ${'debit'}) RETURNING id`,
    );
    const accRows = (accResult as unknown as Array<{ id: string }>) ?? [];
    const accountId = accRows[0]?.id;
    if (!accountId) throw new Error('account insert returned no row');

    let caught: unknown;
    try {
      // Wrap in a transaction so the deferred balance trigger fires at COMMIT;
      // but the amount CHECK is immediate, so it fires at INSERT and we get
      // the error before COMMIT.
      await serviceDb.transaction(async (tx) => {
        await tx.execute(
          sql`INSERT INTO app.transaction_legs (tenant_id, legal_entity_id, transaction_id, line_number, account_id, direction, amount) VALUES (${FINANCIAL_TENANT_A}, ${le.id}, ${txId}, ${1}, ${accountId}, ${'debit'}, ${0n})`,
        );
      });
      throw new Error('expected amount CHECK violation');
    } catch (e: unknown) {
      caught = e;
    }
    expectConstraintViolation(caught, 'transaction_legs_amount_positive_check');
  });

  it('rejects a leg whose legal_entity_id differs from its parent Transaction (composite parent FK)', async () => {
    const leA = await setupLE('LE A', OIB_LE);
    const leB = await setupLE('LE B', OIB_LE_B);

    // Transaction in LE A.
    const txResult = await serviceDb.execute(
      sql`INSERT INTO app.transactions (tenant_id, legal_entity_id, transaction_number, effective_date, currency, source_kind, status, created_by) VALUES (${FINANCIAL_TENANT_A}, ${leA.id}, ${5101}, ${'2026-04-15'}::date, ${'EUR'}, ${'system'}, ${'posted'}, ${FINANCIAL_USER_A}) RETURNING id`,
    );
    const txRows = (txResult as unknown as Array<{ id: string }>) ?? [];
    const txId = txRows[0]?.id;
    if (!txId) throw new Error('parent insert returned no row');

    // Account in LE B.
    const accResult = await serviceDb.execute(
      sql`INSERT INTO app.accounts (tenant_id, legal_entity_id, code, name, account_type, normal_balance) VALUES (${FINANCIAL_TENANT_A}, ${leB.id}, ${'CROSS_LE_LEG'}, ${'in B'}, ${'asset'}, ${'debit'}) RETURNING id`,
    );
    const accRows = (accResult as unknown as Array<{ id: string }>) ?? [];
    const accountId = accRows[0]?.id;
    if (!accountId) throw new Error('account insert returned no row');

    // Try to insert a leg into LE B's transaction-leg-space pointing at
    // LE A's parent — fails on the composite parent FK.
    let caught: unknown;
    try {
      await serviceDb.transaction(async (tx) => {
        await tx.execute(
          sql`INSERT INTO app.transaction_legs (tenant_id, legal_entity_id, transaction_id, line_number, account_id, direction, amount) VALUES (${FINANCIAL_TENANT_A}, ${leB.id}, ${txId}, ${1}, ${accountId}, ${'debit'}, ${100n})`,
        );
      });
      throw new Error('expected composite parent FK violation');
    } catch (e: unknown) {
      caught = e;
    }
    expectConstraintViolation(caught, 'transaction_legs_parent_in_legal_entity_fk');
  });
});
