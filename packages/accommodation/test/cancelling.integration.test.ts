import { randomUUID } from 'node:crypto';
import {
  type Money,
  type ReceiptId,
  type RoomId,
  type RoomReservationId,
  type StayChargeId,
  type StayInvoiceId,
  isOk,
  money,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { findTransactionLegsByTransactionId } from '@bi/financial';
import {
  type FiscalizationPort,
  type FiscalizationRequest,
  closeTillShift,
  createReceiptIssuing,
  findReceiptById,
} from '@bi/till';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type BillNumber,
  type ChargeDepartment,
  type CreateReservationInput,
  type InvoicePaymentMethod,
  addStayCharge,
  cancelStayInvoice,
  checkInGuest,
  checkOutGuest,
  createReservation,
  moveBillLines,
  payStayBill,
  readGuestBill,
  readUnpaidStays,
  removeStayCharge,
  setBillSettings,
  unpaidBills,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type BillSetup,
  type Hotel,
  type Reception,
  type TestClock,
  UNKNOWN_ID,
  accommodationDeps,
  asA,
  asB,
  billSetup,
  day,
  hotel,
  logIn,
  must,
  reception,
  staffMember,
  testClock,
  tillDeps,
} from './helpers/hotel.js';
import {
  ACC_USER_A,
  cleanupAccommodationTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/**
 * Cancelling an invoice of a stay, and what the bill can do afterwards:
 * the till issues the receipt that takes the invoice back, asked in
 * accommodation's name, and the invoice is marked, together or not at
 * all (docs/modules/accommodation.md, "Cancelling an invoice"; ADR
 * 0025, section of that name). Against a real database, with the real
 * till behind `ReceiptIssuing`.
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let h: Hotel;
let desk: Reception;
let classes: BillSetup;
let fiscalization: FiscalizationPort | undefined;

beforeAll(async () => {
  const clients = getTestDbClients();
  userDb = clients.userDb;
  superuserDb = clients.superuserDb;
  await ensureTestTenants(clients.serviceDb);
});

beforeEach(async () => {
  await cleanupAccommodationTestData(superuserDb);
  // Ten in the morning in Zagreb on Thursday 10 December 2026.
  clock = testClock('2026-12-10T09:00:00Z');
  fiscalization = undefined;
  h = await hotel(userDb, clock);
  desk = await reception(userDb, clock, h);
  classes = await billSetup(userDb, clock, h, desk.accounts.touristTax);
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = () => accommodationDeps(clock, fiscalization);
const eur = (cents: bigint): Money => money(cents, 'EUR');
const at = (iso: string) => {
  clock.now = new Date(iso);
};
const inA = <T>(fn: (tx: TenantTx) => Promise<T>) => asA(() => withTenantTx(userDb, fn));
const kindOf = <E extends { kind: string }>(r: { kind: 'ok' } | { kind: 'err'; error: E }) =>
  r.kind === 'ok' ? 'ok' : r.error.kind;

/** Two adults in a double at 118.00 a night from today to the 13th, unless said otherwise. */
async function inHouse(guestName: string, overrides: Partial<CreateReservationInput> = {}) {
  const made = await asA(() =>
    createReservation(userDb, deps(), {
      businessUnitId: h.hotel,
      clientRequestId: randomUUID(),
      guestName,
      adults: 2,
      roomTypeId: h.double,
      arrival: day('2026-12-10'),
      departure: day('2026-12-13'),
      ratePlanId: h.flexible,
      ...overrides,
    }),
  );
  const { reservation } = must(`reservation for ${guestName}`, made);
  if (overrides.status !== 'booked') {
    must(
      'check-in',
      await asA(() =>
        checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: reservation.id }),
      ),
    );
  }
  return reservation;
}
async function charged(
  reservationId: RoomReservationId,
  department: ChargeDepartment,
  cents: bigint,
  bill: BillNumber = 1,
): Promise<StayChargeId> {
  const done = must(
    'charge',
    await asA(() =>
      addStayCharge(userDb, deps(), {
        businessUnitId: h.hotel,
        reservationId,
        department,
        description: `A ${department} charge`,
        amount: cents,
        clientRequestId: randomUUID(),
        bill,
      }),
    ),
  );
  const line = done.bill.lines.filter((l) => l.kind === 'charge').at(-1);
  if (!line?.chargeId) throw new Error('the charge is not on the bill');
  return line.chargeId;
}
/**
 * Take a payment at the reception. A log-in lasts sixteen hours and
 * most payments here are days after the fixture's, so the receptionist
 * logs in at the moment she takes it, unless a token is given.
 */
const pay = async (
  reservationId: RoomReservationId,
  options: {
    bill?: BillNumber;
    paymentMethod?: InvoicePaymentMethod;
    clientRequestId?: string;
    staffSessionToken?: string;
  } = {},
) => {
  const staffSessionToken =
    options.staffSessionToken ?? (await logIn(userDb, clock, h.hotel, desk.receptionist));
  return asA(() =>
    payStayBill(userDb, deps(), {
      businessUnitId: h.hotel,
      reservationId,
      bill: options.bill ?? 1,
      paymentMethod: options.paymentMethod ?? 'cash',
      tillRegisterId: desk.tillRegisterId,
      staffSessionToken,
      clientRequestId: options.clientRequestId ?? randomUUID(),
    }),
  );
};
const leave = (id: RoomReservationId, unpaidReason?: string) =>
  asA(() =>
    checkOutGuest(userDb, deps(), {
      businessUnitId: h.hotel,
      id,
      ...(unpaidReason === undefined ? {} : { unpaidReason }),
    }),
  );
const move = (reservationId: RoomReservationId, lines: string[], bill: BillNumber) =>
  asA(() => moveBillLines(userDb, deps(), { businessUnitId: h.hotel, reservationId, lines, bill }));
const remove = (reservationId: RoomReservationId, chargeId: StayChargeId) =>
  asA(() =>
    removeStayCharge(userDb, deps(), {
      businessUnitId: h.hotel,
      reservationId,
      chargeId,
      reason: 'Entered twice',
    }),
  );
const stayOf = async (id: RoomReservationId) =>
  must('bill', await inA((tx) => readGuestBill(tx, deps(), h.hotel, id)));
const unpaid = () => inA((tx) => readUnpaidStays(tx, deps(), h.hotel));
const receiptOf = async (id: ReceiptId) => {
  const found = await inA((tx) => findReceiptById(tx, h.hotel, id));
  if (found === null) throw new Error(`receipt ${id} is not there`);
  return found;
};
const legsOf = async (id: ReceiptId) => {
  const { receipt } = await receiptOf(id);
  const legs = await inA((tx) => findTransactionLegsByTransactionId(tx, receipt.transactionId));
  return legs.map((l) => [l.direction, l.accountId, l.amount, l.cashRegisterId]);
};
const count = async (table: string): Promise<number> => {
  const rows = await inA((tx) =>
    tx.execute(sql.raw(`select count(*)::int as n from app.${table}`)),
  );
  return (rows[0] as { n: number }).n;
};
const roomState = async (id: RoomId): Promise<string> => {
  const rows = await inA((tx) =>
    tx.execute(sql`select housekeeping_status from app.rooms where id = ${id}`),
  );
  return (rows[0] as { housekeeping_status: string }).housekeeping_status;
};
/** Nothing of a refused payment is anywhere: no receipt, no invoice, and the guest is in the house. */
async function expectNothingWritten(id: RoomReservationId) {
  expect([
    await count('receipts'),
    await count('stay_invoices'),
    await count('transactions'),
  ]).toEqual([0, 0, 0]);
  const stay = await stayOf(id);
  expect(stay.reservation.reservation.status).toBe('in-house');
  expect(stay.invoices).toEqual([]);
}

/** Cancel an invoice at the reception; the receptionist logs in at that moment unless a token is given. */
const cancel = async (
  reservationId: RoomReservationId,
  invoiceId: StayInvoiceId,
  options: { reason?: string; clientRequestId?: string; staffSessionToken?: string } = {},
) => {
  const staffSessionToken =
    options.staffSessionToken ?? (await logIn(userDb, clock, h.hotel, desk.receptionist));
  return asA(() =>
    cancelStayInvoice(userDb, deps(), {
      businessUnitId: h.hotel,
      reservationId,
      invoiceId,
      reason: options.reason ?? 'Paid by card, rung up as cash',
      staffSessionToken,
      clientRequestId: options.clientRequestId ?? randomUUID(),
    }),
  );
};
/** A guest who stayed the night of the 10th, with a minibar, and paid in cash the next morning. */
async function paidStay(guestName = 'Ana Anić', overrides: Partial<CreateReservationInput> = {}) {
  // Each such guest arrives on the 10th, whatever the test has done since.
  at('2026-12-10T09:00:00Z');
  const reservation = await inHouse(guestName, overrides);
  const minibar = await charged(reservation.id, 'minibar', 1000n);
  at('2026-12-11T08:00:00Z');
  const paid = must('payment', await pay(reservation.id));
  return { id: reservation.id, minibar, invoice: paid.invoice };
}
// One night at 118.00, two adults' tourist tax at 1.33, and the minibar.
const TOTAL = 11800n + 266n + 1000n;

describe('cancelling an invoice', () => {
  it('has the till take the invoice back, marks it, and leaves the stay checked out and unpaid', async () => {
    const stay = await paidStay();
    at('2026-12-11T09:30:00Z');

    const done = must('cancellation', await cancel(stay.id, stay.invoice.id));

    expect(done.repeated).toBe(false);
    expect(done.fiscalizationFault).toBeNull();
    expect(done.invoice).toMatchObject({
      id: stay.invoice.id,
      receiptId: stay.invoice.receiptId,
      receiptNumber: '1/POSL1/1',
      total: eur(TOTAL),
      cancellation: {
        at: clock.now,
        by: ACC_USER_A,
        reason: 'Paid by card, rung up as cash',
        receiptNumber: '2/POSL1/1',
      },
    });

    // The bill is open again; the guest is not back in the house.
    expect(done.reservation.reservation.status).toBe('checked-out');
    expect(done.invoices).toEqual([]);
    expect(done.cancelledInvoices).toEqual([done.invoice]);
    expect(unpaidBills(done).map((part) => [part.bill, part.total])).toEqual([[1, eur(TOTAL)]]);
    expect(
      (await unpaid()).map((entry) => [entry.reservation.reservation.id, entry.owed, entry.left]),
    ).toEqual([
      [
        stay.id,
        eur(TOTAL),
        {
          at: '2026-12-11T09:30:00.000Z',
          by: ACC_USER_A,
          reason: 'Paid by card, rung up as cash',
          cancelledInvoice: '1/POSL1/1',
        },
      ],
    ]);

    // The till's own cancellation: the invoice's lines negated, by whoever cancelled.
    const cancellation = done.invoice.cancellation;
    if (cancellation === null) throw new Error('no cancellation');
    const { receipt, lines } = await receiptOf(cancellation.receiptId);
    expect(receipt).toMatchObject({
      kind: 'cancellation',
      cancelsReceiptId: stay.invoice.receiptId,
      cancellationReason: 'Paid by card, rung up as cash',
      total: eur(-TOTAL),
      totalPassThrough: eur(-266n),
      paymentMethod: 'cash',
      operatorName: 'Marta',
      businessDate: day('2026-12-11'),
      fiscalStatus: 'fiscalized',
      sourceModule: null,
    });
    expect(lines.map((l) => [l.articleName, l.quantity, l.lineTotal.amount])).toEqual([
      ['Noćenje, Double', -1, -11800n],
      ['Turistička pristojba', -2, -266n],
      ['A minibar charge', -1, -1000n],
    ]);
    expect((await receiptOf(stay.invoice.receiptId)).receipt.cancelledByReceiptId).toBe(
      cancellation.receiptId,
    );
    // Every part goes back where it came from, the tourist tax to the account it was owed to.
    expect(await legsOf(cancellation.receiptId)).toEqual([
      ['credit', desk.accounts.cash, TOTAL, desk.cashRegisterId],
      ['debit', desk.accounts.revenue, 11800n - 1358n + 1000n - 195n - 23n, null],
      ['debit', desk.accounts.vat, 1358n + 195n, null],
      ['debit', desk.accounts.consumptionTax, 23n, null],
      ['debit', desk.accounts.touristTax, 266n, null],
    ]);
  });

  it('opens the bill to be corrected and paid again, with a new invoice that can be cancelled in its turn', async () => {
    const stay = await paidStay();
    must(
      'cancellation',
      await cancel(stay.id, stay.invoice.id, { reason: 'Minibar charged wrongly' }),
    );

    // The wrong minibar comes off, and the laundry that was forgotten goes on, after check-out.
    must('removal', await remove(stay.id, stay.minibar));
    const laundry = await charged(stay.id, 'laundry', 1500n);
    at('2026-12-11T10:00:00Z');
    const again = must('second payment', await pay(stay.id, { paymentMethod: 'card' }));

    expect(again.invoice).toMatchObject({
      bill: 1,
      receiptNumber: '3/POSL1/1',
      total: eur(11800n + 266n + 1500n),
      paymentMethod: 'card',
      cancellation: null,
    });
    expect(again.invoice.id).not.toBe(stay.invoice.id);
    expect(again.invoices.map((i) => i.receiptNumber)).toEqual(['3/POSL1/1']);
    expect(again.cancelledInvoices.map((i) => i.receiptNumber)).toEqual(['1/POSL1/1']);
    expect(again.reservation.reservation.metadata).not.toHaveProperty('left_unpaid');
    expect(await unpaid()).toEqual([]);
    expect(
      (await receiptOf(again.invoice.receiptId)).lines.map((l) => [
        l.articleName,
        l.lineTotal.amount,
      ]),
    ).toEqual([
      ['Noćenje, Double', 11800n],
      ['Turistička pristojba', 266n],
      ['A laundry charge', 1500n],
    ]);
    // Paid again, it is closed again.
    expect(kindOf(await remove(stay.id, laundry))).toBe('BillAlreadyInvoiced');

    // And the new invoice can be cancelled like the first.
    const second = must('second cancellation', await cancel(stay.id, again.invoice.id));
    expect(second.invoices).toEqual([]);
    expect(
      second.cancelledInvoices.map((i) => [i.receiptNumber, i.cancellation?.receiptNumber]),
    ).toEqual([
      ['1/POSL1/1', '2/POSL1/1'],
      ['3/POSL1/1', '4/POSL1/1'],
    ]);
  });

  it('happens once however often it is asked', async () => {
    const stay = await paidStay();
    const clientRequestId = randomUUID();

    const first = must('first', await cancel(stay.id, stay.invoice.id, { clientRequestId }));
    at('2026-12-11T08:10:00Z');
    const again = must('again', await cancel(stay.id, stay.invoice.id, { clientRequestId }));
    expect(again.repeated).toBe(true);
    expect(again.invoice).toEqual(first.invoice);
    expect(await count('receipts')).toBe(2);

    // Asked anew, it is cancelled already, and by which receipt.
    expect(await cancel(stay.id, stay.invoice.id)).toEqual({
      kind: 'err',
      error: {
        kind: 'InvoiceAlreadyCancelled',
        id: stay.invoice.id,
        cancellationReceiptNumber: '2/POSL1/1',
      },
    });
    expect(await count('receipts')).toBe(2);
  });

  it('is done once when two receptionists cancel at once', async () => {
    const stay = await paidStay();
    const both = await Promise.all([
      cancel(stay.id, stay.invoice.id, { reason: 'Wrong method' }),
      cancel(stay.id, stay.invoice.id, { reason: 'Wrong guest' }),
    ]);
    expect(both.map(kindOf).sort()).toEqual(['InvoiceAlreadyCancelled', 'ok']);
    expect([await count('receipts'), await count('transactions')]).toEqual([2, 2]);
  });

  it('writes nothing when it is refused: the invoice stands', async () => {
    const stay = await paidStay();
    const other = await paidStay('Drugi', { roomId: h.room102 });
    const standing = async () => {
      const bill = await stayOf(stay.id);
      expect(bill.invoices.map((i) => i.id)).toEqual([stay.invoice.id]);
      expect(bill.cancelledInvoices).toEqual([]);
      expect(await count('receipts')).toBe(2);
      expect(await unpaid()).toEqual([]);
    };

    // An invoice that is not this stay's is not found, whoever's it is.
    expect(await cancel(stay.id, other.invoice.id)).toEqual({
      kind: 'err',
      error: { kind: 'StayInvoiceNotFound', id: other.invoice.id },
    });
    expect(kindOf(await cancel(stay.id, UNKNOWN_ID as StayInvoiceId))).toBe('StayInvoiceNotFound');
    expect(kindOf(await cancel(UNKNOWN_ID as RoomReservationId, stay.invoice.id))).toBe(
      'ReservationNotFound',
    );
    expect(kindOf(await cancel(stay.id, stay.invoice.id, { reason: '' }))).toBe(
      'InvalidCancellationReason',
    );
    expect(kindOf(await cancel(stay.id, stay.invoice.id, { reason: ' padded ' }))).toBe(
      'InvalidCancellationReason',
    );
    expect(kindOf(await cancel(stay.id, stay.invoice.id, { reason: 'x'.repeat(501) }))).toBe(
      'InvalidCancellationReason',
    );
    // A request id that paid something is not a cancellation's.
    expect(
      await cancel(stay.id, stay.invoice.id, { clientRequestId: other.invoice.clientRequestId }),
    ).toEqual({
      kind: 'err',
      error: { kind: 'ClientRequestIdAlreadyUsed', clientRequestId: other.invoice.clientRequestId },
    });

    // The till's own refusals come back as the till's.
    expect(await cancel(stay.id, stay.invoice.id, { staffSessionToken: 'not-a-session' })).toEqual({
      kind: 'err',
      error: { kind: 'CancellationRefused', error: { kind: 'StaffSessionNotValid' } },
    });
    await standing();

    const token = await logIn(userDb, clock, h.hotel, desk.receptionist);
    must(
      'close the shift',
      await asA(() =>
        closeTillShift(userDb, tillDeps(clock), {
          businessUnitId: h.hotel,
          staffSessionToken: token,
          shiftId: desk.shiftId,
          countedCash: 10000n + 2n * TOTAL,
        }),
      ),
    );
    expect(await cancel(stay.id, stay.invoice.id)).toEqual({
      kind: 'err',
      error: {
        kind: 'CancellationRefused',
        error: { kind: 'NoOpenShift', tillRegisterId: desk.tillRegisterId },
      },
    });
    await standing();
  });
});

describe('a charge added after the stay has ended', () => {
  it('goes on a bill that is still open, and the stay is in sight until that bill is paid', async () => {
    const stay = await paidStay();
    at('2026-12-11T13:00:00Z');

    // Bill A has its invoice: what housekeeping found in the minibar goes on Bill B.
    const refused = await asA(() =>
      addStayCharge(userDb, deps(), {
        businessUnitId: h.hotel,
        reservationId: stay.id,
        department: 'minibar',
        description: 'Found after departure',
        amount: 650n,
        clientRequestId: randomUUID(),
      }),
    );
    expect(refused).toEqual({
      kind: 'err',
      error: {
        kind: 'BillAlreadyInvoiced',
        id: stay.id,
        bill: 1,
        receiptId: stay.invoice.receiptId,
      },
    });
    await charged(stay.id, 'minibar', 650n, 2);

    const bill = await stayOf(stay.id);
    expect(bill.bill.lines.find((l) => l.bill === 2)).toMatchObject({
      kind: 'charge',
      date: day('2026-12-11'),
      amount: eur(650n),
    });
    expect(bill.bill.nights).toBe(1);
    expect(
      (await unpaid()).map((entry) => [entry.owed, entry.bills, entry.left.reason, entry.left.at]),
    ).toEqual([[eur(650n), [2], null, '2026-12-11T13:00:00.000Z']]);

    const paid = must('second invoice', await pay(stay.id, { bill: 2, paymentMethod: 'card' }));
    expect(paid.invoices.map((i) => [i.bill, i.total])).toEqual([
      [1, eur(TOTAL)],
      [2, eur(650n)],
    ]);
    expect(await unpaid()).toEqual([]);
  });

  it('is still not for a stay that has not begun or never was', async () => {
    const waiting = await inHouse('Čeka', { roomId: h.room102, status: 'booked' });
    const result = await asA(() =>
      addStayCharge(userDb, deps(), {
        businessUnitId: h.hotel,
        reservationId: waiting.id,
        department: 'minibar',
        description: 'Too early',
        amount: 650n,
        clientRequestId: randomUUID(),
      }),
    );
    expect(kindOf(result)).toBe('ChargeNotAllowed');
  });
});

describe('what the database itself keeps of a cancellation', () => {
  const refusal = async (attempt: Promise<unknown>): Promise<string> => {
    try {
      await attempt;
      return 'allowed';
    } catch (e: unknown) {
      const r = e as { constraint_name?: unknown; code?: unknown };
      return typeof r.constraint_name === 'string' ? r.constraint_name : String(r.code);
    }
  };
  /** Mark an invoice cancelled by hand, naming a receipt. */
  const mark = (invoiceId: StayInvoiceId, receiptId: ReceiptId, reason = 'By hand') =>
    inA((tx) =>
      tx.execute(sql`
        update app.stay_invoices
        set cancelled_at = now(), cancelled_by = ${ACC_USER_A}, cancellation_reason = ${reason},
            cancellation_receipt_id = ${receiptId}, cancellation_receipt_number = '9/POSL1/1',
            cancellation_client_request_id = gen_random_uuid()
        where id = ${invoiceId}`),
    );

  it('takes as a cancellation only the till’s cancellation of that very receipt, whole', async () => {
    const stay = await paidStay();
    const other = await paidStay('Drugi', { roomId: h.room102 });

    // Its own receipt; another invoice's receipt: neither cancels it.
    expect(await refusal(mark(stay.invoice.id, stay.invoice.receiptId))).toBe(
      'stay_invoices_cancellation_receipt_check',
    );
    expect(await refusal(mark(stay.invoice.id, other.invoice.receiptId))).toBe(
      'stay_invoices_cancellation_receipt_check',
    );
    // The cancellation of the other invoice does not cancel this one.
    const theirs = must('cancellation', await cancel(other.id, other.invoice.id)).invoice
      .cancellation;
    if (theirs === null) throw new Error('no cancellation');
    expect(await refusal(mark(stay.invoice.id, theirs.receiptId))).toBe(
      'stay_invoices_cancellation_receipt_check',
    );
    // Part of a cancellation is none; nor is an update that cancels nothing.
    expect(
      await refusal(
        inA((tx) =>
          tx.execute(
            sql`update app.stay_invoices set cancellation_reason = 'Half' where id = ${stay.invoice.id}`,
          ),
        ),
      ),
    ).toBe('stay_invoices_cancelled_immutable');
    // Nothing but the cancellation's columns can be written at all.
    expect(
      await refusal(
        inA((tx) =>
          tx.execute(
            sql`update app.stay_invoices set total_amount = 1 where id = ${stay.invoice.id}`,
          ),
        ),
      ),
    ).toBe('42501');
    expect((await stayOf(stay.id)).invoices).toHaveLength(1);
  });

  it('lets nobody change an invoice that is cancelled, or cancel it again', async () => {
    const stay = await paidStay();
    const done = must('cancellation', await cancel(stay.id, stay.invoice.id));
    const receipt = done.invoice.cancellation?.receiptId;
    if (!receipt) throw new Error('no cancellation');

    expect(await refusal(mark(stay.invoice.id, receipt, 'Another reason'))).toBe(
      'stay_invoices_cancelled_immutable',
    );
    expect(
      await refusal(
        inA((tx) =>
          tx.execute(sql`
            update app.stay_invoices
            set cancelled_at = null, cancelled_by = null, cancellation_reason = null,
                cancellation_receipt_id = null, cancellation_receipt_number = null,
                cancellation_client_request_id = null
            where id = ${stay.invoice.id}`),
        ),
      ),
    ).toBe('stay_invoices_cancelled_immutable');
    expect(
      await refusal(
        inA((tx) => tx.execute(sql`delete from app.stay_invoices where id = ${stay.invoice.id}`)),
      ),
    ).toBe('42501');
    expect((await stayOf(stay.id)).cancelledInvoices[0]?.cancellation?.reason).toBe(
      'Paid by card, rung up as cash',
    );
  });
});
