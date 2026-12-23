import { randomUUID } from 'node:crypto';
import {
  type Money,
  type ReceiptId,
  type RoomId,
  type RoomReservationId,
  type StayChargeId,
  isOk,
  money,
  parseOib,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { findTransactionLegsByTransactionId } from '@bi/financial';
import {
  BUSINESS_CASH_LIMIT,
  type FiscalizationPort,
  type FiscalizationRequest,
  type ReceiptBuyer,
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
  addStayGuest,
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
 * Paying a stay's bill: the till issues the invoice, the stay ends and
 * the invoice is recorded, together or not at all
 * (docs/modules/accommodation.md, "Paying a bill" and "Checking out
 * with a bill"; ADR 0025, "Paying at departure"). Against a real
 * database, with the real till behind `ReceiptIssuing`.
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
    buyer?: ReceiptBuyer;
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
      ...(options.buyer === undefined ? {} : { buyer: options.buyer }),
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

describe('paying a stay’s bill', () => {
  it('has the till issue the invoice, ends the stay and records it, in cash', async () => {
    const ana = await inHouse('Ana Anić');
    await charged(ana.id, 'minibar', 1000n);
    // The morning of departure: three nights slept, and tonight is not one of them.
    at('2026-12-13T08:00:00Z');

    const paid = must('payment', await pay(ana.id));

    // Three nights at 118.00, six person-nights of tourist tax at 1.33, a minibar.
    const total = eur(35400n + 798n + 1000n);
    expect(paid.repeated).toBe(false);
    expect(paid.fiscalizationFault).toBeNull();
    expect(paid.invoice).toMatchObject({
      businessUnitId: h.hotel,
      reservationId: ana.id,
      bill: 1,
      receiptNumber: '1/POSL1/1',
      issuedAt: clock.now,
      total,
      paymentMethod: 'cash',
      createdBy: ACC_USER_A,
    });

    // The stay has ended, the room is to be cleaned, and nothing is left to pay.
    expect(paid.reservation.reservation).toMatchObject({
      status: 'checked-out',
      checkedOutAt: clock.now,
    });
    expect(await roomState(h.room101)).toBe('dirty');
    // And has its clean to do, named for the stay that left it.
    const tasks = await inA((tx) =>
      tx.execute(sql`select status, reservation_id from app.housekeeping_tasks`),
    );
    expect(tasks.map((row) => ({ ...row }))).toEqual([
      { status: 'pending', reservation_id: ana.id },
    ]);
    expect(paid.bill.total).toEqual(total);
    expect(paid.invoices).toEqual([paid.invoice]);
    expect(unpaidBills(paid)).toEqual([]);
    expect(await unpaid()).toEqual([]);

    // The invoice is a receipt of the till, issued for this document by whoever took the payment.
    const { receipt, lines } = await receiptOf(paid.invoice.receiptId);
    expect(receipt).toMatchObject({
      kind: 'sale',
      total,
      totalPassThrough: eur(798n),
      paymentMethod: 'cash',
      sourceModule: 'accommodation',
      sourceId: paid.invoice.id,
      operatorName: 'Marta',
      shiftId: desk.shiftId,
      businessDate: day('2026-12-13'),
      fiscalStatus: 'fiscalized',
      fiscalMode: 'simulated',
    });
    expect(
      lines.map((l) => [
        l.articleName,
        l.articleGroupName,
        l.quantity,
        l.unitPrice.amount,
        l.lineTotal.amount,
        l.taxClassId,
        l.passThroughAccountId,
      ]),
    ).toEqual([
      ['Noćenje, Double', 'Smještaj', 3, 11800n, 35400n, classes.accommodation, null],
      ['Turistička pristojba', null, 6, 133n, 798n, null, desk.accounts.touristTax],
      ['A minibar charge', 'Minibar', 1, 1000n, 1000n, classes.drinks, null],
    ]);

    // 354.00 at 13 %: 40.73 of VAT. 10.00 at 25 % and 3 %: 1.95 and 0.23.
    expect(await legsOf(paid.invoice.receiptId)).toEqual([
      ['debit', desk.accounts.cash, 37198n, desk.cashRegisterId],
      ['credit', desk.accounts.revenue, 35400n - 4073n + 1000n - 195n - 23n, null],
      ['credit', desk.accounts.vat, 4073n + 195n, null],
      ['credit', desk.accounts.consumptionTax, 23n, null],
      // Owed on to the tourist board: not the hotel's revenue.
      ['credit', desk.accounts.touristTax, 798n, null],
    ]);
  });

  it('puts on the invoice the tourist tax per person, with a line of zero for each basis of exemption', async () => {
    // Two booked in a double; a third, a child, came along. The tax follows who came.
    const family = await inHouse('Obitelj', { adults: 2 });
    const enter = (givenName: string, dateOfBirth: string, documentNumber: string, extra = {}) =>
      asA(() =>
        addStayGuest(userDb, deps(), {
          businessUnitId: h.hotel,
          reservationId: family.id,
          particulars: {
            givenName,
            surname: 'Horvat',
            sex: 'female',
            dateOfBirth: day(dateOfBirth),
            countryOfBirth: 'HRV',
            cityOfBirth: 'Osijek',
            citizenship: 'HRV',
            countryOfResidence: 'AUT',
            cityOfResidence: 'Wien',
            residenceAddress: null,
            documentType: 'passport',
            documentNumber,
            taxExemption: null,
            ...extra,
          },
        }),
      );
    must('mother', await enter('Ana', '1985-01-01', 'P1'));
    must('father', await enter('Ivo', '1983-01-01', 'P2', { taxExemption: 'work' }));
    must('daughter', await enter('Eva', '2019-06-01', 'P3'));
    at('2026-12-13T08:00:00Z');

    const paid = must('payment', await pay(family.id));

    const { receipt, lines } = await receiptOf(paid.invoice.receiptId);
    // Three nights: one guest pays 1.33 a night, two pay nothing.
    expect(receipt.totalPassThrough).toEqual(eur(399n));
    expect(
      lines
        .filter((l) => l.passThroughAccountId !== null)
        .map((l) => [l.articleName, l.quantity, l.unitPrice.amount, l.lineTotal.amount]),
    ).toEqual([
      ['Turistička pristojba', 3, 133n, 399n],
      ['Turistička pristojba, ne plaća se: boravak zbog obavljanja poslova', 3, 0n, 0n],
      ['Turistička pristojba, ne plaća se: dijete do 12 godina', 3, 0n, 0n],
    ]);
  });

  it('charges a guest who leaves early the nights stayed, by card, and the bill stays so', async () => {
    const ana = await inHouse('Ana Anić');
    // The next morning, two nights before the departure booked.
    at('2026-12-11T08:00:00Z');
    // While she is in the house the bill counts tonight; the payment is of the night slept.
    expect((await stayOf(ana.id)).bill.nights).toBe(2);

    const paid = must('payment', await pay(ana.id, { paymentMethod: 'card' }));
    expect(paid.invoice.total).toEqual(eur(11800n + 266n));
    expect(paid.bill.nights).toBe(1);
    expect(await legsOf(paid.invoice.receiptId)).toEqual([
      ['debit', desk.accounts.cardReceivables, 12066n, null],
      ['credit', desk.accounts.revenue, 11800n - 1358n, null],
      ['credit', desk.accounts.vat, 1358n, null],
      ['credit', desk.accounts.touristTax, 266n, null],
    ]);

    at('2026-12-20T08:00:00Z');
    const later = await stayOf(ana.id);
    expect([later.bill.total, later.invoices.map((i) => i.total)]).toEqual([
      eur(12066n),
      [eur(12066n)],
    ]);
  });

  it('leaves a charge that was taken off, and the line that took it off, out of the invoice', async () => {
    const ana = await inHouse('Ana Anić');
    const wrong = await charged(ana.id, 'minibar', 1000n);
    await charged(ana.id, 'laundry', 1500n);
    must('removal', await remove(ana.id, wrong));
    at('2026-12-11T08:00:00Z');

    const paid = must('payment', await pay(ana.id));
    const { lines } = await receiptOf(paid.invoice.receiptId);
    expect(lines.map((l) => [l.articleName, l.quantity, l.lineTotal.amount])).toEqual([
      ['Noćenje, Double', 1, 11800n],
      ['Turistička pristojba', 2, 266n],
      ['A laundry charge', 1, 1500n],
    ]);
    expect(paid.invoice.total).toEqual(eur(11800n + 266n + 1500n));
  });

  it('is a payment per bill when the stay is split: the first ends the stay, the second settles it', async () => {
    const ana = await inHouse('Ana Anić');
    await charged(ana.id, 'minibar', 1000n);
    at('2026-12-13T08:00:00Z');
    // The company pays the room; the guest pays the tourist tax and the minibar.
    must(
      'split',
      await move(ana.id, ['night:2026-12-10', 'night:2026-12-11', 'night:2026-12-12'], 2),
    );

    const first = must('guest pays', await pay(ana.id, { bill: 1 }));
    expect(first.invoice).toMatchObject({ bill: 1, total: eur(798n + 1000n) });
    expect(first.reservation.reservation.status).toBe('checked-out');
    expect(unpaidBills(first).map((part) => [part.bill, part.total])).toEqual([[2, eur(35400n)]]);
    // All of it is the guest's own money owed on, but for the minibar: no night is on this receipt.
    expect((await receiptOf(first.invoice.receiptId)).lines.map((l) => l.articleName)).toEqual([
      'Turistička pristojba',
      'A minibar charge',
    ]);

    // The stay is among those with something still to invoice, with nothing said: one bill was paid.
    const waiting = await unpaid();
    expect(
      waiting.map((stay) => [
        stay.reservation.reservation.id,
        stay.owed,
        stay.bills,
        stay.left.reason,
        stay.left.by,
      ]),
    ).toEqual([[ana.id, eur(35400n), [2], null, ACC_USER_A]]);

    at('2026-12-15T10:00:00Z');
    const second = must('company pays', await pay(ana.id, { bill: 2, paymentMethod: 'card' }));
    expect(second.invoice).toMatchObject({
      bill: 2,
      total: eur(35400n),
      receiptNumber: '2/POSL1/1',
      paymentMethod: 'card',
    });
    expect(second.invoices.map((i) => [i.bill, i.total])).toEqual([
      [1, eur(1798n)],
      [2, eur(35400n)],
    ]);
    // Paying afterwards does not move the departure.
    expect(second.reservation.reservation.checkedOutAt).toEqual(new Date('2026-12-13T08:00:00Z'));
    expect(await unpaid()).toEqual([]);
    expect(second.reservation.reservation.metadata).not.toHaveProperty('left_unpaid');
  });

  it('is taken once however often the request is sent', async () => {
    const ana = await inHouse('Ana Anić');
    const other = await inHouse('Drugi', { roomId: h.room102 });
    at('2026-12-11T08:00:00Z');
    const clientRequestId = randomUUID();

    const first = must('first', await pay(ana.id, { clientRequestId }));
    // Later, and even with another method: the answer is the payment that was made.
    at('2026-12-11T08:05:00Z');
    const again = must('again', await pay(ana.id, { clientRequestId, paymentMethod: 'card' }));
    expect(again.repeated).toBe(true);
    expect(again.invoice).toEqual(first.invoice);
    expect([await count('receipts'), await count('stay_invoices')]).toEqual([1, 1]);

    // The same id for another stay is not a repeat, and pays nothing.
    expect(await pay(other.id, { clientRequestId })).toEqual({
      kind: 'err',
      error: { kind: 'ClientRequestIdAlreadyUsed', clientRequestId },
    });
    expect((await stayOf(other.id)).reservation.reservation.status).toBe('in-house');

    // Nor is an id the till has seen for a receipt of something else.
    const elsewhere = randomUUID();
    const issuing = createReceiptIssuing(tillDeps(clock));
    const token = await logIn(userDb, clock, h.hotel, desk.receptionist);
    must(
      'another receipt',
      await inA((tx) =>
        issuing.issueDocumentInTx(tx, {
          businessUnitId: h.hotel,
          staffSessionToken: token,
          tillRegisterId: desk.tillRegisterId,
          paymentMethod: 'cash',
          clientRequestId: elsewhere,
          sourceModule: 'accommodation',
          sourceId: randomUUID(),
          lines: [
            {
              kind: 'pass_through',
              description: 'Turistička pristojba',
              quantity: 1,
              unitAmount: eur(133n),
              accountId: desk.accounts.touristTax,
            },
          ],
        }),
      ),
    );
    expect(kindOf(await pay(other.id, { clientRequestId: elsewhere }))).toBe(
      'ClientRequestIdAlreadyUsed',
    );
    expect((await stayOf(other.id)).invoices).toEqual([]);

    // Two taps at once are one payment.
    const twice = randomUUID();
    const both = await Promise.all([
      pay(other.id, { clientRequestId: twice }),
      pay(other.id, { clientRequestId: twice }),
    ]);
    expect(both.map((r) => isOk(r) && r.value.repeated).sort()).toEqual([false, true]);
    expect(await count('stay_invoices')).toBe(2);
  });

  it('stands when the tax authority cannot be reached, with the tourist tax said apart', async () => {
    const seen: FiscalizationRequest[] = [];
    fiscalization = {
      mode: 'simulated',
      async fiscalize(request) {
        seen.push(request);
        return { kind: 'unavailable', zki: null, message: 'The line is down' };
      },
    };
    const ana = await inHouse('Ana Anić');
    at('2026-12-11T08:00:00Z');

    const paid = must('payment', await pay(ana.id));
    expect(paid.fiscalizationFault).toBeNull();
    expect(paid.reservation.reservation.status).toBe('checked-out');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ total: eur(12066n), passThrough: eur(266n) });
    expect((await receiptOf(paid.invoice.receiptId)).receipt.fiscalStatus).toBe('pending');
  });
});

describe('an invoice in a company’s name', () => {
  /** Invented, like the OIB's owner. */
  const company: ReceiptBuyer = {
    name: 'Gradnja Osijek d.o.o.',
    address: 'Vukovarska 12, 31000 Osijek',
    oib: must('OIB', parseOib('12345678903')),
  };

  it('is the same payment, with the company on the receipt and its OIB sent with it', async () => {
    const seen: FiscalizationRequest[] = [];
    const simulated = tillDeps(clock).fiscalization;
    fiscalization = {
      mode: 'simulated',
      async fiscalize(request) {
        seen.push(request);
        return simulated.fiscalize(request);
      },
    };
    const ana = await inHouse('Ana Anić');
    at('2026-12-13T08:00:00Z');

    const paid = must('payment', await pay(ana.id, { paymentMethod: 'card', buyer: company }));

    // Everything a payment does, it does: the stay has ended and nothing is owed.
    expect(paid.reservation.reservation.status).toBe('checked-out');
    expect(unpaidBills(paid)).toEqual([]);
    const { receipt } = await receiptOf(paid.invoice.receiptId);
    expect(receipt.buyer).toEqual(company);
    expect(receipt.total).toEqual(eur(35400n + 798n));
    expect(seen.map((request) => request.recipientOib)).toEqual([company.oib]);

    // The same request sent again is the same invoice, whoever it names.
    const again = must(
      'payment',
      await pay(ana.id, { paymentMethod: 'card', clientRequestId: paid.invoice.clientRequestId }),
    );
    expect(again).toMatchObject({ repeated: true, invoice: { id: paid.invoice.id } });
    expect(await count('receipts')).toBe(1);
  });

  it('is cancelled like any other, by a receipt that names the company too, and paid again as said then', async () => {
    const ana = await inHouse('Ana Anić');
    at('2026-12-13T08:00:00Z');
    const paid = must('payment', await pay(ana.id, { paymentMethod: 'card', buyer: company }));

    const staffSessionToken = await logIn(userDb, clock, h.hotel, desk.receptionist);
    const cancelled = must(
      'cancellation',
      await asA(() =>
        cancelStayInvoice(userDb, deps(), {
          businessUnitId: h.hotel,
          reservationId: ana.id,
          invoiceId: paid.invoice.id,
          reason: 'Račun treba glasiti na gosta',
          staffSessionToken,
          clientRequestId: randomUUID(),
        }),
      ),
    );
    const cancellationId = cancelled.invoice.cancellation?.receiptId;
    if (cancellationId === undefined) throw new Error('the invoice is not cancelled');
    expect((await receiptOf(cancellationId)).receipt).toMatchObject({
      kind: 'cancellation',
      buyer: company,
    });

    // The buyer is said with each payment: the corrected invoice is the guest's own.
    const paidAgain = must('payment', await pay(ana.id, { paymentMethod: 'card' }));
    expect((await receiptOf(paidAgain.invoice.receiptId)).receipt.buyer).toBeNull();
  });

  it('is not paid in cash above what one business may pay another, and nothing is written', async () => {
    const ana = await inHouse('Ana Anić');
    // Three nights and their tourist tax are 361.98; a meeting room takes the bill over 700.00.
    await charged(ana.id, 'other', 40000n);
    at('2026-12-13T08:00:00Z');

    expect(await pay(ana.id, { paymentMethod: 'cash', buyer: company })).toEqual({
      kind: 'err',
      error: {
        kind: 'ReceiptRefused',
        error: {
          kind: 'BusinessCashLimitExceeded',
          limit: BUSINESS_CASH_LIMIT,
          total: eur(35400n + 798n + 40000n),
        },
      },
    });
    await expectNothingWritten(ana.id);

    // By card the same invoice is issued; so it is in cash to the guest in person.
    const byCard = must('payment', await pay(ana.id, { paymentMethod: 'card', buyer: company }));
    expect(byCard.invoice.receiptNumber).toBe('1/POSL1/1');
  });

  it('can be one bill of a split stay: the company’s part in cash under the limit, the guest’s own apart', async () => {
    const ana = await inHouse('Ana Anić');
    const extra = await charged(ana.id, 'other', 40000n);
    must('split', await move(ana.id, [`charge:${extra}`], 2));
    at('2026-12-13T08:00:00Z');

    // Bill A, the room: 361.98 in cash to the company.
    const room = must('payment', await pay(ana.id, { paymentMethod: 'cash', buyer: company }));
    // Bill B, what the guest had beside it: their own, with no buyer.
    const own = must('payment', await pay(ana.id, { bill: 2, paymentMethod: 'cash' }));

    expect((await receiptOf(room.invoice.receiptId)).receipt).toMatchObject({
      buyer: company,
      total: eur(35400n + 798n),
    });
    expect((await receiptOf(own.invoice.receiptId)).receipt).toMatchObject({
      buyer: null,
      total: eur(40000n),
    });
    expect(unpaidBills(own)).toEqual([]);
  });
});

describe('a payment that is refused', () => {
  it('writes nothing when the till refuses: the guest is still in the house', async () => {
    const ana = await inHouse('Ana Anić');
    at('2026-12-11T08:00:00Z');

    // Nobody is logged in under that token.
    expect(await pay(ana.id, { staffSessionToken: 'not-a-session' })).toEqual({
      kind: 'err',
      error: { kind: 'ReceiptRefused', error: { kind: 'StaffSessionNotValid' } },
    });
    await expectNothingWritten(ana.id);

    // The Act wants the OIB of whoever issues the receipt.
    const trainee = await staffMember(userDb, 'Pripravnik', null, [h.hotel]);
    const traineeToken = await logIn(userDb, clock, h.hotel, trainee);
    expect(await pay(ana.id, { staffSessionToken: traineeToken })).toEqual({
      kind: 'err',
      error: {
        kind: 'ReceiptRefused',
        error: { kind: 'StaffMemberHasNoOib', staffMemberId: trainee },
      },
    });
    await expectNothingWritten(ana.id);

    // The reception's drawer was counted out: no receipt without an open shift.
    const token = await logIn(userDb, clock, h.hotel, desk.receptionist);
    must(
      'close the shift',
      await asA(() =>
        closeTillShift(userDb, tillDeps(clock), {
          businessUnitId: h.hotel,
          staffSessionToken: token,
          shiftId: desk.shiftId,
          countedCash: 10000n,
        }),
      ),
    );
    expect(await pay(ana.id)).toEqual({
      kind: 'err',
      error: {
        kind: 'ReceiptRefused',
        error: { kind: 'NoOpenShift', tillRegisterId: desk.tillRegisterId },
      },
    });
    await expectNothingWritten(ana.id);
    expect(await roomState(h.room101)).not.toBe('dirty');
  });

  it('is of a stay that has not begun, of a bill with nothing on it, or of a bill that has its invoice', async () => {
    const waiting = await inHouse('Čeka', { roomId: h.room102, status: 'booked' });
    expect(await pay(waiting.id)).toEqual({
      kind: 'err',
      error: { kind: 'BillNotPayable', id: waiting.id, status: 'booked' },
    });
    expect(kindOf(await pay(UNKNOWN_ID as RoomReservationId))).toBe('ReservationNotFound');

    const ana = await inHouse('Ana Anić');
    at('2026-12-11T08:00:00Z');
    expect(await pay(ana.id, { bill: 2 })).toEqual({
      kind: 'err',
      error: { kind: 'NothingToPay', id: ana.id, bill: 2 },
    });
    await expectNothingWritten(ana.id);

    const paid = must('payment', await pay(ana.id));
    expect(await pay(ana.id)).toEqual({
      kind: 'err',
      error: {
        kind: 'BillAlreadyInvoiced',
        id: ana.id,
        bill: 1,
        receiptId: paid.invoice.receiptId,
      },
    });
    expect(await count('receipts')).toBe(1);
  });

  it('is of a bill with tourist tax on it at a venue that has not said where the tax is owed', async () => {
    const settings = (touristTaxAccountId?: typeof desk.accounts.touristTax) =>
      asA(() =>
        setBillSettings(userDb, deps(), {
          businessUnitId: h.hotel,
          roomTaxClassId: classes.accommodation,
          touristTaxSummer: eur(200n),
          touristTaxWinter: eur(133n),
          ...(touristTaxAccountId === undefined ? {} : { touristTaxAccountId }),
        }),
      );
    must('settings without the account', await settings());
    const ana = await inHouse('Ana Anić');
    at('2026-12-11T08:00:00Z');

    expect(await pay(ana.id)).toEqual({
      kind: 'err',
      error: { kind: 'TouristTaxAccountNotSet', businessUnitId: h.hotel },
    });
    await expectNothingWritten(ana.id);

    // It must be an account something can be owed to.
    expect(await settings(desk.accounts.revenue)).toEqual({
      kind: 'err',
      error: {
        kind: 'TouristTaxAccountNotUsable',
        id: desk.accounts.revenue,
        reason: 'not_a_liability',
      },
    });
    must('settings with the account', await settings(desk.accounts.touristTax));
    expect(kindOf(await pay(ana.id))).toBe('ok');
  });

  it('happens once when two receptionists take the same payment at once', async () => {
    const ana = await inHouse('Ana Anić');
    at('2026-12-11T08:00:00Z');

    const both = await Promise.all([
      pay(ana.id, { paymentMethod: 'cash' }),
      pay(ana.id, { paymentMethod: 'card' }),
    ]);
    expect(both.map(kindOf).sort()).toEqual(['BillAlreadyInvoiced', 'ok']);
    expect([
      await count('receipts'),
      await count('stay_invoices'),
      await count('transactions'),
    ]).toEqual([1, 1, 1]);
  });
});

describe('a bill that has its invoice', () => {
  it('does not move: no charge comes off it and no line goes to or from it', async () => {
    const ana = await inHouse('Ana Anić');
    const minibar = await charged(ana.id, 'minibar', 1000n);
    const laundry = await charged(ana.id, 'laundry', 1500n, 2);
    at('2026-12-11T08:00:00Z');
    const paid = must('payment', await pay(ana.id, { bill: 1 }));
    const invoiced = {
      kind: 'err',
      error: {
        kind: 'BillAlreadyInvoiced',
        id: ana.id,
        bill: 1,
        receiptId: paid.invoice.receiptId,
      },
    };

    expect(await remove(ana.id, minibar)).toEqual(invoiced);
    expect(await move(ana.id, [`charge:${minibar}`], 2)).toEqual(invoiced);
    expect(await move(ana.id, [`charge:${laundry}`], 1)).toEqual(invoiced);
    expect((await stayOf(ana.id)).bill.bills.map((part) => [part.bill, part.total])).toEqual([
      [1, eur(11800n + 266n + 1000n)],
      [2, eur(1500n)],
    ]);

    // The other bill is still open: its charge can come off, and then nothing is owed.
    expect((await unpaid()).map((stay) => [stay.owed, stay.bills])).toEqual([[eur(1500n), [2]]]);
    must('removal', await remove(ana.id, laundry));
    expect(await unpaid()).toEqual([]);
  });
});

describe('checking out with a bill', () => {
  it('is refused while something is to pay, unless a reason is given, and then the stay is not forgotten', async () => {
    const ana = await inHouse('Ana Anić');
    at('2026-12-12T08:00:00Z');

    // Two nights slept by the 12th.
    expect(await leave(ana.id)).toEqual({
      kind: 'err',
      error: { kind: 'BillNotSettled', id: ana.id, owed: eur(2n * (11800n + 266n)) },
    });
    expect((await stayOf(ana.id)).reservation.reservation.status).toBe('in-house');

    const left = must('check-out', await leave(ana.id, 'The company pays by transfer'));
    expect(left.reservation.status).toBe('checked-out');
    const history = left.reservation.metadata.status_history as { status: string; note: string }[];
    expect(history.at(-1)).toMatchObject({
      status: 'checked-out',
      note: 'The company pays by transfer',
    });
    expect(await roomState(h.room101)).toBe('dirty');
    expect([await count('receipts'), await count('stay_invoices')]).toEqual([0, 0]);

    expect(
      (await unpaid()).map((stay) => [
        stay.reservation.reservation.id,
        stay.owed,
        stay.bills,
        stay.left,
      ]),
    ).toEqual([
      [
        ana.id,
        eur(24132n),
        [1],
        {
          at: '2026-12-12T08:00:00.000Z',
          by: ACC_USER_A,
          reason: 'The company pays by transfer',
          cancelledInvoice: null,
        },
      ],
    ]);

    // Paid a week later, at the reception: the stay is settled and off the list.
    at('2026-12-19T10:00:00Z');
    const paid = must('payment', await pay(ana.id, { paymentMethod: 'card' }));
    expect(paid.invoice.total).toEqual(eur(24132n));
    expect((await receiptOf(paid.invoice.receiptId)).receipt.businessDate).toEqual(
      day('2026-12-19'),
    );
    expect(paid.reservation.reservation.checkedOutAt).toEqual(new Date('2026-12-12T08:00:00Z'));
    expect(await unpaid()).toEqual([]);
  });

  it('asks nothing at a venue that keeps no bills', async () => {
    const ana = await inHouse('Ana Anić');
    await superuserDb.execute(
      sql`delete from app.accommodation_bill_settings where business_unit_id = ${h.hotel}`,
    );
    at('2026-12-11T08:00:00Z');
    expect(kindOf(await leave(ana.id))).toBe('ok');
    expect(await unpaid()).toEqual([]);
  });

  it('by payment and without payment at once ends the stay once', async () => {
    const ana = await inHouse('Ana Anić');
    at('2026-12-11T08:00:00Z');

    const [paid, left] = await Promise.all([pay(ana.id), leave(ana.id, 'In a hurry')]);
    // Whichever came first, the payment was taken and the stay ended once.
    expect([kindOf(paid), kindOf(left)]).toEqual(['ok', 'ok']);
    const stay = await stayOf(ana.id);
    expect(stay.invoices).toHaveLength(1);
    expect(
      (stay.reservation.reservation.metadata.status_history as { status: string }[]).filter(
        (event) => event.status === 'checked-out',
      ),
    ).toHaveLength(1);
    expect(await unpaid()).toEqual([]);
  });
});

describe('what the database itself keeps of an invoice', () => {
  const refusal = async (attempt: Promise<unknown>): Promise<string> => {
    try {
      await attempt;
      return 'allowed';
    } catch (e: unknown) {
      const r = e as { constraint_name?: unknown; code?: unknown };
      return typeof r.constraint_name === 'string' ? r.constraint_name : String(r.code);
    }
  };

  it('lets nobody change or delete it, and takes one per bill and per receipt', async () => {
    const ana = await inHouse('Ana Anić');
    at('2026-12-11T08:00:00Z');
    const paid = must('payment', await pay(ana.id));
    const id = paid.invoice.id;

    expect(
      await refusal(
        inA((tx) => tx.execute(sql`update app.stay_invoices set bill = 2 where id = ${id}`)),
      ),
    ).toBe('42501');
    expect(
      await refusal(inA((tx) => tx.execute(sql`delete from app.stay_invoices where id = ${id}`))),
    ).toBe('42501');

    const copy = (reservation: RoomReservationId, bill: number, receipt: ReceiptId) =>
      inA((tx) =>
        tx.execute(sql`
          insert into app.stay_invoices
            (tenant_id, business_unit_id, reservation_id, bill, receipt_id, receipt_number,
             issued_at, total_amount, currency, payment_method, client_request_id, created_by)
          select tenant_id, business_unit_id, ${reservation}, ${bill}, ${receipt}, receipt_number,
                 issued_at, total_amount, currency, payment_method, gen_random_uuid(), created_by
          from app.stay_invoices where id = ${id}`),
      );
    // A receipt of the till that is no invoice's, so that only the bill can be what is wrong.
    const token = await logIn(userDb, clock, h.hotel, desk.receptionist);
    const theirs = must(
      'a spare receipt',
      await inA((tx) =>
        createReceiptIssuing(tillDeps(clock)).issueDocumentInTx(tx, {
          businessUnitId: h.hotel,
          staffSessionToken: token,
          tillRegisterId: desk.tillRegisterId,
          paymentMethod: 'cash',
          clientRequestId: randomUUID(),
          sourceModule: 'accommodation',
          sourceId: randomUUID(),
          lines: [
            {
              kind: 'pass_through',
              description: 'Turistička pristojba',
              quantity: 1,
              unitAmount: eur(133n),
              accountId: desk.accounts.touristTax,
            },
          ],
        }),
      ),
    ).receiptId;
    // A second standing invoice for the bill; the same receipt for another bill; a third bill.
    expect(await refusal(copy(ana.id, 1, theirs))).toBe('stay_invoices_one_standing_per_bill');
    expect(await refusal(copy(ana.id, 2, paid.invoice.receiptId))).toBe(
      'stay_invoices_receipt_unique',
    );
    expect(await refusal(copy(ana.id, 3, theirs))).toBe('stay_invoices_bill_check');
  });

  it('shows another tenant none of it', async () => {
    const ana = await inHouse('Ana Anić');
    at('2026-12-11T08:00:00Z');
    must('payment', await pay(ana.id));

    expect(await count('stay_invoices')).toBe(1);
    const theirs = await asB(() =>
      withTenantTx(userDb, (tx) =>
        tx.execute(sql`select count(*)::int as n from app.stay_invoices`),
      ),
    );
    expect((theirs[0] as { n: number }).n).toBe(0);
    expect(
      await asB(() => withTenantTx(userDb, (tx) => readUnpaidStays(tx, deps(), h.hotel))),
    ).toEqual([]);
  });
});
