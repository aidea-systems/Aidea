import {
  type BankAccountId,
  type Iban,
  type LegalEntityId,
  isOk,
  parseIban,
  parseOib,
  unsafeBankAccountId,
} from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type BankAccount,
  type BankAccountInsertData,
  findBankAccountByIban,
  findBankAccountById,
  insertAccount,
  insertBankAccount,
  isBankAccountIbanUniqueViolation,
  isBankAccountPartyInLegalEntityFkViolation,
  listBankAccounts,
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
const IBAN_HR = (() => {
  const r = parseIban('HR1210010051863000160');
  if (!isOk(r)) throw new Error('Test fixture IBAN invalid');
  return r.value;
})();
const IBAN_DE = (() => {
  const r = parseIban('DE89370400440532013000');
  if (!isOk(r)) throw new Error('Test fixture IBAN invalid');
  return r.value;
})();
const IBAN_GB = (() => {
  const r = parseIban('GB82WEST12345698765432');
  if (!isOk(r)) throw new Error('Test fixture IBAN invalid');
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

async function setupLE(tenantId = FINANCIAL_TENANT_A, userId = FINANCIAL_USER_A, oib = OIB_A) {
  return withExplicitTenant(userDb, tenantId, userId, (tx) =>
    bootstrapTestLegalEntity(tx, {
      tenantId,
      name: 'BankAccount Test LE',
      oib,
      vatId: null,
      fiscalYearStart: { month: 1, day: 1 },
      defaultCurrency: 'EUR',
    }),
  );
}

function defaultBankAccountInsert(
  tenantId: string,
  legalEntityId: LegalEntityId,
  partyId: BankAccount['partyId'],
  overrides: Partial<BankAccountInsertData> = {},
): BankAccountInsertData {
  return {
    tenantId,
    legalEntityId,
    partyId,
    iban: IBAN_HR,
    swift: null,
    bankName: 'Privredna Banka Zagreb',
    currency: 'EUR',
    linkedAccountId: null,
    adapterConfig: {},
    openingBalance: 0n,
    metadata: {},
    ...overrides,
  };
}

describe('bank-account-repository: insert + findById round-trip', () => {
  it('preserves all fields, including jsonb adapter_config and bigint opening_balance', async () => {
    const le = await setupLE();
    const config = { provider: 'open_banking', credentials: { ref: 'secret-id' } };
    const inserted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(
        tx,
        defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId, {
          iban: IBAN_HR,
          swift: 'PBZGHR2X',
          bankName: 'PBZ',
          currency: 'EUR',
          adapterConfig: config,
          openingBalance: 12345678901234n,
          metadata: { tag: 'primary' },
        }),
      ),
    );

    expect(inserted.iban).toBe(IBAN_HR);
    expect(inserted.swift).toBe('PBZGHR2X');
    expect(inserted.bankName).toBe('PBZ');
    expect(inserted.currency).toBe('EUR');
    expect(inserted.linkedAccountId).toBeNull();
    expect(inserted.adapterConfig).toEqual(config);
    expect(inserted.openingBalance).toBe(12345678901234n);
    expect(inserted.metadata).toEqual({ tag: 'primary' });
    expect(inserted.isActive).toBe(true);
    expect(inserted.deactivatedAt).toBeNull();

    const fetched = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findBankAccountById(tx, inserted.id),
    );
    expect(fetched).not.toBeNull();
    expect(fetched?.id).toBe(inserted.id);
    expect(fetched?.iban).toBe(IBAN_HR);
    expect(fetched?.adapterConfig).toEqual(config);
    expect(fetched?.openingBalance).toBe(12345678901234n);
  });

  it('accepts a linked Account in the same LegalEntity with matching currency', async () => {
    const le = await setupLE();
    const account = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertAccount(tx, {
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        code: '1020',
        name: 'Žiro račun',
        parentId: null,
        accountType: 'asset',
        normalBalance: 'debit',
        isPostable: true,
        currency: 'EUR',
        description: null,
      }),
    );
    const inserted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(
        tx,
        defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId, {
          linkedAccountId: account.id,
        }),
      ),
    );
    expect(inserted.linkedAccountId).toBe(account.id);
  });
});

describe('bank-account-repository: findBankAccountByIban', () => {
  it('finds within the tenant', async () => {
    const le = await setupLE();
    const inserted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(tx, defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId)),
    );
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findBankAccountByIban(tx, IBAN_HR),
    );
    expect(found?.id).toBe(inserted.id);
  });

  it('returns null for cross-tenant lookup (RLS hides the row)', async () => {
    const leA = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(tx, defaultBankAccountInsert(FINANCIAL_TENANT_A, leA.id, leA.basePartyId)),
    );
    // Tenant B sets up a separate LE; querying for tenant A's IBAN sees nothing.
    await setupLE(FINANCIAL_TENANT_B, FINANCIAL_USER_B, OIB_B);
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      findBankAccountByIban(tx, IBAN_HR),
    );
    expect(found).toBeNull();
  });
});

describe('bank-account-repository: row mapper invariants', () => {
  it('parseIban failure on read is a programmer error (mapper throws)', async () => {
    const le = await setupLE();
    // Bypass the brand by inserting raw via the superuser connection.
    await superuserDb.execute(
      sql.raw(
        `insert into app.bank_accounts (id, tenant_id, legal_entity_id, party_id, iban, bank_name, currency)
         values (gen_random_uuid(), '${FINANCIAL_TENANT_A}', '${le.id}', '${le.basePartyId}', 'NOT-AN-IBAN', 'Bank', 'EUR')`,
      ),
    );
    await expect(
      withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        listBankAccounts(tx, {}, null, 50),
      ),
    ).rejects.toThrow(/parseIban failed/);
  });
});

describe('bank-account-repository: composite-FK enforcement (positive tests)', () => {
  // Confirms the FK target match works regardless of unique-index column order:
  //   parties_id_legal_entity_unique is `(id, legal_entity_id)`
  //   bank_accounts_party_in_legal_entity_fk is `(legal_entity_id, party_id) → (legal_entity_id, id)`
  // This is the "cheap insurance" test from the session plan.
  it('rejects insert with mismatched (legal_entity_id, party_id) — party from another LE', async () => {
    const leA = await setupLE();
    const leB = await setupLE(FINANCIAL_TENANT_B, FINANCIAL_USER_B, OIB_B);

    // Try to insert a bank_account in leA's LegalEntity but with leB's self-Party.
    // Composite FK should reject regardless of which LE owns the party_id row.
    await expect(
      withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        insertBankAccount(
          tx,
          defaultBankAccountInsert(FINANCIAL_TENANT_A, leA.id, leB.basePartyId),
        ),
      ),
    ).rejects.toMatchObject({ constraint_name: 'bank_accounts_party_in_legal_entity_fk' });
  });

  it('rejects insert with mismatched (legal_entity_id, linked_account_id)', async () => {
    const leA = await setupLE();
    const leB = await setupLE(FINANCIAL_TENANT_B, FINANCIAL_USER_B, OIB_B);

    // Account in leB, but the bank_account claims leA.
    const accountInB = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_B,
      FINANCIAL_USER_B,
      (tx) =>
        insertAccount(tx, {
          tenantId: FINANCIAL_TENANT_B,
          legalEntityId: leB.id,
          code: '1020',
          name: 'Žiro račun',
          parentId: null,
          accountType: 'asset',
          normalBalance: 'debit',
          isPostable: true,
          currency: 'EUR',
          description: null,
        }),
    );
    await expect(
      withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        insertBankAccount(
          tx,
          defaultBankAccountInsert(FINANCIAL_TENANT_A, leA.id, leA.basePartyId, {
            linkedAccountId: accountInB.id,
          }),
        ),
      ),
    ).rejects.toMatchObject({
      constraint_name: 'bank_accounts_linked_account_in_legal_entity_fk',
    });
  });

  it('IBAN unique violation translates via isBankAccountIbanUniqueViolation', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(tx, defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId)),
    );
    let caught: unknown = null;
    try {
      await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        insertBankAccount(tx, defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId)),
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).not.toBeNull();
    expect(isBankAccountIbanUniqueViolation(caught)).toBe(true);
  });
});

describe('bank-account-repository: listBankAccounts', () => {
  it('returns empty for a fresh tenant', async () => {
    await setupLE();
    const page = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listBankAccounts(tx, {}, null, 50),
    );
    expect(page.bankAccounts).toHaveLength(0);
    expect(page.nextCursor).toBeNull();
  });

  it('orders by IBAN, filters by legalEntityId / currency / includeInactive, supports search', async () => {
    const le = await setupLE();
    const ba1 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(
        tx,
        defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId, {
          iban: IBAN_DE,
          bankName: 'Deutsche Bank',
          currency: 'EUR',
        }),
      ),
    );
    const ba2 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(
        tx,
        defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId, {
          iban: IBAN_GB,
          bankName: 'Westminster',
          currency: 'GBP',
        }),
      ),
    );
    const ba3 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(
        tx,
        defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId, {
          iban: IBAN_HR,
          bankName: 'PBZ',
          currency: 'EUR',
        }),
      ),
    );

    // Default ordering: IBAN ascending — DE < GB < HR.
    const all = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listBankAccounts(tx, {}, null, 50),
    );
    expect(all.bankAccounts.map((b) => b.iban)).toEqual([IBAN_DE, IBAN_GB, IBAN_HR]);
    void ba1;
    void ba2;
    void ba3;

    // Filter by currency.
    const eurOnly = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listBankAccounts(tx, { currency: 'EUR' }, null, 50),
    );
    expect(eurOnly.bankAccounts.map((b) => b.iban)).toEqual([IBAN_DE, IBAN_HR]);

    // Filter by legalEntityId.
    const inLe = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listBankAccounts(tx, { legalEntityId: le.id }, null, 50),
    );
    expect(inLe.bankAccounts).toHaveLength(3);

    // Search bank_name.
    const searchPbz = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listBankAccounts(tx, { search: 'PBZ' }, null, 50),
    );
    expect(searchPbz.bankAccounts.map((b) => b.iban)).toEqual([IBAN_HR]);

    // Search IBAN prefix.
    const searchHr = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listBankAccounts(tx, { search: 'HR12' }, null, 50),
    );
    expect(searchHr.bankAccounts.map((b) => b.iban)).toEqual([IBAN_HR]);
  });

  it('cursor-paginates correctly', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(
        tx,
        defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId, { iban: IBAN_DE }),
      ),
    );
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(
        tx,
        defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId, { iban: IBAN_GB }),
      ),
    );
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(
        tx,
        defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId, { iban: IBAN_HR }),
      ),
    );

    const page1 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listBankAccounts(tx, {}, null, 2),
    );
    expect(page1.bankAccounts.map((b) => b.iban)).toEqual([IBAN_DE, IBAN_GB]);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listBankAccounts(tx, {}, page1.nextCursor, 2),
    );
    expect(page2.bankAccounts.map((b) => b.iban)).toEqual([IBAN_HR]);
    expect(page2.nextCursor).toBeNull();
  });

  it('excludes deactivated rows by default; includes when includeInactive=true', async () => {
    const le = await setupLE();
    const inserted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertBankAccount(tx, defaultBankAccountInsert(FINANCIAL_TENANT_A, le.id, le.basePartyId)),
    );
    // Manually flip is_active via superuser (the lifecycle service tests
    // exercise the proper path; here we only need a deactivated row).
    await superuserDb.execute(
      sql.raw(`update app.bank_accounts set is_active = false where id = '${inserted.id}'`),
    );

    const defaultList = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listBankAccounts(tx, {}, null, 50),
    );
    expect(defaultList.bankAccounts).toHaveLength(0);

    const withInactive = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listBankAccounts(tx, { includeInactive: true }, null, 50),
    );
    expect(withInactive.bankAccounts).toHaveLength(1);
  });
});

describe('bank-account-repository: BankAccountId brand', () => {
  it('unsafeBankAccountId is the documented escape hatch for raw paths', () => {
    const id: BankAccountId = unsafeBankAccountId('00000000-0000-0000-0000-000000000abc');
    expect(typeof id).toBe('string');
  });
});
