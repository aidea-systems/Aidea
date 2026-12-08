import { randomUUID } from 'node:crypto';
import {
  type ArticleId,
  type ReceiptId,
  type TillRegisterId,
  isErr,
  isOk,
  money,
  unsafeTillRegisterId,
  unsafeTillShiftId,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { postTransaction, updateCashRegister } from '@bi/financial';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CloseTillShiftInput,
  type IssueReceiptInput,
  type IssuedReceipt,
  type TillDeps,
  type TillShift,
  attachTillRegister,
  cancelReceipt,
  closeTillShift,
  computeTillShiftTotals,
  deactivateTillRegister,
  findOpenTillShift,
  findTillShiftById,
  issueReceipt,
  listReceipts,
  listTillShifts,
  openTillShift,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { TILL_TENANT_A, cleanupTillTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  OIB_SECOND_WAITER,
  type TestClock,
  UNKNOWN_ID,
  VENUE_FLOAT,
  type Venue,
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
 * Till shifts, against the real database: counting a drawer in,
 * selling in the shift, what its receipts add up to, and counting it
 * out. The rules under test are docs/modules/till.md, "TillShift", and
 * ADR 0022, "Shifts".
 */

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let clock: TestClock;
let deps: TillDeps;
/** A venue with everything but an open shift. */
let v: Venue;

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
  v = await venue(userDb, clock, { shift: 'none' });
});

const inA = <T>(fn: Parameters<typeof withTenantTx<T>>[1]) => asA(() => withTenantTx(userDb, fn));

const eur = (cents: bigint) => money(cents, 'EUR');
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/** Open a shift on the venue's register with the fixture float of 50.00. */
const opened = (): Promise<TillShift> =>
  openShift(userDb, asA, clock, v.cafe, v.register.id, v.token, VENUE_FLOAT);

function open(overrides: Partial<Parameters<typeof openTillShift>[2]> = {}) {
  return asA(() =>
    openTillShift(userDb, deps, {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      tillRegisterId: v.register.id,
      openingFloat: VENUE_FLOAT,
      ...overrides,
    }),
  );
}

function close(shift: TillShift, overrides: Partial<CloseTillShiftInput> = {}) {
  return asA(() =>
    closeTillShift(userDb, deps, {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      shiftId: shift.id,
      countedCash: VENUE_FLOAT,
      ...overrides,
    }),
  );
}

type Lines = ReadonlyArray<readonly [ArticleId, number]>;

function sell(lines: Lines, overrides: Partial<IssueReceiptInput> = {}) {
  return asA(() =>
    issueReceipt(userDb, deps, {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      tillRegisterId: v.register.id,
      paymentMethod: 'cash',
      clientRequestId: randomUUID(),
      lines: lines.map(([articleId, quantity]) => ({ articleId, quantity })),
      ...overrides,
    }),
  );
}

async function sold(
  lines: Lines,
  overrides: Partial<IssueReceiptInput> = {},
): Promise<IssuedReceipt> {
  const r = await sell(lines, overrides);
  if (!isOk(r)) throw new Error(`expected a receipt, got ${JSON.stringify(r.error)}`);
  return r.value;
}

function cancel(receiptId: ReceiptId, staffSessionToken: string = v.token) {
  return asA(() =>
    cancelReceipt(userDb, deps, {
      businessUnitId: v.cafe,
      staffSessionToken,
      receiptId,
      reason: 'rung up by mistake',
      clientRequestId: randomUUID(),
    }),
  );
}

async function secondRegister(code = '2'): Promise<TillRegisterId> {
  const cash = await cashRegister(userDb, asA, v.premisesId, code, v.accounts.cash);
  const attached = await asA(() =>
    attachTillRegister(userDb, deps, { businessUnitId: v.cafe, cashRegisterId: cash }),
  );
  if (!isOk(attached)) throw new Error('fixture');
  return attached.value.id;
}

/** How many rows tenant A has in a table, counted around RLS. */
async function countOf(table: string): Promise<number> {
  const rows = await superuserDb.execute(
    sql.raw(`select count(*)::int as n from app.${table} where tenant_id = '${TILL_TENANT_A}'`),
  );
  return (rows[0] as { n: number }).n;
}

describe('opening a shift', () => {
  it('counts the drawer in: who, when and the float', async () => {
    const r = await open();
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;

    expect(r.value).toMatchObject({
      tenantId: TILL_TENANT_A,
      businessUnitId: v.cafe,
      tillRegisterId: v.register.id,
      status: 'open',
      openedAt: clock.now,
      openedBy: { staffMemberId: v.waiter, name: 'Ana' },
      openingFloat: eur(5000n),
      closing: null,
    });
    expect(await inA((tx) => findOpenTillShift(tx, v.register.id))).toEqual(r.value);
    expect(await inA((tx) => findTillShiftById(tx, v.cafe, r.value.id))).toEqual(r.value);
  });

  it('accepts an empty drawer, and someone without an OIB', async () => {
    const temp = await staffMember(userDb, asA, 'Novi', null, [v.cafe]);
    const token = await logIn(userDb, asA, clock, v.cafe, temp);
    const r = await open({ staffSessionToken: token, openingFloat: 0n });
    expect(isOk(r) && r.value).toMatchObject({
      openedBy: { staffMemberId: temp, name: 'Novi' },
      openingFloat: eur(0n),
    });
  });

  it('refuses a second open shift on the same register, and names the first', async () => {
    const first = await opened();
    const again = await open();
    expect(isErr(again) && again.error).toEqual({
      kind: 'TillShiftAlreadyOpen',
      tillRegisterId: v.register.id,
      shiftId: first.id,
    });
    expect(await countOf('till_shifts')).toBe(1);
  });

  it('lets one of several openings that arrive together through', async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => open()));
    expect(results.filter(isOk)).toHaveLength(1);
    expect(results.filter(isErr).map((r) => r.error.kind)).toEqual([
      'TillShiftAlreadyOpen',
      'TillShiftAlreadyOpen',
      'TillShiftAlreadyOpen',
    ]);
    expect(await countOf('till_shifts')).toBe(1);
  });

  it('gives each register its own shift', async () => {
    const first = await opened();
    const other = await secondRegister();
    const second = await open({ tillRegisterId: other, openingFloat: 2000n });
    expect(isOk(second)).toBe(true);
    expect(await inA((tx) => findOpenTillShift(tx, v.register.id))).toMatchObject({ id: first.id });
    expect(await inA((tx) => findOpenTillShift(tx, other))).toMatchObject({
      openingFloat: eur(2000n),
    });
  });

  it('is refused for what a sale would be refused for, at the start of the day', async () => {
    const garbage = await open({ staffSessionToken: 'not-a-token' });
    expect(isErr(garbage) && garbage.error).toEqual({ kind: 'StaffSessionNotValid' });

    for (const openingFloat of [-1n, 1_000_000_000_01n]) {
      const r = await open({ openingFloat });
      expect(isErr(r) && r.error).toEqual({ kind: 'InvalidOpeningFloat' });
    }

    const unknown = unsafeTillRegisterId(UNKNOWN_ID);
    const missing = await open({ tillRegisterId: unknown });
    expect(isErr(missing) && missing.error).toEqual({
      kind: 'TillRegisterNotFound',
      tillRegisterId: unknown,
    });

    // A unit whose till has no ledger accounts yet.
    const bistro = await businessUnit(userDb, asA, v.company, 'Bistro');
    const waiter = await staffMember(userDb, asA, 'Iva', OIB_SECOND_WAITER, [bistro]);
    const bistroToken = await logIn(userDb, asA, clock, bistro, waiter);
    const notSetUp = await open({ businessUnitId: bistro, staffSessionToken: bistroToken });
    expect(isErr(notSetUp) && notSetUp.error).toEqual({
      kind: 'TillNotSetUp',
      businessUnitId: bistro,
    });

    // A register whose cash has nowhere to go in the ledger.
    expect(
      isOk(
        await asA(() => updateCashRegister(userDb, v.cashRegisterId, { linkedAccountId: null })),
      ),
    ).toBe(true);
    const noAccount = await open();
    expect(isErr(noAccount) && noAccount.error).toMatchObject({
      kind: 'TillRegisterNotUsable',
      reason: 'no_linked_account',
    });

    expect(await countOf('till_shifts')).toBe(0);
  });
});

describe('selling in a shift', () => {
  it('refuses a sale and a cancellation while the register has no open shift, and uses no number', async () => {
    const noShift = await sell([[v.espresso, 1]]);
    expect(isErr(noShift) && noShift.error).toEqual({
      kind: 'NoOpenShift',
      tillRegisterId: v.register.id,
    });
    expect(await countOf('receipts')).toBe(0);
    expect(await countOf('transactions')).toBe(0);

    const shift = await opened();
    const sale = await sold([[v.espresso, 1]]);
    expect(sale.receipt).toMatchObject({ number: 1, shiftId: shift.id });

    expect(isOk(await close(shift, { countedCash: 5180n }))).toBe(true);
    const afterClose = await sell([[v.espresso, 1]]);
    expect(isErr(afterClose) && afterClose.error.kind).toBe('NoOpenShift');
    const stornoAfterClose = await cancel(sale.receipt.id);
    expect(isErr(stornoAfterClose) && stornoAfterClose.error).toEqual({
      kind: 'NoOpenShift',
      tillRegisterId: v.register.id,
    });
    expect(await countOf('receipts')).toBe(1);
  });

  it('puts each receipt into the shift that is open when it is issued, a cancellation included', async () => {
    const morning = await opened();
    const sale = await sold([[v.beer, 1]]); // 3.50 in cash
    expect(isOk(await close(morning, { countedCash: 5350n }))).toBe(true);

    // The afternoon shift takes the complaint: the money leaves its drawer.
    clock.now = new Date('2026-12-08T14:00:00.000Z');
    const afternoon = await opened();
    const storno = await cancel(sale.receipt.id);
    if (!isOk(storno)) throw new Error('expected a cancellation');
    expect(storno.value.receipt.shiftId).toBe(afternoon.id);

    const ofMorning = await inA((tx) => computeTillShiftTotals(tx, morning));
    expect(ofMorning).toMatchObject({
      saleCount: 1,
      cancellationCount: 0,
      expectedCash: eur(5350n),
    });
    const ofAfternoon = await inA((tx) => computeTillShiftTotals(tx, afternoon));
    expect(ofAfternoon).toMatchObject({
      saleCount: 0,
      cancellationCount: 1,
      total: eur(-350n),
      expectedCash: eur(4650n),
    });

    const byShift = async (shiftId: TillShift['id']) =>
      (await inA((tx) => listReceipts(tx, v.cafe, { shiftId }, null, 50))).receipts.map(
        (r) => r.id,
      );
    expect(await byShift(morning.id)).toEqual([sale.receipt.id]);
    expect(await byShift(afternoon.id)).toEqual([storno.value.receipt.id]);
  });
});

describe('what a shift adds up to', () => {
  it('counts receipts, splits by payment method, tax rate and person, and says what the drawer should hold', async () => {
    const shift = await opened();
    const colleague = await staffMember(userDb, asA, 'Iva', OIB_SECOND_WAITER, [v.cafe]);
    const colleagueToken = await logIn(userDb, asA, clock, v.cafe, colleague);

    // Ana: 11.30 in cash and 8.40 by card.
    await sold([
      [v.espresso, 2],
      [v.sandwich, 1],
      [v.beer, 1],
    ]);
    await sold([[v.sandwich, 2]], { paymentMethod: 'card' });
    // Iva: a beer for 3.50 in cash, which Ana then cancels.
    const beer = await sold([[v.beer, 1]], { staffSessionToken: colleagueToken });
    expect(isOk(await cancel(beer.receipt.id))).toBe(true);

    const totals = await inA((tx) => computeTillShiftTotals(tx, shift));
    expect(totals).toEqual({
      saleCount: 3,
      cancellationCount: 1,
      // 11.30 + 8.40 + 3.50 - 3.50
      total: eur(1970n),
      totalNet: eur(1669n),
      totalVat: eur(284n),
      totalConsumptionTax: eur(17n),
      byPaymentMethod: [
        { paymentMethod: 'cash', total: eur(1130n) },
        { paymentMethod: 'card', total: eur(840n) },
      ],
      taxes: [
        {
          vatRateBp: 1300,
          consumptionTaxRateBp: 0,
          gross: eur(1260n),
          net: eur(1115n),
          vat: eur(145n),
          consumptionTax: eur(0n),
        },
        {
          vatRateBp: 2500,
          consumptionTaxRateBp: 300,
          gross: eur(710n),
          net: eur(554n),
          vat: eur(139n),
          consumptionTax: eur(17n),
        },
      ],
      byStaffMember: [
        // Two sales and the cancellation of Iva's beer: 11.30 + 8.40 - 3.50.
        {
          staffMemberId: v.waiter,
          name: 'Ana',
          saleCount: 2,
          cancellationCount: 1,
          total: eur(1620n),
        },
        {
          staffMemberId: colleague,
          name: 'Iva',
          saleCount: 1,
          cancellationCount: 0,
          total: eur(350n),
        },
      ],
      cashMovements: [
        { kind: 'to_safe', count: 0, total: eur(0n) },
        { kind: 'from_safe', count: 0, total: eur(0n) },
        { kind: 'paid_out', count: 0, total: eur(0n) },
      ],
      // The float of 50.00 and the cash that stayed: 11.30.
      expectedCash: eur(6130n),
    });
  });

  it('is the float and nothing else for a shift without receipts', async () => {
    const shift = await opened();
    expect(await inA((tx) => computeTillShiftTotals(tx, shift))).toEqual({
      saleCount: 0,
      cancellationCount: 0,
      total: eur(0n),
      totalNet: eur(0n),
      totalVat: eur(0n),
      totalConsumptionTax: eur(0n),
      byPaymentMethod: [
        { paymentMethod: 'cash', total: eur(0n) },
        { paymentMethod: 'card', total: eur(0n) },
      ],
      taxes: [],
      byStaffMember: [],
      cashMovements: [
        { kind: 'to_safe', count: 0, total: eur(0n) },
        { kind: 'from_safe', count: 0, total: eur(0n) },
        { kind: 'paid_out', count: 0, total: eur(0n) },
      ],
      expectedCash: eur(5000n),
    });
  });

  it('keeps the receipts of two registers apart', async () => {
    const shift = await opened();
    const other = await secondRegister();
    const otherShift = await openShift(userDb, asA, clock, v.cafe, other, v.token, 1000n);

    await sold([[v.espresso, 1]]);
    await sold([[v.beer, 2]], { tillRegisterId: other });

    expect(await inA((tx) => computeTillShiftTotals(tx, shift))).toMatchObject({
      saleCount: 1,
      expectedCash: eur(5180n),
    });
    expect(await inA((tx) => computeTillShiftTotals(tx, otherShift))).toMatchObject({
      saleCount: 1,
      expectedCash: eur(1700n),
    });
  });
});

describe('closing a shift', () => {
  it('counts the drawer out, by anyone logged in, and stores what was expected with what was counted', async () => {
    const shift = await opened();
    await sold([[v.espresso, 2]]); // 3.60 in cash
    const colleague = await staffMember(userDb, asA, 'Iva', OIB_SECOND_WAITER, [v.cafe]);
    const colleagueToken = await logIn(userDb, asA, clock, v.cafe, colleague);
    clock.now = new Date('2026-12-08T14:00:00.000Z');

    const r = await close(shift, { staffSessionToken: colleagueToken, countedCash: 5360n });
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;

    expect(r.value.shift).toEqual({
      ...shift,
      status: 'closed',
      closing: {
        at: clock.now,
        by: { staffMemberId: colleague, name: 'Iva' },
        expectedCash: eur(5360n),
        countedCash: eur(5360n),
        difference: eur(0n),
        note: null,
      },
    });
    expect(r.value.totals).toMatchObject({ saleCount: 1, expectedCash: eur(5360n) });

    expect(await inA((tx) => findOpenTillShift(tx, v.register.id))).toBeNull();
    expect(await inA((tx) => findTillShiftById(tx, v.cafe, shift.id))).toEqual(r.value.shift);
    // What it added up to does not move afterwards.
    expect(await inA((tx) => computeTillShiftTotals(tx, r.value.shift))).toEqual(r.value.totals);
  });

  it('asks for a note when the count differs, and then records the difference', async () => {
    const shift = await opened();
    await sold([[v.espresso, 2]]);

    const short = await close(shift, { countedCash: 5300n });
    expect(isErr(short) && short.error).toEqual({
      kind: 'NoteRequiredForDifference',
      shiftId: shift.id,
      expectedCash: eur(5360n),
      countedCash: eur(5300n),
    });
    // Still open: nothing was written.
    expect(await inA((tx) => findOpenTillShift(tx, v.register.id))).toMatchObject({ id: shift.id });

    const explained = await close(shift, { countedCash: 5300n, note: 'paid the baker 0.60' });
    expect(isOk(explained) && explained.value.shift.closing).toMatchObject({
      expectedCash: eur(5360n),
      countedCash: eur(5300n),
      // Counted minus expected: 0.60 is missing.
      difference: eur(-60n),
      note: 'paid the baker 0.60',
    });

    // Too much is a difference too.
    const next = await opened();
    const over = await close(next, { countedCash: 5100n });
    expect(isErr(over) && over.error.kind).toBe('NoteRequiredForDifference');
    const kept = await close(next, { countedCash: 5100n, note: 'a guest left change' });
    expect(isOk(kept) && kept.value.shift.closing?.difference).toEqual(eur(100n));
  });

  it('accepts a note with an exact count', async () => {
    const shift = await opened();
    const r = await close(shift, { note: 'quiet morning' });
    expect(isOk(r) && r.value.shift.closing).toMatchObject({
      difference: eur(0n),
      note: 'quiet morning',
    });
  });

  it('is refused for a bad count or note, an unknown shift, and a shift already closed', async () => {
    const shift = await opened();

    const garbage = await close(shift, { staffSessionToken: 'not-a-token' });
    expect(isErr(garbage) && garbage.error).toEqual({ kind: 'StaffSessionNotValid' });

    for (const countedCash of [-1n, 1_000_000_000_01n]) {
      const r = await close(shift, { countedCash });
      expect(isErr(r) && r.error).toEqual({ kind: 'InvalidCountedCash' });
    }
    for (const note of ['', '   ', ' late', 'x'.repeat(501)]) {
      const r = await close(shift, { note });
      expect(isErr(r) && r.error, JSON.stringify(note.slice(0, 8))).toEqual({
        kind: 'InvalidClosingNote',
      });
    }

    const unknown = unsafeTillShiftId(UNKNOWN_ID);
    const missing = await asA(() =>
      closeTillShift(userDb, deps, {
        businessUnitId: v.cafe,
        staffSessionToken: v.token,
        shiftId: unknown,
        countedCash: 0n,
      }),
    );
    expect(isErr(missing) && missing.error).toEqual({
      kind: 'TillShiftNotFound',
      shiftId: unknown,
    });

    // Through another unit of the same company.
    const restaurant = await businessUnit(userDb, asA, v.company, 'Restoran');
    const cook = await staffMember(userDb, asA, 'Iva', OIB_SECOND_WAITER, [restaurant]);
    const cookToken = await logIn(userDb, asA, clock, restaurant, cook);
    const viaOtherUnit = await close(shift, {
      businessUnitId: restaurant,
      staffSessionToken: cookToken,
    });
    expect(isErr(viaOtherUnit) && viaOtherUnit.error).toEqual({
      kind: 'TillShiftNotFound',
      shiftId: shift.id,
    });

    const done = await close(shift);
    if (!isOk(done)) throw new Error('expected the shift to close');
    const again = await close(shift);
    expect(isErr(again) && again.error).toEqual({
      kind: 'TillShiftAlreadyClosed',
      shiftId: shift.id,
      closedAt: clock.now,
    });
  });

  it('is always possible, also when the register has been taken out of use', async () => {
    const shift = await opened();
    await sold([[v.espresso, 1]]);
    expect(isOk(await asA(() => deactivateTillRegister(userDb, deps, v.cafe, v.register.id)))).toBe(
      true,
    );
    const r = await close(shift, { countedCash: 5180n });
    expect(isOk(r) && r.value.shift.status).toBe('closed');
  });

  it('never ends before its last receipt, whatever the clock says', async () => {
    const shift = await opened();
    clock.now = new Date('2026-12-08T10:05:00.000Z');
    await sold([[v.espresso, 1]]);
    // A server whose clock is behind closes the shift.
    clock.now = new Date('2026-12-08T10:02:00.000Z');
    const r = await close(shift, { countedCash: 5180n });
    expect(isOk(r) && r.value.shift.closing?.at).toEqual(new Date('2026-12-08T10:05:00.000Z'));
  });

  it('cannot cut a sale in two: every receipt is either in the count or refused', async () => {
    const shift = await opened();
    // Started in this order, all at once: eight sales, the close, eight more.
    const before = Array.from({ length: 8 }, () => sell([[v.espresso, 1]]));
    // Closed with a note, whatever the count turns out to be.
    const closing = close(shift, { countedCash: 0n, note: 'closing while selling' });
    const after = Array.from({ length: 8 }, () => sell([[v.espresso, 1]]));

    const sales = await Promise.all([...before, ...after]);
    const closed = await closing;
    if (!isOk(closed)) throw new Error('expected the shift to close');

    const through = sales.filter(isOk).length;
    expect(sales.filter(isErr).map((r) => r.error.kind)).toEqual(
      Array.from({ length: 16 - through }, () => 'NoOpenShift'),
    );

    // The expected amount stored at closing is exactly the receipts that exist.
    expect(closed.value.shift.closing?.expectedCash).toEqual(eur(5000n + 180n * BigInt(through)));
    expect(await countOf('receipts')).toBe(through);
    const rows = await superuserDb.execute(
      sql`select count(*)::int as n from app.receipts where shift_id = ${shift.id}`,
    );
    expect(rows[0]).toEqual({ n: through });
  });
});

describe('reading shifts', () => {
  it('lists a unit’s shifts newest first, in pages, by register and by status', async () => {
    const other = await secondRegister();
    const first = await opened();
    expect(isOk(await close(first))).toBe(true);
    clock.now = new Date('2026-12-08T14:00:00.000Z');
    const second = await opened();
    clock.now = new Date('2026-12-08T15:00:00.000Z');
    const onOther = await openShift(userDb, asA, clock, v.cafe, other, v.token);

    const ids = async (filters: Parameters<typeof listTillShifts>[2]) =>
      (await inA((tx) => listTillShifts(tx, v.cafe, filters, null, 50))).shifts.map((s) => s.id);

    expect(await ids({})).toEqual([onOther.id, second.id, first.id]);
    expect(await ids({ status: 'open' })).toEqual([onOther.id, second.id]);
    expect(await ids({ status: 'closed' })).toEqual([first.id]);
    expect(await ids({ tillRegisterId: v.register.id })).toEqual([second.id, first.id]);

    const page = await inA((tx) => listTillShifts(tx, v.cafe, {}, null, 2));
    expect(page.shifts.map((s) => s.id)).toEqual([onOther.id, second.id]);
    const rest = await inA((tx) => listTillShifts(tx, v.cafe, {}, page.nextCursor, 2));
    expect(rest.shifts.map((s) => s.id)).toEqual([first.id]);
    expect(rest.nextCursor).toBeNull();
  });

  it('shows a unit and a tenant only their own shifts', async () => {
    const shift = await opened();
    const restaurant = await businessUnit(userDb, asA, v.company, 'Restoran');
    expect(await inA((tx) => findTillShiftById(tx, restaurant, shift.id))).toBeNull();
    expect((await inA((tx) => listTillShifts(tx, restaurant, {}, null, 50))).shifts).toEqual([]);

    const theirs = await asB(() =>
      withTenantTx(userDb, (tx) => tx.execute(sql`select 1 from app.till_shifts`)),
    );
    expect(theirs.length).toBe(0);
    const viaService = await asB(() =>
      withTenantTx(userDb, (tx) => findTillShiftById(tx, v.cafe, shift.id)),
    );
    expect(viaService).toBeNull();
  });
});

describe('till migration 0002: what the database itself refuses', () => {
  /** As the superuser, around grants and RLS: the constraints still stand. */
  const breaks = (statement: string) => superuserDb.execute(sql.raw(statement));

  it('lets the application close a shift once and change nothing else about it', async () => {
    const shift = await opened();
    const denied = { code: '42501' };

    // The float and who opened it are not the application's to rewrite.
    for (const assignment of [
      'opening_float = 1',
      'opened_at = now()',
      "opened_by_name = 'Somebody else'",
      "currency = 'USD'",
    ]) {
      await expect(
        inA((tx) => tx.execute(sql.raw(`update app.till_shifts set ${assignment}`))),
        assignment,
      ).rejects.toMatchObject(denied);
    }
    await expect(inA((tx) => tx.execute(sql`delete from app.till_shifts`))).rejects.toMatchObject(
      denied,
    );

    // Once closed, not even the closing columns: the count is what was counted.
    expect(isOk(await close(shift))).toBe(true);
    const closedForGood = { code: '23000', constraint_name: 'till_shifts_closed_immutable' };
    await expect(
      inA((tx) =>
        tx.execute(sql`update app.till_shifts set counted_cash = 1, closing_note = 'oops'`),
      ),
    ).rejects.toMatchObject(closedForGood);
    // Not by anyone else either: reopening it.
    await expect(
      breaks(
        `update app.till_shifts set closed_at = null, closed_by_staff_member_id = null, closed_by_name = null, expected_cash = null, counted_cash = null where id = '${shift.id}'`,
      ),
    ).rejects.toMatchObject(closedForGood);

    const read = await inA((tx) => findTillShiftById(tx, v.cafe, shift.id));
    expect(read?.closing).toMatchObject({ countedCash: eur(5000n), note: null });
  });

  it('keeps a shift’s own row consistent', async () => {
    const shift = await opened();
    const one = `where id = '${shift.id}'`;
    const closing = `closed_at = now(), closed_by_staff_member_id = '${v.waiter}', closed_by_name = 'Ana'`;

    // Half closed.
    await expect(
      breaks(`update app.till_shifts set closed_at = now() ${one}`),
    ).rejects.toMatchObject({
      constraint_name: 'till_shifts_closing_consistency_check',
    });
    // A note on an open shift.
    await expect(
      breaks(`update app.till_shifts set closing_note = 'early' ${one}`),
    ).rejects.toMatchObject({
      constraint_name: 'till_shifts_closing_consistency_check',
    });
    // Closed before it was opened.
    await expect(
      breaks(
        `update app.till_shifts set closed_at = opened_at - interval '1 second', closed_by_staff_member_id = '${v.waiter}', closed_by_name = 'Ana', expected_cash = 1, counted_cash = 1 ${one}`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'till_shifts_closed_after_opened_check' });
    // A count that differs, with no note.
    await expect(
      breaks(
        `update app.till_shifts set ${closing}, expected_cash = 100, counted_cash = 90 ${one}`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'till_shifts_note_for_difference_check' });
    // A negative count.
    await expect(
      breaks(`update app.till_shifts set ${closing}, expected_cash = -1, counted_cash = -1 ${one}`),
    ).rejects.toMatchObject({ constraint_name: 'till_shifts_counted_cash_check' });
    // An untrimmed note.
    await expect(
      breaks(
        `update app.till_shifts set ${closing}, expected_cash = 1, counted_cash = 1, closing_note = ' x ' ${one}`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'till_shifts_closing_note_check' });

    // A second open shift on the register, and a negative float.
    const copy = (float: string) =>
      breaks(`
        insert into app.till_shifts (
          tenant_id, business_unit_id, till_register_id, currency, opened_at,
          opened_by_staff_member_id, opened_by_name, opening_float
        )
        select tenant_id, business_unit_id, till_register_id, currency, opened_at,
          opened_by_staff_member_id, opened_by_name, ${float}
        from app.till_shifts ${one}
      `);
    await expect(copy('opening_float')).rejects.toMatchObject({
      constraint_name: 'till_shifts_one_open_per_register',
    });
    await expect(copy('-1')).rejects.toMatchObject({
      constraint_name: 'till_shifts_opening_float_check',
    });
  });

  it('ties a receipt to a shift of its own register, and refuses a receipt for a closed shift', async () => {
    const shift = await opened();
    const sale = await sold([[v.espresso, 1]]);
    const other = await secondRegister();
    const otherShift = await openShift(userDb, asA, clock, v.cafe, other, v.token);

    // A receipt moved into the shift of another register.
    await expect(
      breaks(
        `update app.receipts set shift_id = '${otherShift.id}' where id = '${sale.receipt.id}'`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'receipts_shift_of_register_fk' });

    // A receipt written by hand into a shift that is closed. It needs a
    // ledger entry no receipt uses yet.
    expect(isOk(await close(shift, { countedCash: 5180n }))).toBe(true);
    const spare = await inA((tx) =>
      postTransaction(tx, {
        legalEntityId: v.company,
        effectiveDate: day('2026-12-08'),
        sourceKind: 'adjustment',
        legs: [
          { accountId: v.accounts.cash, direction: 'debit', amount: eur(100n) },
          { accountId: v.accounts.revenue, direction: 'credit', amount: eur(100n) },
        ],
      }),
    );
    if (!isOk(spare)) throw new Error('fixture');

    await expect(
      superuserDb.execute(sql`
        insert into app.receipts (
          tenant_id, business_unit_id, legal_entity_id, till_register_id, cash_register_id,
          premises_code, register_code, number_year, number, issued_at, business_date,
          staff_member_id, operator_name, operator_oib, payment_method, currency, total,
          total_net, total_vat, total_consumption_tax, client_request_id, transaction_id,
          kind, shift_id, fiscal_mode
        )
        select
          tenant_id, business_unit_id, legal_entity_id, till_register_id, cash_register_id,
          premises_code, register_code, number_year, 900, issued_at, business_date,
          staff_member_id, operator_name, operator_oib, payment_method, currency, total,
          total_net, total_vat, total_consumption_tax, gen_random_uuid(),
          ${spare.value.transaction.id}::uuid, kind, shift_id, fiscal_mode
        from app.receipts where id = ${sale.receipt.id}
      `),
    ).rejects.toMatchObject({
      code: '23000',
      constraint_name: 'receipts_shift_open_check',
      message: expect.stringContaining('which is closed'),
    });
    expect(await countOf('receipts')).toBe(1);
  });
});
