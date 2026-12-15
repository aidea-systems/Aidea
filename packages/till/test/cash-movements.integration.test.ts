import { randomUUID } from 'node:crypto';
import {
  type TillCashMovementId,
  isErr,
  isOk,
  money,
  unsafeTillCashMovementId,
  unsafeTillRegisterId,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  deactivateAccount,
  findTransactionById,
  findTransactionLegsByTransactionId,
  postTransaction,
  summarizeRevenueAndExpenses,
  updateCashRegister,
} from '@bi/financial';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CashMovement,
  type RecordCashMovementInput,
  type ReverseCashMovementInput,
  type TillDeps,
  type TillShift,
  attachTillRegister,
  closeTillShift,
  computeTillShiftTotals,
  findCashMovementById,
  issueReceipt,
  listCashMovements,
  recordCashMovement,
  reverseCashMovement,
  setTillSettings,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { TILL_TENANT_A, cleanupTillTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  OIB_SECOND_WAITER,
  type TestClock,
  UNKNOWN_ID,
  type Venue,
  account,
  asA,
  asB,
  businessUnit,
  cashRegister,
  logIn,
  openShift,
  staffMember,
  testClock,
  tillDeps,
  venue,
} from './helpers/venue.js';

/**
 * Cash put into and taken out of a drawer during a shift, against the
 * real database. The rules under test are docs/modules/till.md,
 * "CashMovement", and ADR 0022, "Cash movements".
 */

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let clock: TestClock;
let deps: TillDeps;
/** A venue with an open shift whose float is 50.00. */
let v: Venue;
let shift: TillShift;

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupTillTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupTillTestData(superuserDb);
  // 11:00 in Zagreb on Tuesday 8 December 2026.
  clock = testClock('2026-12-08T10:00:00.000Z');
  deps = tillDeps(clock);
  v = await venue(userDb, clock);
  if (v.shift === null) throw new Error('fixture: the venue has an open shift');
  shift = v.shift;
});

const inA = <T>(fn: Parameters<typeof withTenantTx<T>>[1]) => asA(() => withTenantTx(userDb, fn));

const eur = (cents: bigint) => money(cents, 'EUR');
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function record(overrides: Partial<RecordCashMovementInput> = {}) {
  return asA(() =>
    recordCashMovement(userDb, deps, {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      tillRegisterId: v.register.id,
      kind: 'to_safe',
      amount: 2000n,
      clientRequestId: randomUUID(),
      ...overrides,
    }),
  );
}

/** Record a movement and insist that it worked. */
async function recorded(overrides: Partial<RecordCashMovementInput> = {}): Promise<CashMovement> {
  const r = await record(overrides);
  if (!isOk(r)) throw new Error(`expected a movement, got ${JSON.stringify(r.error)}`);
  return r.value.movement;
}

const paidOut = (amount = 600n, description = 'window cleaner') =>
  recorded({ kind: 'paid_out', amount, description });

function reverse(
  movementId: TillCashMovementId,
  overrides: Partial<ReverseCashMovementInput> = {},
) {
  return asA(() =>
    reverseCashMovement(userDb, deps, {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      movementId,
      reason: 'typed the wrong amount',
      clientRequestId: randomUUID(),
      ...overrides,
    }),
  );
}

const expectedCash = async (of: TillShift = shift) =>
  (await inA((tx) => computeTillShiftTotals(tx, of))).expectedCash;

function closeShift(countedCash: bigint, note?: string) {
  return asA(() =>
    closeTillShift(userDb, deps, {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      shiftId: shift.id,
      countedCash,
      ...(note === undefined ? {} : { note }),
    }),
  );
}

/** How many rows tenant A has in a table, counted around RLS. */
async function countOf(table: string): Promise<number> {
  const rows = await superuserDb.execute(
    sql.raw(`select count(*)::int as n from app.${table} where tenant_id = '${TILL_TENANT_A}'`),
  );
  return (rows[0] as { n: number }).n;
}

const legsOf = async (movement: CashMovement) =>
  (await inA((tx) => findTransactionLegsByTransactionId(tx, movement.transactionId))).map((l) => [
    l.direction,
    l.accountId,
    l.amount,
    l.cashRegisterId,
  ]);

describe('recording a cash movement', () => {
  it('takes cash to the safe: a record on the shift and a ledger entry between two asset accounts', async () => {
    const movement = await recorded({ kind: 'to_safe', amount: 2000n });

    expect(movement).toMatchObject({
      tenantId: TILL_TENANT_A,
      businessUnitId: v.cafe,
      legalEntityId: v.company,
      tillRegisterId: v.register.id,
      shiftId: shift.id,
      kind: 'to_safe',
      amount: eur(2000n),
      description: null,
      occurredAt: clock.now,
      by: { staffMemberId: v.waiter, name: 'Ana' },
      reversesMovementId: null,
      reversalReason: null,
      reversedByMovementId: null,
    });
    expect(await inA((tx) => findCashMovementById(tx, v.cafe, movement.id))).toEqual(movement);

    const entry = await inA((tx) => findTransactionById(tx, movement.transactionId));
    expect(entry).toMatchObject({
      legalEntityId: v.company,
      effectiveDate: day('2026-12-08'),
      currency: 'EUR',
      sourceKind: 'module_document',
      sourceModule: 'till',
      sourceId: movement.id,
      description: 'Cash taken from the till to the safe',
    });
    expect(await legsOf(movement)).toEqual([
      ['debit', v.accounts.safe, 2000n, null],
      // The drawer's side names the register.
      ['credit', v.accounts.cash, 2000n, v.cashRegisterId],
    ]);
    const legs = await inA((tx) => findTransactionLegsByTransactionId(tx, movement.transactionId));
    expect(legs.map((l) => l.tags)).toEqual([
      {
        'org.unit_id': v.cafe,
        'till.cash_movement_id': movement.id,
        'till.cash_movement_kind': 'to_safe',
      },
      {
        'org.unit_id': v.cafe,
        'till.cash_movement_id': movement.id,
        'till.cash_movement_kind': 'to_safe',
      },
    ]);

    // 50.00 in the drawer, 20.00 taken out.
    expect(await expectedCash()).toEqual(eur(3000n));
  });

  it('brings cash in from the safe, the other way round', async () => {
    const movement = await recorded({ kind: 'from_safe', amount: 1000n, description: 'change' });
    expect(movement).toMatchObject({
      kind: 'from_safe',
      amount: eur(1000n),
      description: 'change',
    });
    expect(await legsOf(movement)).toEqual([
      ['debit', v.accounts.cash, 1000n, v.cashRegisterId],
      ['credit', v.accounts.safe, 1000n, null],
    ]);
    expect(await expectedCash()).toEqual(eur(6000n));
  });

  it('pays out of the drawer, and the owner sees it as the venue’s expense', async () => {
    const movement = await paidOut(600n, 'window cleaner');
    expect(movement).toMatchObject({ kind: 'paid_out', description: 'window cleaner' });
    expect(await legsOf(movement)).toEqual([
      ['debit', v.accounts.paidOut, 600n, null],
      ['credit', v.accounts.cash, 600n, v.cashRegisterId],
    ]);
    const entry = await inA((tx) => findTransactionById(tx, movement.transactionId));
    expect(entry?.description).toBe('Paid out of the till: window cleaner');
    expect(await expectedCash()).toEqual(eur(4400n));

    // Cash to the safe changes nothing in the owner's figures; a payout does.
    await recorded({ kind: 'to_safe', amount: 1000n });
    const rows = await inA((tx) =>
      summarizeRevenueAndExpenses(tx, {
        from: day('2026-12-01'),
        to: day('2026-12-31'),
        granularity: 'day',
        tagKey: 'org.unit_id',
      }),
    );
    expect(rows).toEqual([
      {
        legalEntityId: v.company,
        tagValue: v.cafe,
        period: '2026-12-08',
        revenue: eur(0n),
        expenses: eur(600n),
      },
    ]);
  });

  it('counts in what the shift expects, so that an honest count closes without a note', async () => {
    // 11.30 in cash, 20.00 to the safe, 10.00 of change in, 6.00 paid out.
    const sale = await asA(() =>
      issueReceipt(userDb, deps, {
        businessUnitId: v.cafe,
        staffSessionToken: v.token,
        tillRegisterId: v.register.id,
        paymentMethod: 'cash',
        clientRequestId: randomUUID(),
        lines: [
          { articleId: v.espresso, quantity: 2 },
          { articleId: v.sandwich, quantity: 1 },
          { articleId: v.beer, quantity: 1 },
        ],
      }),
    );
    expect(isOk(sale)).toBe(true);
    await recorded({ kind: 'to_safe', amount: 1500n });
    await recorded({ kind: 'to_safe', amount: 500n });
    await recorded({ kind: 'from_safe', amount: 1000n });
    await paidOut(600n);

    const totals = await inA((tx) => computeTillShiftTotals(tx, shift));
    expect(totals.cashMovements).toEqual([
      { kind: 'to_safe', count: 2, total: eur(2000n) },
      { kind: 'from_safe', count: 1, total: eur(1000n) },
      { kind: 'paid_out', count: 1, total: eur(600n) },
    ]);
    // 50.00 + 11.30 - 20.00 + 10.00 - 6.00
    expect(totals.expectedCash).toEqual(eur(4530n));

    const closed = await closeShift(4530n);
    expect(isOk(closed) && closed.value.shift.closing).toMatchObject({
      expectedCash: eur(4530n),
      countedCash: eur(4530n),
      difference: eur(0n),
      note: null,
    });
  });

  it('is open to anyone logged in, with or without an OIB', async () => {
    const temp = await staffMember(userDb, asA, 'Novi', null, [v.cafe]);
    const token = await logIn(userDb, asA, clock, v.cafe, temp);
    const movement = await recorded({ staffSessionToken: token });
    expect(movement.by).toEqual({ staffMemberId: temp, name: 'Novi' });
  });
});

describe('what a cash movement is refused for', () => {
  it('nobody logged in, a bad amount, a bad or missing description', async () => {
    const garbage = await record({ staffSessionToken: 'not-a-token' });
    expect(isErr(garbage) && garbage.error).toEqual({ kind: 'StaffSessionNotValid' });

    for (const amount of [0n, -100n, 1_000_000_000_01n]) {
      const r = await record({ amount });
      expect(isErr(r) && r.error).toEqual({ kind: 'InvalidCashMovementAmount' });
    }
    for (const description of ['', '   ', ' baker', 'x'.repeat(501)]) {
      const r = await record({ description });
      expect(isErr(r) && r.error, JSON.stringify(description.slice(0, 8))).toEqual({
        kind: 'InvalidCashMovementDescription',
      });
    }
    // A payout says what it was for.
    const unexplained = await record({ kind: 'paid_out', amount: 600n });
    expect(isErr(unexplained) && unexplained.error).toEqual({
      kind: 'CashMovementDescriptionRequired',
      movementKind: 'paid_out',
    });

    await expect(record({ clientRequestId: 'movement-1' })).rejects.toThrow(/clientRequestId/);
    expect(await countOf('till_cash_movements')).toBe(0);
    expect(await countOf('transactions')).toBe(0);
  });

  it('a register that is unknown, cannot take cash, or has no open shift', async () => {
    const unknown = unsafeTillRegisterId(UNKNOWN_ID);
    const missing = await record({ tillRegisterId: unknown });
    expect(isErr(missing) && missing.error).toEqual({
      kind: 'TillRegisterNotFound',
      tillRegisterId: unknown,
    });

    expect(isOk(await closeShift(5000n))).toBe(true);
    const noShift = await record();
    expect(isErr(noShift) && noShift.error).toEqual({
      kind: 'NoOpenShift',
      tillRegisterId: v.register.id,
    });

    expect(
      isOk(
        await asA(() => updateCashRegister(userDb, v.cashRegisterId, { linkedAccountId: null })),
      ),
    ).toBe(true);
    const noAccount = await record();
    expect(isErr(noAccount) && noAccount.error).toMatchObject({
      kind: 'TillRegisterNotUsable',
      reason: 'no_linked_account',
    });
    expect(await countOf('till_cash_movements')).toBe(0);
  });

  it('a kind whose account the till’s settings do not name', async () => {
    const fourOnly = {
      businessUnitId: v.cafe,
      revenueAccountId: v.accounts.revenue,
      vatAccountId: v.accounts.vat,
      consumptionTaxAccountId: v.accounts.consumptionTax,
      cardReceivablesAccountId: v.accounts.cardReceivables,
    };
    // Only the paid-out account is set.
    expect(
      isOk(
        await asA(() =>
          setTillSettings(userDb, deps, { ...fourOnly, paidOutAccountId: v.accounts.paidOut }),
        ),
      ),
    ).toBe(true);
    for (const kind of ['to_safe', 'from_safe'] as const) {
      const r = await record({ kind });
      expect(isErr(r) && r.error).toEqual({
        kind: 'CashMovementAccountNotSet',
        movementKind: kind,
        role: 'safe',
      });
    }
    expect(isOk(await record({ kind: 'paid_out', amount: 100n, description: 'ice' }))).toBe(true);

    // Neither is set: replacing the settings without them clears them.
    expect(isOk(await asA(() => setTillSettings(userDb, deps, fourOnly)))).toBe(true);
    const payout = await record({ kind: 'paid_out', amount: 100n, description: 'ice' });
    expect(isErr(payout) && payout.error).toEqual({
      kind: 'CashMovementAccountNotSet',
      movementKind: 'paid_out',
      role: 'paidOut',
    });

    // A unit whose till has no settings at all.
    const bistro = await businessUnit(userDb, asA, v.company, 'Bistro');
    const waiter = await staffMember(userDb, asA, 'Iva', OIB_SECOND_WAITER, [bistro]);
    const bistroToken = await logIn(userDb, asA, clock, bistro, waiter);
    const notSetUp = await record({ businessUnitId: bistro, staffSessionToken: bistroToken });
    expect(isErr(notSetUp) && notSetUp.error).toEqual({
      kind: 'TillNotSetUp',
      businessUnitId: bistro,
    });
  });

  it('an account of the wrong type, when the settings are saved', async () => {
    const base = {
      businessUnitId: v.cafe,
      revenueAccountId: v.accounts.revenue,
      vatAccountId: v.accounts.vat,
      consumptionTaxAccountId: v.accounts.consumptionTax,
      cardReceivablesAccountId: v.accounts.cardReceivables,
    };
    // A payout parked on an asset account would never reach the owner's figures.
    const neutral = await asA(() =>
      setTillSettings(userDb, deps, { ...base, paidOutAccountId: v.accounts.safe }),
    );
    expect(isErr(neutral) && neutral.error).toEqual({
      kind: 'TillAccountWrongType',
      role: 'paidOut',
      accountId: v.accounts.safe,
      expected: 'expense',
      actual: 'asset',
    });
    // Cash moved to the safe is not a cost.
    const cost = await asA(() =>
      setTillSettings(userDb, deps, { ...base, safeAccountId: v.accounts.paidOut }),
    );
    expect(isErr(cost) && cost.error).toMatchObject({
      kind: 'TillAccountWrongType',
      role: 'safe',
      expected: 'asset',
      actual: 'expense',
    });
    const foreign = await account(userDb, asA, v.company, '1011', 'asset', { isPostable: false });
    const rollup = await asA(() =>
      setTillSettings(userDb, deps, { ...base, safeAccountId: foreign }),
    );
    expect(isErr(rollup) && rollup.error).toMatchObject({
      kind: 'TillAccountNotPostable',
      role: 'safe',
    });
  });

  it('a ledger that refuses the entry, and then nothing is written', async () => {
    expect(isOk(await asA(() => deactivateAccount(userDb, v.accounts.safe)))).toBe(true);
    const r = await record({ kind: 'to_safe' });
    expect(isErr(r) && r.error).toMatchObject({
      kind: 'LedgerRefused',
      error: { kind: 'AccountInactive', accountId: v.accounts.safe },
    });
    expect(await countOf('till_cash_movements')).toBe(0);
    expect(await countOf('transactions')).toBe(0);
    expect(await expectedCash()).toEqual(eur(5000n));
  });
});

describe('a repeated or racing request', () => {
  it('records one movement for one client request id', async () => {
    const input = {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      tillRegisterId: v.register.id,
      kind: 'to_safe' as const,
      amount: 2000n,
      clientRequestId: randomUUID(),
    };
    const first = await asA(() => recordCashMovement(userDb, deps, input));
    const retry = await asA(() => recordCashMovement(userDb, deps, { ...input, amount: 9n }));
    if (!isOk(first) || !isOk(retry)) throw new Error('expected two answers');
    expect([first.value.repeated, retry.value.repeated]).toEqual([false, true]);
    expect(retry.value.movement).toEqual(first.value.movement);

    const [a, b] = await Promise.all([
      asA(() => recordCashMovement(userDb, deps, { ...input, clientRequestId: UNKNOWN_ID })),
      asA(() => recordCashMovement(userDb, deps, { ...input, clientRequestId: UNKNOWN_ID })),
    ]);
    if (!isOk(a) || !isOk(b)) throw new Error('expected two answers');
    expect(a.value.movement.id).toBe(b.value.movement.id);

    expect(await countOf('till_cash_movements')).toBe(2);
    expect(await countOf('transactions')).toBe(2);
    expect(await expectedCash()).toEqual(eur(1000n));
  });

  it('is either in the shift’s count or refused when the shift is closed at the same moment', async () => {
    const before = Array.from({ length: 6 }, () => record({ kind: 'to_safe', amount: 100n }));
    const closing = closeShift(0n, 'closing while cash is moved');
    const after = Array.from({ length: 6 }, () => record({ kind: 'to_safe', amount: 100n }));

    const movements = await Promise.all([...before, ...after]);
    const closed = await closing;
    if (!isOk(closed)) throw new Error('expected the shift to close');

    const through = movements.filter(isOk).length;
    expect(movements.filter(isErr).map((r) => r.error.kind)).toEqual(
      Array.from({ length: 12 - through }, () => 'NoOpenShift'),
    );
    expect(closed.value.shift.closing?.expectedCash).toEqual(eur(5000n - 100n * BigInt(through)));
    expect(await countOf('till_cash_movements')).toBe(through);
  });
});

describe('reversing a cash movement', () => {
  it('writes a second record with the opposite sign, and the shift expects what it did before', async () => {
    const payout = await paidOut(6000n, 'window cleaner'); // 60.00 typed for 6.00
    expect(await expectedCash()).toEqual(eur(-1000n));

    const colleague = await staffMember(userDb, asA, 'Iva', OIB_SECOND_WAITER, [v.cafe]);
    const colleagueToken = await logIn(userDb, asA, clock, v.cafe, colleague);
    clock.now = new Date('2026-12-08T10:05:00.000Z');
    const r = await reverse(payout.id, {
      staffSessionToken: colleagueToken,
      reason: '60.00 typed for 6.00',
    });
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    const reversal = r.value.movement;

    expect(r.value.repeated).toBe(false);
    expect(reversal).toMatchObject({
      shiftId: shift.id,
      kind: 'paid_out',
      amount: eur(-6000n),
      description: 'window cleaner',
      occurredAt: clock.now,
      by: { staffMemberId: colleague, name: 'Iva' },
      reversesMovementId: payout.id,
      reversalReason: '60.00 typed for 6.00',
      reversedByMovementId: null,
    });

    // The first record did not change; reading it says what reversed it.
    const read = await inA((tx) => findCashMovementById(tx, v.cafe, payout.id));
    expect(read).toEqual({ ...payout, reversedByMovementId: reversal.id });

    // In the ledger: the reversal of the payout's entry.
    const entry = await inA((tx) => findTransactionById(tx, reversal.transactionId));
    expect(entry).toMatchObject({
      sourceKind: 'reversal',
      reversesTransactionId: payout.transactionId,
      metadata: { reversal_reason: '60.00 typed for 6.00' },
    });
    expect(await legsOf(reversal)).toEqual([
      ['credit', v.accounts.paidOut, 6000n, null],
      ['debit', v.accounts.cash, 6000n, v.cashRegisterId],
    ]);

    const totals = await inA((tx) => computeTillShiftTotals(tx, shift));
    expect(totals.cashMovements).toContainEqual({ kind: 'paid_out', count: 0, total: eur(0n) });
    expect(totals.expectedCash).toEqual(eur(5000n));

    // And the owner sees no expense from it.
    const rows = await inA((tx) =>
      summarizeRevenueAndExpenses(tx, {
        from: day('2026-12-01'),
        to: day('2026-12-31'),
        granularity: 'day',
        tagKey: 'org.unit_id',
      }),
    );
    expect(rows.map((row) => row.expenses)).toEqual([eur(0n)]);
  });

  it('happens once, never to a reversal, and one of several that arrive together gets through', async () => {
    const movement = await recorded({ amount: 2000n });
    const results = await Promise.all(Array.from({ length: 4 }, () => reverse(movement.id)));
    const done = results.filter(isOk);
    expect(done).toHaveLength(1);
    expect(results.filter(isErr).map((r) => r.error.kind)).toEqual([
      'CashMovementAlreadyReversed',
      'CashMovementAlreadyReversed',
      'CashMovementAlreadyReversed',
    ]);
    const reversal = done[0]?.value.movement;
    if (reversal === undefined) throw new Error('expected a reversal');

    const again = await reverse(movement.id);
    expect(isErr(again) && again.error).toEqual({
      kind: 'CashMovementAlreadyReversed',
      movementId: movement.id,
      reversedByMovementId: reversal.id,
    });
    const ofReversal = await reverse(reversal.id);
    expect(isErr(ofReversal) && ofReversal.error).toEqual({
      kind: 'CannotReverseAReversal',
      movementId: reversal.id,
    });
    expect(await countOf('till_cash_movements')).toBe(2);
    expect(await expectedCash()).toEqual(eur(5000n));
  });

  it('is refused once the shift is closed: the count was made against what was recorded', async () => {
    const movement = await recorded({ amount: 2000n });
    expect(isOk(await closeShift(3000n))).toBe(true);

    const noShift = await reverse(movement.id);
    expect(isErr(noShift) && noShift.error).toEqual({
      kind: 'CashMovementShiftClosed',
      movementId: movement.id,
      shiftId: shift.id,
    });

    // Not in the next shift either.
    clock.now = new Date('2026-12-08T14:00:00.000Z');
    const next = await openShift(userDb, asA, clock, v.cafe, v.register.id, v.token, 3000n);
    const later = await reverse(movement.id);
    expect(isErr(later) && later.error.kind).toBe('CashMovementShiftClosed');
    expect(await expectedCash(next)).toEqual(eur(3000n));
    expect(await countOf('till_cash_movements')).toBe(1);
  });

  it('is refused for a bad reason, an unknown movement, and a reused request id', async () => {
    const movement = await recorded();
    for (const reason of ['', '   ', ' typo', 'x'.repeat(501)]) {
      const r = await reverse(movement.id, { reason });
      expect(isErr(r) && r.error).toEqual({ kind: 'InvalidReversalReason' });
    }
    await expect(reverse(movement.id, { clientRequestId: 'undo-1' })).rejects.toThrow(
      /clientRequestId/,
    );
    const garbage = await reverse(movement.id, { staffSessionToken: 'not-a-token' });
    expect(isErr(garbage) && garbage.error).toEqual({ kind: 'StaffSessionNotValid' });

    const unknown = unsafeTillCashMovementId(UNKNOWN_ID);
    const missing = await reverse(unknown);
    expect(isErr(missing) && missing.error).toEqual({
      kind: 'CashMovementNotFound',
      movementId: unknown,
    });
    const viaOtherTenant = await asB(() =>
      reverseCashMovement(userDb, deps, {
        businessUnitId: v.cafe,
        staffSessionToken: v.token,
        movementId: movement.id,
        reason: 'x',
        clientRequestId: randomUUID(),
      }),
    );
    expect(isErr(viaOtherTenant) && viaOtherTenant.error).toEqual({ kind: 'StaffSessionNotValid' });

    // The id of the movement itself, reused to reverse it.
    const reused = await reverse(movement.id, { clientRequestId: movement.clientRequestId });
    expect(isErr(reused) && reused.error).toEqual({
      kind: 'ClientRequestIdAlreadyUsed',
      movementId: movement.id,
    });

    // A real repeat returns the reversal it made.
    const clientRequestId = randomUUID();
    const first = await reverse(movement.id, { clientRequestId });
    const retry = await reverse(movement.id, { clientRequestId });
    if (!isOk(first) || !isOk(retry)) throw new Error('expected two answers');
    expect([first.value.repeated, retry.value.repeated]).toEqual([false, true]);
    expect(retry.value.movement).toEqual(first.value.movement);
    // And the id of a reversal cannot be reused to record a movement.
    const asMovement = await record({ clientRequestId });
    expect(isErr(asMovement) && asMovement.error).toEqual({
      kind: 'ClientRequestIdAlreadyUsed',
      movementId: first.value.movement.id,
    });
  });
});

describe('who may take cash back', () => {
  it('only a staff member who holds take-back-cash, while anyone may record a movement', async () => {
    const waiter = await staffMember(
      userDb,
      asA,
      'Iva',
      OIB_SECOND_WAITER,
      [v.cafe],
      ['cancel-receipts'],
    );
    const token = await logIn(userDb, asA, clock, v.cafe, waiter);
    const mine = await recorded({ staffSessionToken: token });

    const refused = await reverse(mine.id, { staffSessionToken: token });

    expect(isErr(refused) && refused.error).toEqual({
      kind: 'StaffNotPermitted',
      staffMemberId: waiter,
      permission: 'take-back-cash',
    });
    expect(await countOf('till_cash_movements')).toBe(1);
    // Someone who holds it takes it back.
    expect(isOk(await reverse(mine.id))).toBe(true);
  });
});

describe('listing cash movements', () => {
  it('lists newest first, by shift, register and kind, and marks what was reversed', async () => {
    const toSafe = await recorded({ kind: 'to_safe', amount: 2000n });
    clock.now = new Date('2026-12-08T10:01:00.000Z');
    const payout = await paidOut(600n);
    clock.now = new Date('2026-12-08T10:02:00.000Z');
    const undone = await reverse(payout.id);
    if (!isOk(undone)) throw new Error('expected a reversal');

    const list = (filters: Parameters<typeof listCashMovements>[2], limit = 50) =>
      inA((tx) => listCashMovements(tx, v.cafe, filters, null, limit));

    const all = await list({});
    expect(all.cashMovements.map((m) => [m.id, m.kind, m.amount, m.reversedByMovementId])).toEqual([
      [undone.value.movement.id, 'paid_out', eur(-600n), null],
      [payout.id, 'paid_out', eur(600n), undone.value.movement.id],
      [toSafe.id, 'to_safe', eur(2000n), null],
    ]);
    expect((await list({ kind: 'to_safe' })).cashMovements.map((m) => m.id)).toEqual([toSafe.id]);
    expect((await list({ shiftId: shift.id })).cashMovements).toHaveLength(3);
    expect((await list({ tillRegisterId: v.register.id })).cashMovements).toHaveLength(3);

    const page = await list({}, 2);
    expect(page.cashMovements).toHaveLength(2);
    const rest = await inA((tx) => listCashMovements(tx, v.cafe, {}, page.nextCursor, 2));
    expect(rest.cashMovements.map((m) => m.id)).toEqual([toSafe.id]);
    expect(rest.nextCursor).toBeNull();

    // Another unit of the company, and another tenant, see none of it.
    const restaurant = await businessUnit(userDb, asA, v.company, 'Restoran');
    expect(
      (await inA((tx) => listCashMovements(tx, restaurant, {}, null, 50))).cashMovements,
    ).toEqual([]);
    const theirs = await asB(() =>
      withTenantTx(userDb, (tx) => tx.execute(sql`select 1 from app.till_cash_movements`)),
    );
    expect(theirs.length).toBe(0);
  });
});

describe('till migration 0003: what the database itself refuses', () => {
  /** As the superuser, around grants and RLS: the constraints still stand. */
  const breaks = (statement: string) => superuserDb.execute(sql.raw(statement));

  it('gives the application no way to change or delete a movement', async () => {
    await recorded();
    for (const statement of [
      'update app.till_cash_movements set amount = 1',
      "update app.till_cash_movements set description = 'changed'",
      "update app.till_cash_movements set kind = 'from_safe'",
      'delete from app.till_cash_movements',
    ]) {
      await expect(
        inA((tx) => tx.execute(sql.raw(statement))),
        statement,
      ).rejects.toMatchObject({
        code: '42501',
      });
    }
  });

  it('keeps a movement’s own row consistent', async () => {
    const toSafe = await recorded({ kind: 'to_safe', amount: 2000n });
    const payout = await paidOut(600n);
    const one = `where id = '${toSafe.id}'`;

    // Postgres names the first failing CHECK in the order of their
    // names, so each statement breaks exactly the rule it is about.
    await expect(
      breaks(`update app.till_cash_movements set amount = -amount ${one}`),
    ).rejects.toMatchObject({
      constraint_name: 'till_cash_movements_amount_sign_check',
    });
    await expect(
      breaks(`update app.till_cash_movements set amount = 0 ${one}`),
    ).rejects.toMatchObject({
      constraint_name: 'till_cash_movements_amount_sign_check',
    });
    await expect(
      breaks(`update app.till_cash_movements set description = ' untrimmed ' ${one}`),
    ).rejects.toMatchObject({ constraint_name: 'till_cash_movements_description_check' });
    await expect(
      breaks(`update app.till_cash_movements set kind = 'tip' ${one}`),
    ).rejects.toMatchObject({
      constraint_name: 'till_cash_movements_kind_check',
    });
    // A payout without a description.
    await expect(
      breaks(`update app.till_cash_movements set description = null where id = '${payout.id}'`),
    ).rejects.toMatchObject({ constraint_name: 'till_cash_movements_paid_out_description_check' });
    // A reason on something that reverses nothing.
    await expect(
      breaks(`update app.till_cash_movements set reversal_reason = 'why' ${one}`),
    ).rejects.toMatchObject({ constraint_name: 'till_cash_movements_reversal_consistency_check' });
    // A movement that reverses itself.
    await expect(
      breaks(
        `update app.till_cash_movements set reverses_movement_id = id, reversal_reason = 'why', amount = -amount ${one}`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'till_cash_movements_not_own_reversal_check' });
  });

  it('refuses, when it is inserted, a movement for a closed shift and a reversal that is not one', async () => {
    const toSafe = await recorded({ kind: 'to_safe', amount: 2000n });
    const payout = await paidOut(600n);
    const undone = await reverse(payout.id);
    if (!isOk(undone)) throw new Error('fixture');
    // A ledger entry nothing uses yet.
    const spare = await inA((tx) =>
      postTransaction(tx, {
        legalEntityId: v.company,
        effectiveDate: day('2026-12-08'),
        sourceKind: 'adjustment',
        legs: [
          { accountId: v.accounts.cash, direction: 'debit', amount: eur(100n) },
          { accountId: v.accounts.safe, direction: 'credit', amount: eur(100n) },
        ],
      }),
    );
    if (!isOk(spare)) throw new Error('fixture');

    /** A hand-made copy of the first movement, with some columns given. */
    const forge = (amount: string, reverses: string | null) =>
      superuserDb.execute(sql`
        insert into app.till_cash_movements (
          tenant_id, business_unit_id, legal_entity_id, till_register_id, shift_id, kind,
          currency, amount, description, occurred_at, staff_member_id, staff_name,
          client_request_id, transaction_id, reverses_movement_id, reversal_reason
        )
        select
          tenant_id, business_unit_id, legal_entity_id, till_register_id, shift_id, kind,
          currency, ${amount}::bigint, description, occurred_at, staff_member_id, staff_name,
          gen_random_uuid(), ${spare.value.transaction.id}::uuid, ${reverses}::uuid,
          ${reverses === null ? null : 'forged'}
        from app.till_cash_movements where id = ${toSafe.id}
      `);
    const inconsistent = {
      code: '23000',
      constraint_name: 'till_cash_movements_consistency_check',
    };

    // A "reversal" of 20.00 that takes back only 0.01.
    await expect(forge('-1', toSafe.id)).rejects.toMatchObject({
      ...inconsistent,
      message: expect.stringContaining('is not the opposite of'),
    });
    // A reversal of a reversal.
    await expect(forge('-2000', undone.value.movement.id)).rejects.toMatchObject({
      ...inconsistent,
      message: expect.stringContaining('itself a reversal'),
    });
    // A second reversal of the payout that already has one.
    await expect(
      superuserDb.execute(sql`
        insert into app.till_cash_movements (
          tenant_id, business_unit_id, legal_entity_id, till_register_id, shift_id, kind,
          currency, amount, description, occurred_at, staff_member_id, staff_name,
          client_request_id, transaction_id, reverses_movement_id, reversal_reason
        )
        select
          tenant_id, business_unit_id, legal_entity_id, till_register_id, shift_id, kind,
          currency, -amount, description, occurred_at, staff_member_id, staff_name,
          gen_random_uuid(), ${spare.value.transaction.id}::uuid, id, 'forged'
        from app.till_cash_movements where id = ${payout.id}
      `),
    ).rejects.toMatchObject({ constraint_name: 'till_cash_movements_reverses_unique' });

    // Once the shift is closed, nothing more goes into it.
    expect(isOk(await closeShift(3000n))).toBe(true);
    await expect(forge('500', null)).rejects.toMatchObject({
      ...inconsistent,
      message: expect.stringContaining('which is closed'),
    });
    expect(await countOf('till_cash_movements')).toBe(3);
  });

  it('ties a movement to a shift of its own register', async () => {
    const movement = await recorded();
    const otherCash = await cashRegister(userDb, asA, v.premisesId, '2', v.accounts.cash);
    const other = await asA(() =>
      attachTillRegister(userDb, deps, { businessUnitId: v.cafe, cashRegisterId: otherCash }),
    );
    if (!isOk(other)) throw new Error('fixture');
    const otherShift = await openShift(userDb, asA, clock, v.cafe, other.value.id, v.token);

    await expect(
      breaks(
        `update app.till_cash_movements set shift_id = '${otherShift.id}' where id = '${movement.id}'`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'till_cash_movements_shift_of_register_fk' });
  });

  it('refuses settings whose cash accounts belong to another company', async () => {
    // Around the service, with an account id that exists nowhere in this company.
    await expect(
      breaks(
        `update app.till_settings set safe_account_id = '${UNKNOWN_ID}' where business_unit_id = '${v.cafe}'`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'till_settings_safe_account_in_legal_entity_fk' });
    await expect(
      breaks(
        `update app.till_settings set paid_out_account_id = '${UNKNOWN_ID}' where business_unit_id = '${v.cafe}'`,
      ),
    ).rejects.toMatchObject({
      constraint_name: 'till_settings_paid_out_account_in_legal_entity_fk',
    });
  });
});
