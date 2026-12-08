import {
  type AccountId,
  type BankAccountId,
  type LegalEntityId,
  type PartyId,
  isErr,
  isOk,
  money,
  parseIban,
  unsafeAccountId,
  unsafeBankAccountId,
  unsafeLegalEntityId,
  unsafePartyId,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { PostTransactionInput } from '@bi/financial-api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  closePeriod,
  createBankAccount,
  createParty,
  createPeriod,
  deactivateAccount,
  deactivateParty,
  findTransactionById,
  findTransactionLegsByTransactionId,
  ledgerPosting,
  lockPeriod,
  postTransaction,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  ACTOR_A,
  ACTOR_B,
  type Ledger,
  OIB_TWO,
  as,
  countLedgerRows,
  day,
  post,
  postOk,
  reverse,
  setupLedger,
} from './helpers/ledger-fixture.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_USER_A,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/** A clock long after every period these tests close, so the not-before rule never interferes. */
const LATER = { clock: () => new Date('2030-01-01T00:00:00.000Z') };

const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let ledger: Ledger;

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupFinancialTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupFinancialTestData(superuserDb);
  ledger = await setupLedger(userDb);
});

/** A cash sale of 12.50 EUR: 10.00 revenue and 2.50 VAT. */
function sale(overrides: Partial<PostTransactionInput> = {}): PostTransactionInput {
  return {
    legalEntityId: ledger.legalEntityId,
    effectiveDate: day(2026, 3, 15),
    sourceKind: 'adjustment',
    description: 'Cash sale',
    legs: [
      { accountId: ledger.cash, direction: 'debit', amount: money(1250n, 'EUR') },
      { accountId: ledger.revenue, direction: 'credit', amount: money(1000n, 'EUR') },
      { accountId: ledger.vat, direction: 'credit', amount: money(250n, 'EUR') },
    ],
    ...overrides,
  };
}

/** A balanced two-leg posting where the debit leg is the one under test. */
function twoLegs(
  debit: Partial<PostTransactionInput['legs'][number]>,
  currency: 'EUR' | 'USD' = 'EUR',
): PostTransactionInput {
  return sale({
    legs: [
      { accountId: ledger.cash, direction: 'debit', amount: money(500n, currency), ...debit },
      { accountId: ledger.revenue, direction: 'credit', amount: money(500n, currency) },
    ],
  });
}

async function expectNothingWritten(): Promise<void> {
  expect(await countLedgerRows(serviceDb)).toEqual({ transactions: 0, legs: 0 });
}

async function openMonth(year: number, month: number, lastDay: number) {
  const r = await as(ACTOR_A, () =>
    createPeriod(userDb, {
      legalEntityId: ledger.legalEntityId,
      periodKind: 'month',
      startDate: day(year, month, 1),
      endDate: day(year, month, lastDay),
    }),
  );
  if (!isOk(r)) throw new Error(`openMonth: ${JSON.stringify(r.error)}`);
  return r.value;
}

async function closeOk(periodId: Parameters<typeof closePeriod>[2]): Promise<void> {
  const r = await as(ACTOR_A, () => closePeriod(userDb, LATER, periodId));
  if (!isOk(r)) throw new Error(`closeOk: ${JSON.stringify(r.error)}`);
}

describe('postTransaction: a valid posting', () => {
  it('writes the header and the legs and returns them', async () => {
    const r = await post(
      userDb,
      sale({
        metadata: { note: 'first sale' },
        legs: [
          {
            accountId: ledger.cash,
            direction: 'debit',
            amount: money(1250n, 'EUR'),
            tags: { 'org.unit_id': 'unit-1' },
            description: 'till drawer',
          },
          { accountId: ledger.revenue, direction: 'credit', amount: money(1000n, 'EUR') },
          { accountId: ledger.vat, direction: 'credit', amount: money(250n, 'EUR') },
        ],
      }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    const { transaction, legs } = r.value;

    expect(transaction).toMatchObject({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: ledger.legalEntityId,
      transactionNumber: 1,
      yearOfEffectiveDate: 2026,
      currency: 'EUR',
      description: 'Cash sale',
      sourceKind: 'adjustment',
      sourceId: null,
      status: 'posted',
      reversesTransactionId: null,
      reversedByTransactionId: null,
      metadata: { note: 'first sale' },
      createdBy: FINANCIAL_USER_A,
    });
    expect(transaction.effectiveDate.toISOString()).toBe('2026-03-15T00:00:00.000Z');

    expect(legs.map((l) => [l.lineNumber, l.accountId, l.direction, l.amount])).toEqual([
      [1, ledger.cash, 'debit', 1250n],
      [2, ledger.revenue, 'credit', 1000n],
      [3, ledger.vat, 'credit', 250n],
    ]);
    expect(legs[0]).toMatchObject({
      tags: { 'org.unit_id': 'unit-1' },
      description: 'till drawer',
      partyId: null,
      bankAccountId: null,
      cashRegisterId: null,
    });
    expect(legs[1]).toMatchObject({ tags: {}, description: null });

    // What was returned is what a later reader finds.
    const stored = await as(ACTOR_A, () =>
      withTenantTx(userDb, async (tx) => ({
        transaction: await findTransactionById(tx, transaction.id),
        legs: await findTransactionLegsByTransactionId(tx, transaction.id),
      })),
    );
    expect(stored.transaction).toEqual(transaction);
    expect(stored.legs).toEqual(legs);
  });

  it('numbers per legal entity and per year of the effective date', async () => {
    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');
    const inOther: PostTransactionInput = {
      legalEntityId: other.legalEntityId,
      effectiveDate: day(2026, 3, 15),
      sourceKind: 'adjustment',
      legs: [
        { accountId: other.cash, direction: 'debit', amount: money(100n, 'EUR') },
        { accountId: other.revenue, direction: 'credit', amount: money(100n, 'EUR') },
      ],
    };

    const numbers = [
      await postOk(userDb, sale()),
      await postOk(userDb, sale({ effectiveDate: day(2026, 12, 31) })),
      await postOk(userDb, sale({ effectiveDate: day(2027, 1, 1) })),
      await postOk(userDb, inOther),
      await postOk(userDb, sale({ effectiveDate: day(2026, 1, 1) })),
    ].map((p) => [p.transaction.yearOfEffectiveDate, p.transaction.transactionNumber]);

    expect(numbers).toEqual([
      [2026, 1],
      [2026, 2],
      [2027, 1],
      [2026, 1],
      [2026, 3],
    ]);
  });

  it('accepts every source kind a caller may use', async () => {
    for (const sourceKind of ['adjustment', 'opening_balance', 'system'] as const) {
      const posted = await postOk(userDb, sale({ sourceKind }));
      expect(posted.transaction.sourceKind).toBe(sourceKind);
    }
  });

  it('accepts a currency-pinned account in its own currency', async () => {
    const posted = await postOk(userDb, twoLegs({ accountId: ledger.usdCash }, 'USD'));
    expect(posted.transaction.currency).toBe('USD');
  });

  it('gives concurrent postings distinct, gapless numbers', async () => {
    const COUNT = 12;
    const results = await Promise.all(Array.from({ length: COUNT }, () => post(userDb, sale())));
    const numbers = results
      .map((r) => (isOk(r) ? r.value.transaction.transactionNumber : null))
      .sort((a, b) => (a ?? 0) - (b ?? 0));
    expect(numbers).toEqual(Array.from({ length: COUNT }, (_, i) => i + 1));
  });
});

describe('postTransaction: refusals', () => {
  it('refuses legs that do not balance, before writing anything', async () => {
    const r = await post(
      userDb,
      sale({
        legs: [
          { accountId: ledger.cash, direction: 'debit', amount: money(1250n, 'EUR') },
          { accountId: ledger.revenue, direction: 'credit', amount: money(1000n, 'EUR') },
        ],
      }),
    );
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({
        kind: 'UnbalancedTransaction',
        totalDebit: money(1250n, 'EUR'),
        totalCredit: money(1000n, 'EUR'),
      });
    }
    await expectNothingWritten();
  });

  it('refuses a single leg', async () => {
    const r = await post(
      userDb,
      sale({ legs: [{ accountId: ledger.cash, direction: 'debit', amount: money(1n, 'EUR') }] }),
    );
    expect(isErr(r) && r.error).toEqual({ kind: 'TooFewLegs', legCount: 1 });
    await expectNothingWritten();
  });

  it('reports a legal entity that does not exist, or is in another tenant, as not found', async () => {
    const missing = unsafeLegalEntityId(MISSING_UUID);
    const r = await post(userDb, sale({ legalEntityId: missing }));
    expect(isErr(r) && r.error).toEqual({ kind: 'LegalEntityNotFound', legalEntityId: missing });

    // Tenant B posting into tenant A's books, with A's own accounts.
    const fromB = await post(userDb, sale(), ACTOR_B);
    expect(isErr(fromB) && fromB.error).toEqual({
      kind: 'LegalEntityNotFound',
      legalEntityId: ledger.legalEntityId,
    });
    await expectNothingWritten();
  });

  it('reports an account that is missing, in another legal entity or in another tenant', async () => {
    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');
    const foreign = await setupLedger(userDb, ACTOR_B, OIB_TWO, 'Tenant B Co');
    const cases: AccountId[] = [unsafeAccountId(MISSING_UUID), other.cash, foreign.cash];

    for (const accountId of cases) {
      const r = await post(userDb, twoLegs({ accountId }));
      expect(isErr(r) && r.error).toEqual({ kind: 'AccountNotFound', lineNumber: 1, accountId });
    }
    await expectNothingWritten();
  });

  it('refuses an inactive account', async () => {
    const d = await as(ACTOR_A, () => deactivateAccount(userDb, ledger.revenue));
    expect(isOk(d)).toBe(true);

    const r = await post(userDb, sale());
    expect(isErr(r) && r.error).toEqual({
      kind: 'AccountInactive',
      lineNumber: 2,
      accountId: ledger.revenue,
    });
    await expectNothingWritten();
  });

  it('refuses an account that is not postable', async () => {
    const r = await post(userDb, twoLegs({ accountId: ledger.rollup }));
    expect(isErr(r) && r.error).toEqual({
      kind: 'AccountNotPostable',
      lineNumber: 1,
      accountId: ledger.rollup,
    });
    await expectNothingWritten();
  });

  it('refuses a currency-pinned account in another currency', async () => {
    const r = await post(userDb, twoLegs({ accountId: ledger.usdCash }, 'EUR'));
    expect(isErr(r) && r.error).toEqual({
      kind: 'AccountCurrencyMismatch',
      lineNumber: 1,
      accountId: ledger.usdCash,
      accountCurrency: 'USD',
      transactionCurrency: 'EUR',
    });
    await expectNothingWritten();
  });

  it('throws when the effective date is a timestamp instead of a calendar date', async () => {
    await expect(
      post(userDb, sale({ effectiveDate: new Date('2026-03-15T22:30:00.000Z') })),
    ).rejects.toThrow(/calendar date at UTC midnight/);
    await expectNothingWritten();
  });
});

describe('postTransaction: parties and bank accounts on a leg', () => {
  async function createCustomer(legalEntityId: LegalEntityId): Promise<PartyId> {
    const r = await as(ACTOR_A, () =>
      createParty(userDb, {
        legalEntityId,
        type: 'company',
        legalName: 'Kupac d.o.o.',
        displayName: 'Kupac',
      }),
    );
    if (!isOk(r)) throw new Error(`createCustomer: ${JSON.stringify(r.error)}`);
    return r.value.id;
  }

  async function createOwnBankAccount(): Promise<BankAccountId> {
    const iban = parseIban('HR1210010051863000160');
    if (!isOk(iban)) throw new Error('fixture IBAN invalid');
    const r = await as(ACTOR_A, () =>
      createBankAccount(userDb, {
        legalEntityId: ledger.legalEntityId,
        partyId: ledger.selfPartyId,
        iban: iban.value,
        bankName: 'Test banka',
        currency: 'EUR',
      }),
    );
    if (!isOk(r)) throw new Error(`createOwnBankAccount: ${JSON.stringify(r.error)}`);
    return r.value.id;
  }

  it('stores the party and the bank account of a leg', async () => {
    const partyId = await createCustomer(ledger.legalEntityId);
    const bankAccountId = await createOwnBankAccount();

    const posted = await postOk(userDb, twoLegs({ partyId, bankAccountId }));
    expect(posted.legs[0]).toMatchObject({ partyId, bankAccountId });
    expect(posted.legs[1]).toMatchObject({ partyId: null, bankAccountId: null });
  });

  it('accepts a deactivated party', async () => {
    const partyId = await createCustomer(ledger.legalEntityId);
    const d = await as(ACTOR_A, () => deactivateParty(userDb, partyId));
    expect(isOk(d)).toBe(true);

    const posted = await postOk(userDb, twoLegs({ partyId }));
    expect(posted.legs[0]?.partyId).toBe(partyId);
  });

  it('reports a party that is missing or belongs to another legal entity', async () => {
    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');
    const elsewhere = await createCustomer(other.legalEntityId);

    for (const partyId of [unsafePartyId(MISSING_UUID), elsewhere]) {
      const r = await post(userDb, twoLegs({ partyId }));
      expect(isErr(r) && r.error).toEqual({ kind: 'PartyNotFound', lineNumber: 1, partyId });
    }
    await expectNothingWritten();
  });

  it('reports a bank account that does not exist', async () => {
    const bankAccountId = unsafeBankAccountId(MISSING_UUID);
    const r = await post(userDb, twoLegs({ bankAccountId }));
    expect(isErr(r) && r.error).toEqual({
      kind: 'BankAccountNotFound',
      lineNumber: 1,
      bankAccountId,
    });
    await expectNothingWritten();
  });
});

describe('postTransaction: accounting periods', () => {
  it('posts when no period covers the date', async () => {
    await openMonth(2026, 2, 28);
    const posted = await postOk(userDb, sale({ effectiveDate: day(2026, 3, 15) }));
    expect(posted.transaction.transactionNumber).toBe(1);
  });

  it('posts into an open period', async () => {
    await openMonth(2026, 3, 31);
    await postOk(userDb, sale());
  });

  it('refuses a date in a closed period and names the period', async () => {
    const march = await openMonth(2026, 3, 31);
    await closeOk(march.id);

    const r = await post(userDb, sale());
    expect(isErr(r) && r.error).toEqual({
      kind: 'PeriodNotOpen',
      periodId: march.id,
      status: 'closed',
      effectiveDate: day(2026, 3, 15),
    });
    await expectNothingWritten();

    // The day after the closed month is not affected.
    await postOk(userDb, sale({ effectiveDate: day(2026, 4, 1) }));
  });

  it('refuses a date in a locked period', async () => {
    const march = await openMonth(2026, 3, 31);
    await closeOk(march.id);
    const locked = await as(ACTOR_A, () => lockPeriod(userDb, march.id));
    expect(isOk(locked)).toBe(true);

    const r = await post(userDb, sale());
    expect(isErr(r) && r.error).toMatchObject({
      kind: 'PeriodNotOpen',
      periodId: march.id,
      status: 'locked',
    });
  });

  it('refuses a date in a closed quarter even when an open month was added inside it', async () => {
    const quarter = await as(ACTOR_A, () =>
      createPeriod(userDb, {
        legalEntityId: ledger.legalEntityId,
        periodKind: 'quarter',
        startDate: day(2026, 1, 1),
        endDate: day(2026, 3, 31),
      }),
    );
    if (!isOk(quarter)) throw new Error('quarter fixture failed');
    await closeOk(quarter.value.id);
    await openMonth(2026, 3, 31);

    const r = await post(userDb, sale());
    expect(isErr(r) && r.error).toMatchObject({
      kind: 'PeriodNotOpen',
      periodId: quarter.value.id,
      status: 'closed',
    });
  });

  it('still accepts a sale for last night when someone tries to close the month too early', async () => {
    // 1 February, 02:00. A night club's business day is still 31 January.
    const january = await openMonth(2026, 1, 31);
    const earlyMorning = { clock: () => new Date('2026-02-01T02:00:00.000Z') };

    const closing = await as(ACTOR_A, () => closePeriod(userDb, earlyMorning, january.id));
    expect(isErr(closing) && closing.error.kind).toBe('PeriodNotYetClosable');

    // So the sale, dated with its business day, is not refused by bookkeeping.
    const posted = await post(userDb, sale({ effectiveDate: day(2026, 1, 31) }));
    expect(isOk(posted)).toBe(true);
  });

  it('makes closing a period wait for a posting that is in flight', async () => {
    const march = await openMonth(2026, 3, 31);

    let releasePosting: () => void = () => {};
    const postingMayFinish = new Promise<void>((resolve) => {
      releasePosting = resolve;
    });
    let postingHasPosted: () => void = () => {};
    const posted = new Promise<void>((resolve) => {
      postingHasPosted = resolve;
    });

    // A caller that has posted but not yet committed.
    const inFlight = as(ACTOR_A, () =>
      withTenantTx(userDb, async (tx) => {
        const r = await postTransaction(tx, sale());
        postingHasPosted();
        await postingMayFinish;
        return r;
      }),
    );
    await posted;

    let closeFinished = false;
    const closing = as(ACTOR_A, () => closePeriod(userDb, LATER, march.id)).then((r) => {
      closeFinished = true;
      return r;
    });

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(closeFinished).toBe(false);

    releasePosting();
    expect(isOk(await inFlight)).toBe(true);
    const closed = await closing;
    expect(isOk(closed) && closed.value.status).toBe('closed');

    // The posting made it in before the close; the next one is refused.
    expect((await countLedgerRows(serviceDb)).transactions).toBe(1);
    const late = await post(userDb, sale());
    expect(isErr(late) && late.error.kind).toBe('PeriodNotOpen');
  });
});

describe("postTransaction: a module's document as the cause", () => {
  // Ids of two documents of some operational module (a till's receipts).
  const RECEIPT_1 = '00000000-0000-0000-0000-0000000d0c01';
  const RECEIPT_2 = '00000000-0000-0000-0000-0000000d0c02';

  /** The cash sale, posted on behalf of a module's document. */
  function documentSale(sourceId: string, sourceModule = 'till'): PostTransactionInput {
    return {
      legalEntityId: ledger.legalEntityId,
      effectiveDate: day(2026, 3, 15),
      sourceKind: 'module_document',
      sourceModule,
      sourceId,
      description: 'Receipt',
      legs: [
        { accountId: ledger.cash, direction: 'debit', amount: money(1250n, 'EUR') },
        { accountId: ledger.revenue, direction: 'credit', amount: money(1000n, 'EUR') },
        { accountId: ledger.vat, direction: 'credit', amount: money(250n, 'EUR') },
      ],
    };
  }

  it('stores the module and the document, and other kinds name neither', async () => {
    const posted = await postOk(userDb, documentSale(RECEIPT_1));
    expect(posted.transaction).toMatchObject({
      sourceKind: 'module_document',
      sourceModule: 'till',
      sourceId: RECEIPT_1,
    });

    const manual = await postOk(userDb, sale());
    expect(manual.transaction).toMatchObject({ sourceModule: null, sourceId: null });
  });

  it('refuses the same document a second time, names the first Transaction, and writes nothing', async () => {
    const first = await postOk(userDb, documentSale(RECEIPT_1));

    const outcome = await as(ACTOR_A, () =>
      withTenantTx(userDb, async (tx) => {
        const again = await postTransaction(tx, documentSale(RECEIPT_1));
        // The refusal left the caller's transaction usable.
        const other = await postTransaction(tx, documentSale(RECEIPT_2));
        return { again, other };
      }),
    );

    expect(isErr(outcome.again) && outcome.again.error).toEqual({
      kind: 'SourceDocumentAlreadyPosted',
      sourceModule: 'till',
      sourceId: RECEIPT_1,
      transactionId: first.transaction.id,
    });
    expect(isOk(outcome.other)).toBe(true);
    expect(await countLedgerRows(serviceDb)).toEqual({ transactions: 2, legs: 6 });
  });

  it('treats the same id under another module, or in another tenant, as another document', async () => {
    await postOk(userDb, documentSale(RECEIPT_1));

    const otherModule = await post(userDb, documentSale(RECEIPT_1, 'table-service'));
    expect(isOk(otherModule)).toBe(true);

    const ledgerB = await setupLedger(userDb, ACTOR_B);
    const inTenantB = await post(
      userDb,
      {
        ...documentSale(RECEIPT_1),
        legalEntityId: ledgerB.legalEntityId,
        legs: [
          { accountId: ledgerB.cash, direction: 'debit', amount: money(500n, 'EUR') },
          { accountId: ledgerB.revenue, direction: 'credit', amount: money(500n, 'EUR') },
        ],
      },
      ACTOR_B,
    );
    expect(isOk(inTenantB)).toBe(true);
  });

  it('lets only one of two racing postings of one document through', async () => {
    // Both pass the "already posted?" check before either has written;
    // the unique index is what stops the second.
    const results = await Promise.allSettled([
      post(userDb, documentSale(RECEIPT_1)),
      post(userDb, documentSale(RECEIPT_1)),
    ]);

    const posted = results.filter((r) => r.status === 'fulfilled' && isOk(r.value));
    expect(posted).toHaveLength(1);
    // The loser either saw the winner's row (a typed refusal) or met the index (it throws).
    const loser = results.find((r) => !(r.status === 'fulfilled' && isOk(r.value)));
    if (loser?.status === 'fulfilled') {
      expect(isErr(loser.value) && loser.value.error.kind).toBe('SourceDocumentAlreadyPosted');
    } else {
      expect(loser?.reason).toMatchObject({
        code: '23505',
        constraint_name: 'transactions_module_document_unique',
      });
    }
    expect(await countLedgerRows(serviceDb)).toEqual({ transactions: 1, legs: 3 });
  });

  it.each([
    ['a module key that is not one', 'Till', RECEIPT_1, /is not a module key/],
    ['an empty module key', '', RECEIPT_1, /is not a module key/],
    ['a document id that is not a UUID', 'till', 'receipt-17', /is not a UUID/],
  ])('throws on %s, before writing anything', async (_label, sourceModule, sourceId, message) => {
    await expect(post(userDb, documentSale(sourceId, sourceModule))).rejects.toThrow(message);
    await expectNothingWritten();
  });

  it('keeps the document posted after its Transaction is reversed', async () => {
    const posted = await postOk(userDb, documentSale(RECEIPT_1));
    // Only the module that caused it may reverse it.
    const reversed = await reverse(userDb, {
      transactionId: posted.transaction.id,
      onBehalfOfModule: 'till',
    });
    if (!isOk(reversed)) throw new Error('unexpected err');

    // The reversal is found through the original, and names no module.
    expect(reversed.value.transaction).toMatchObject({
      sourceKind: 'reversal',
      sourceModule: null,
      sourceId: null,
      reversesTransactionId: posted.transaction.id,
    });
    // The document has had its Transaction. Correcting it is the module's
    // business (a new document), not a second posting of the same one.
    const again = await post(userDb, documentSale(RECEIPT_1));
    expect(isErr(again) && again.error.kind).toBe('SourceDocumentAlreadyPosted');
  });
});

describe("postTransaction: inside the caller's transaction", () => {
  it("leaves the caller's transaction usable after a refusal", async () => {
    const outcome = await as(ACTOR_A, () =>
      withTenantTx(userDb, async (tx) => {
        const refused = await postTransaction(tx, twoLegs({ accountId: ledger.rollup }));
        const accepted = await postTransaction(tx, sale());
        return { refused, accepted };
      }),
    );
    expect(isErr(outcome.refused)).toBe(true);
    expect(isOk(outcome.accepted)).toBe(true);
    expect(await countLedgerRows(serviceDb)).toEqual({ transactions: 1, legs: 3 });
  });

  it("is rolled back together with the caller's own work", async () => {
    await expect(
      as(ACTOR_A, () =>
        withTenantTx(userDb, async (tx) => {
          const r = await postTransaction(tx, sale());
          expect(isOk(r)).toBe(true);
          throw new Error('the caller failed after posting');
        }),
      ),
    ).rejects.toThrow('the caller failed after posting');
    await expectNothingWritten();

    // The number was not used up.
    const next = await postOk(userDb, sale());
    expect(next.transaction.transactionNumber).toBe(1);
  });

  it('hides a posting from another tenant', async () => {
    const posted = await postOk(userDb, sale());
    const seenByB = await as(ACTOR_B, () =>
      withTenantTx(userDb, async (tx) => ({
        transaction: await findTransactionById(tx, posted.transaction.id),
        legs: await findTransactionLegsByTransactionId(tx, posted.transaction.id),
      })),
    );
    expect(seenByB).toEqual({ transaction: null, legs: [] });
  });
});

describe('ledgerPosting (the interface other modules call)', () => {
  it('posts and reverses, returning a reference to each Transaction', async () => {
    const outcome = await as(ACTOR_A, () =>
      withTenantTx(userDb, async (tx) => {
        const posted = await ledgerPosting.postTransaction(tx, sale());
        if (!isOk(posted)) throw new Error(`post failed: ${JSON.stringify(posted.error)}`);
        const reversed = await ledgerPosting.reverseTransaction(tx, {
          transactionId: posted.value.id,
        });
        return { posted, reversed };
      }),
    );

    expect(outcome.posted.value).toEqual({
      id: outcome.posted.value.id,
      legalEntityId: ledger.legalEntityId,
      year: 2026,
      transactionNumber: 1,
      effectiveDate: day(2026, 3, 15),
      currency: 'EUR',
    });
    expect(isOk(outcome.reversed) && outcome.reversed.value).toMatchObject({
      year: 2026,
      transactionNumber: 2,
      currency: 'EUR',
    });
  });

  it('passes a refusal through unchanged', async () => {
    const r = await as(ACTOR_A, () =>
      withTenantTx(userDb, (tx) =>
        ledgerPosting.postTransaction(tx, twoLegs({ accountId: ledger.rollup })),
      ),
    );
    expect(isErr(r) && r.error.kind).toBe('AccountNotPostable');
  });
});
