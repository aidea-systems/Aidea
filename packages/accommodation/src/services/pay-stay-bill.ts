import {
  type BusinessUnitId,
  type Money,
  type Result,
  type RoomReservationId,
  type TillRegisterId,
  equals,
  err,
  getCurrentTenantContext,
  isOk,
  isPositive,
  isValidUuid,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { IssueDocumentError, IssueDocumentLineInput, ReceiptBuyer } from '@bi/till-api';
import { type BillNumber, invoiceLinesOf } from '../domain/guest-bill.js';
import {
  type ReservationStatus,
  metadataWithLeftUnpaid,
  metadataWithStatusEvent,
} from '../domain/reservation.js';
import type { InvoicePaymentMethod, StayInvoice } from '../domain/stay-invoice.js';
import {
  findStayInvoiceByClientRequestId,
  insertStayInvoice,
  newStayInvoiceId,
} from '../infrastructure/repositories/bill-repository.js';
import {
  findReservationDetails,
  lockBooking,
  lockReservationById,
  writeCheckOut,
  writeReservationMetadata,
} from '../infrastructure/repositories/reservation-repository.js';
import { writeRoomHousekeepingStatus } from '../infrastructure/repositories/room-repository.js';
import { ACCOMMODATION_MODULE_KEY } from '../module.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import type { ReservationNotFoundError } from './change-reservation.js';
import {
  type BillAlreadyInvoicedError,
  type BillNotSetUpError,
  type GuestBillOfStay,
  loadBill,
  unpaidBills,
} from './guest-bill.js';
import { reportGuestsAfterCommit } from './guest-reports.js';
import { roomNeedsCleaning } from './housekeeping-steps.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * Why a bill was not paid. Whichever it is, **nothing was written**:
 * the guest is where they were, no receipt was issued and no number of
 * the register was used.
 *
 *   - `BillNotPayable`: a bill is paid when the stay ends. The
 *     reservation is not in the house and has not checked out.
 *   - `BillAlreadyInvoiced`: that bill has its invoice.
 *   - `NothingToPay`: that bill has nothing on it.
 *   - `BillChanged`: it does not come to `expectedTotal`: a charge
 *     arrived, or one was taken off, since the guest was told.
 *   - `TouristTaxAccountNotSet`: the bill has tourist tax on it and the
 *     venue's settings do not say which account it is owed to.
 *   - `ClientRequestIdAlreadyUsed`: the id belongs to another payment.
 *   - `ReceiptRefused`: the till refused to issue the receipt, for any
 *     reason it refuses a sale for: no valid staff session, a staff
 *     member without an OIB, no open shift on the register, and so on.
 *     `error` is the till's own.
 */
export type PayStayBillError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | BillNotSetUpError
  | { kind: 'BillNotPayable'; id: RoomReservationId; status: ReservationStatus }
  | BillAlreadyInvoicedError
  | { kind: 'NothingToPay'; id: RoomReservationId; bill: BillNumber }
  | { kind: 'BillChanged'; id: RoomReservationId; bill: BillNumber; total: Money }
  | { kind: 'TouristTaxAccountNotSet'; businessUnitId: BusinessUnitId }
  | { kind: 'ClientRequestIdAlreadyUsed'; clientRequestId: string }
  | { kind: 'ReceiptRefused'; error: IssueDocumentError };

/**
 * The stay's bill after the payment, the invoice it made, and whether
 * this request had been answered before. `fiscalizationFault` is set
 * when the attempt to fiscalize could not even be recorded on the
 * receipt, which then stands as pending; the caller logs it.
 */
export type PaidStayBill = GuestBillOfStay & {
  readonly invoice: StayInvoice;
  readonly repeated: boolean;
  readonly fiscalizationFault: { readonly error: unknown } | null;
};

/**
 * Take the payment of one of a stay's bills (docs/modules/
 * accommodation.md, "Paying a bill"; ADR 0025, "Paying at departure").
 * Sole way an invoice comes to exist for a stay.
 *
 * **One transaction, three things or none:** the till issues the
 * receipt for everything on that bill, as another module's document; a
 * guest who is still in the house is checked out, so that the nights
 * on the receipt are the nights stayed; and the invoice is recorded.
 *
 * A payment ends the stay. A bill is paid whole, with one method, and
 * a split stay's second bill is a second payment. Once paid, a bill
 * does not move, unless its invoice is cancelled (`cancelStayInvoice`);
 * it can then be paid again, which is a new invoice.
 *
 * `staffSessionToken` says who takes the payment: the Act wants that
 * person's OIB on the receipt (ADR 0025, "Who issues it"). Never log
 * it.
 *
 * With a `buyer` the invoice is in a company's name: the till issues
 * the receipt with its name, address and OIB, and refuses cash above
 * what one business may pay another (`ReceiptRefused` with
 * `BusinessCashLimitExceeded`). Nothing else about the payment differs.
 * A company that pays later by transfer gets no invoice here (ADR 0025,
 * "A company's invoice paid at the desk").
 *
 * The till is asked before anything of ours is written. Its contract
 * is that a refusal writes nothing, so a refused payment leaves the
 * guest in the house and the bill as it was. What it holds meanwhile,
 * the register's numbering lock, it holds for our few writes after it.
 *
 * Fiscalization runs after the commit and never undoes a payment.
 *
 * Safe to repeat: a request with a `clientRequestId` that paid this
 * bill answers with the same invoice and `repeated: true`.
 *
 * `clientRequestId` must be a UUID; anything else is a programming
 * error and throws. Tenant context required.
 */
export async function payStayBill(
  db: Database,
  deps: AccommodationDeps,
  input: {
    businessUnitId: BusinessUnitId;
    reservationId: RoomReservationId;
    bill: BillNumber;
    paymentMethod: InvoicePaymentMethod;
    tillRegisterId: TillRegisterId;
    staffSessionToken: string;
    clientRequestId: string;
    /**
     * What whoever takes the payment told the guest, in minor units of
     * the bill's currency (ADR 0025, "A payment says what it expects to
     * take"). Compared and never used. Left out, nothing is compared.
     */
    expectedTotal?: bigint;
    /**
     * The company the invoice is to be in the name of (ADR 0025, "A
     * company's invoice paid at the desk"). Left out for a guest's own
     * invoice. Its OIB can be a person's: never log it.
     */
    buyer?: ReceiptBuyer;
  },
): Promise<Result<PaidStayBill, PayStayBillError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('payStayBill: clientRequestId must be a UUID');
  }
  const { businessUnitId, reservationId, clientRequestId } = input;
  type InTx = Omit<PaidStayBill, 'fiscalizationFault'>;

  const outcome = await withTenantTx(db, async (tx): Promise<Result<InTx, PayStayBillError>> => {
    const ctx = getCurrentTenantContext();
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);
    const unit = gate.value;

    // The venue's booking lock, because a payment can end a stay and
    // free a room; then the reservation's row, like every write to a
    // bill. Two payments of one stay happen in turn.
    await lockBooking(tx, businessUnitId);
    const current = await lockReservationById(tx, businessUnitId, reservationId);
    if (current === null) return err({ kind: 'ReservationNotFound', id: reservationId });
    const details = await findReservationDetails(tx, businessUnitId, reservationId);
    if (details === null)
      throw new Error(`reservation ${reservationId} disappeared mid-transaction`);

    const answer = async (invoice: StayInvoice, repeated: boolean) => {
      const after = await afterPayment(tx, deps, unit, reservationId);
      return isOk(after) ? ok({ ...after.value, invoice, repeated }) : err(after.error);
    };

    // Repeat. The answer is the invoice that request made, also if it
    // was cancelled since: the request is not made again by repeating it.
    const existing = await findStayInvoiceByClientRequestId(tx, businessUnitId, clientRequestId);
    if (existing !== null) {
      if (existing.reservationId !== reservationId || existing.bill !== input.bill) {
        return err({ kind: 'ClientRequestIdAlreadyUsed', clientRequestId });
      }
      return answer(existing, true);
    }

    // What is being paid: the bill as it stands when the stay ends.
    const inHouse = current.status === 'in-house';
    if (!inHouse && current.status !== 'checked-out') {
      return err({ kind: 'BillNotPayable', id: reservationId, status: current.status });
    }
    // Two servers' clocks need not agree: a guest never leaves before they came.
    const now = deps.clock();
    const at =
      current.checkedInAt !== null && now.getTime() < current.checkedInAt.getTime()
        ? current.checkedInAt
        : now;
    const loaded = await loadBill(
      tx,
      deps,
      unit,
      details,
      inHouse ? { asCheckedOutOn: localCalendarDateOf(at, unit.timeZone) } : {},
    );
    if (!isOk(loaded)) return err(loaded.error);
    const { stay, lines, settings } = loaded.value;

    const invoiced = stay.invoices.find((invoice) => invoice.bill === input.bill);
    if (invoiced !== undefined) {
      return err({
        kind: 'BillAlreadyInvoiced',
        id: reservationId,
        bill: input.bill,
        receiptId: invoiced.receiptId,
      });
    }
    const part = stay.bill.bills.find((candidate) => candidate.bill === input.bill);
    if (part === undefined || !isPositive(part.total)) {
      return err({ kind: 'NothingToPay', id: reservationId, bill: input.bill });
    }

    if (input.expectedTotal !== undefined && part.total.amount !== input.expectedTotal) {
      return err({ kind: 'BillChanged', id: reservationId, bill: input.bill, total: part.total });
    }

    const receiptLines: IssueDocumentLineInput[] = [];
    for (const line of invoiceLinesOf(lines, input.bill, details.roomTypeName)) {
      if (line.kind === 'sale') {
        receiptLines.push(line);
        continue;
      }
      if (settings.touristTaxAccountId === null) {
        return err({ kind: 'TouristTaxAccountNotSet', businessUnitId });
      }
      receiptLines.push({
        kind: 'pass_through',
        description: line.description,
        quantity: line.quantity,
        unitAmount: line.unitAmount,
        accountId: settings.touristTaxAccountId,
      });
    }

    // The till, before anything of ours is written: a refusal leaves nothing behind.
    const invoiceId = await newStayInvoiceId(tx);
    const issued = await deps.receipts.issueDocumentInTx(tx, {
      businessUnitId,
      staffSessionToken: input.staffSessionToken,
      tillRegisterId: input.tillRegisterId,
      paymentMethod: input.paymentMethod,
      clientRequestId,
      sourceModule: ACCOMMODATION_MODULE_KEY,
      sourceId: invoiceId,
      lines: receiptLines,
      // In the company's name when one was given: the till puts it on
      // the receipt, sends its OIB with it, and refuses cash above what
      // one business may pay another.
      ...(input.buyer === undefined ? {} : { buyer: input.buyer }),
    });
    if (!isOk(issued)) return err({ kind: 'ReceiptRefused', error: issued.error });
    if (issued.value.repeated) {
      // No invoice of ours has this request id, so the receipt is of something else.
      return err({ kind: 'ClientRequestIdAlreadyUsed', clientRequestId });
    }
    if (!equals(issued.value.total, part.total)) {
      // The same lines, split by the same rule: they cannot differ. If
      // they do, nothing of this is kept.
      throw new Error(
        `payStayBill: the receipt of reservation ${reservationId} does not come to its bill`,
      );
    }

    // Ours. The stay ends, if it had not; the invoice is recorded; and
    // the stay is marked while its other bill is still to pay.
    let metadata = current.metadata;
    if (inHouse) {
      metadata = metadataWithStatusEvent(metadata, {
        status: 'checked-out',
        at: at.toISOString(),
        by: ctx.userId,
        note: null,
      });
      await writeCheckOut(tx, reservationId, { at, metadata });
      await writeRoomHousekeepingStatus(tx, current.roomId, 'dirty');
      await roomNeedsCleaning(tx, ctx, { businessUnitId, roomId: current.roomId, reservationId });
    }
    const invoice = await insertStayInvoice(tx, {
      id: invoiceId,
      tenantId: ctx.tenantId,
      businessUnitId,
      reservationId,
      bill: input.bill,
      receiptId: issued.value.receiptId,
      receiptNumber: issued.value.number,
      issuedAt: issued.value.issuedAt,
      total: issued.value.total,
      paymentMethod: input.paymentMethod,
      clientRequestId,
      createdBy: ctx.userId,
    });
    const stillUnpaid = unpaidBills(stay).some((other) => other.bill !== input.bill);
    await writeReservationMetadata(
      tx,
      reservationId,
      metadataWithLeftUnpaid(
        metadata,
        stillUnpaid
          ? { at: at.toISOString(), by: ctx.userId, reason: null, cancelledInvoice: null }
          : null,
      ),
    );
    return answer(invoice, false);
  });
  if (!isOk(outcome)) return err(outcome.error);
  if (outcome.value.repeated) return ok({ ...outcome.value, fiscalizationFault: null });

  const { fault } = await deps.receipts.fiscalizeAfterCommit(
    db,
    businessUnitId,
    outcome.value.invoice.receiptId,
  );
  // A payment of a guest in the house checks them out: their departures are due now (ADR 0027).
  await reportGuestsAfterCommit(db, deps, businessUnitId, input.reservationId);
  return ok({ ...outcome.value, fiscalizationFault: fault });
}

/** The stay's bill as it now is, to answer a payment with. */
async function afterPayment(
  tx: TenantTx,
  deps: AccommodationDeps,
  unit: Parameters<typeof loadBill>[2],
  reservationId: RoomReservationId,
): Promise<Result<GuestBillOfStay, BillNotSetUpError>> {
  const details = await findReservationDetails(tx, unit.id, reservationId);
  if (details === null) throw new Error(`reservation ${reservationId} disappeared mid-transaction`);
  const loaded = await loadBill(tx, deps, unit, details);
  return isOk(loaded) ? ok(loaded.value.stay) : err(loaded.error);
}
