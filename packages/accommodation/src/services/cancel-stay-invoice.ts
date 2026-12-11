import {
  type BusinessUnitId,
  type Result,
  type RoomReservationId,
  type StayInvoiceId,
  err,
  getCurrentTenantContext,
  isOk,
  isValidUuid,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { CancelReceiptError } from '@bi/till-api';
import { metadataWithLeftUnpaid } from '../domain/reservation.js';
import {
  INVOICE_CANCELLATION_REASON_MAX_LENGTH,
  type StayInvoice,
} from '../domain/stay-invoice.js';
import {
  findStayInvoiceById,
  markStayInvoiceCancelled,
} from '../infrastructure/repositories/bill-repository.js';
import {
  findReservationDetails,
  lockReservationById,
  writeReservationMetadata,
} from '../infrastructure/repositories/reservation-repository.js';
import { ACCOMMODATION_MODULE_KEY } from '../module.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import type { ReservationNotFoundError } from './change-reservation.js';
import { type BillNotSetUpError, type GuestBillOfStay, loadBill } from './guest-bill.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * Why an invoice was not cancelled. Whichever it is, **nothing was
 * written**: the invoice stands, no receipt was issued and no number of
 * the register was used.
 *
 *   - `StayInvoiceNotFound`: no such invoice of this reservation.
 *   - `InvoiceAlreadyCancelled`: it was cancelled before, by the
 *     receipt named.
 *   - `InvalidCancellationReason`: the reason is empty, padded or too
 *     long.
 *   - `ClientRequestIdAlreadyUsed`: the id belongs to something else.
 *   - `CancellationRefused`: the till refused to issue the
 *     cancellation, for any reason it refuses one for: no valid staff
 *     session, a staff member without an OIB, no open shift on the
 *     register that issued the invoice, and so on. `error` is the
 *     till's own.
 */
export type CancelStayInvoiceError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | BillNotSetUpError
  | { kind: 'StayInvoiceNotFound'; id: StayInvoiceId }
  | { kind: 'InvoiceAlreadyCancelled'; id: StayInvoiceId; cancellationReceiptNumber: string }
  | { kind: 'InvalidCancellationReason' }
  | { kind: 'ClientRequestIdAlreadyUsed'; clientRequestId: string }
  | { kind: 'CancellationRefused'; error: CancelReceiptError };

/**
 * The stay's bill after the cancellation, the invoice as it now is,
 * and whether this request had been answered before.
 * `fiscalizationFault` is set when the attempt to fiscalize the
 * cancellation could not even be recorded on it; the caller logs it.
 */
export type CancelledStayInvoice = GuestBillOfStay & {
  readonly invoice: StayInvoice;
  readonly repeated: boolean;
  readonly fiscalizationFault: { readonly error: unknown } | null;
};

/**
 * Cancel an invoice of a stay (docs/modules/accommodation.md,
 * "Cancelling an invoice"; ADR 0025, section of that name). Sole way an
 * invoice stops standing.
 *
 * **The invoice itself is a receipt of the till and is never edited.**
 * The till issues the receipt that takes it back, by its own rules: on
 * the register that issued the invoice, in the shift open there now,
 * with the name and OIB of whoever cancels, and with the sale's ledger
 * entry reversed on the day of the cancellation. This module asks for
 * it in its own name, which is the only way the till cancels a receipt
 * issued for a guest's bill, and records beside it that the invoice no
 * longer stands.
 *
 * **One transaction, both or neither**, the till asked first: a refusal
 * writes nothing. Fiscalization follows the commit and never undoes a
 * cancellation.
 *
 * What it leaves: the bill has no standing invoice, so a charge can be
 * taken off or added, lines can be moved, and it can be paid again,
 * which is a new invoice. **The stay stays checked out**, and is listed
 * as unpaid with the reason until that happens. No money is moved here:
 * cash goes back out of the drawer by hand, a card on its terminal.
 *
 * `reason` is 1 to `INVOICE_CANCELLATION_REASON_MAX_LENGTH` characters,
 * already trimmed. `staffSessionToken` says who cancels; never log it.
 *
 * Safe to repeat: a request with the `clientRequestId` that cancelled
 * this invoice answers with it and `repeated: true`.
 *
 * `clientRequestId` must be a UUID; anything else is a programming
 * error and throws. Tenant context required.
 */
export async function cancelStayInvoice(
  db: Database,
  deps: AccommodationDeps,
  input: {
    businessUnitId: BusinessUnitId;
    reservationId: RoomReservationId;
    invoiceId: StayInvoiceId;
    reason: string;
    staffSessionToken: string;
    clientRequestId: string;
  },
): Promise<Result<CancelledStayInvoice, CancelStayInvoiceError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('cancelStayInvoice: clientRequestId must be a UUID');
  }
  const { businessUnitId, reservationId, invoiceId, reason, clientRequestId } = input;
  if (
    reason.length === 0 ||
    reason.length > INVOICE_CANCELLATION_REASON_MAX_LENGTH ||
    reason !== reason.trim()
  ) {
    return err({ kind: 'InvalidCancellationReason' });
  }
  type InTx = Omit<CancelledStayInvoice, 'fiscalizationFault'>;

  const outcome = await withTenantTx(
    db,
    async (tx): Promise<Result<InTx, CancelStayInvoiceError>> => {
      const ctx = getCurrentTenantContext();
      const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
      if (!isOk(gate)) return err(gate.error);
      const unit = gate.value;

      // The reservation's row, like every write to a bill: a payment, a
      // charge and a second cancellation of this stay wait for this one.
      const reservation = await lockReservationById(tx, businessUnitId, reservationId);
      if (reservation === null) return err({ kind: 'ReservationNotFound', id: reservationId });
      const invoice = await findStayInvoiceById(tx, businessUnitId, reservationId, invoiceId);
      if (invoice === null) return err({ kind: 'StayInvoiceNotFound', id: invoiceId });

      const answer = async (cancelled: StayInvoice, repeated: boolean) => {
        const after = await billAfter(tx, deps, unit, reservationId);
        return isOk(after)
          ? ok({ ...after.value, invoice: cancelled, repeated })
          : err(after.error);
      };

      if (invoice.cancellation !== null) {
        if (invoice.cancellation.clientRequestId === clientRequestId) return answer(invoice, true);
        return err({
          kind: 'InvoiceAlreadyCancelled',
          id: invoiceId,
          cancellationReceiptNumber: invoice.cancellation.receiptNumber,
        });
      }

      // The till, before anything of ours is written: a refusal leaves nothing behind.
      const cancelled = await deps.receipts.cancelDocumentInTx(tx, {
        businessUnitId,
        staffSessionToken: input.staffSessionToken,
        sourceModule: ACCOMMODATION_MODULE_KEY,
        receiptId: invoice.receiptId,
        reason,
        clientRequestId,
      });
      if (!isOk(cancelled)) {
        return cancelled.error.kind === 'ClientRequestIdAlreadyUsed'
          ? err({ kind: 'ClientRequestIdAlreadyUsed', clientRequestId })
          : err({ kind: 'CancellationRefused', error: cancelled.error });
      }
      if (cancelled.value.repeated) {
        // The till has a cancellation of this receipt under this request,
        // and our invoice stands: the two were written apart, which one
        // transaction rules out.
        throw new Error(
          `cancelStayInvoice: invoice ${invoiceId} stands, and the till says its receipt is cancelled`,
        );
      }

      // Ours: the invoice no longer stands, and the stay is in sight
      // until its bill is paid again or has nothing on it.
      const marked = await markStayInvoiceCancelled(tx, invoiceId, {
        at: cancelled.value.issuedAt,
        by: ctx.userId,
        reason,
        receiptId: cancelled.value.receiptId,
        receiptNumber: cancelled.value.number,
        clientRequestId,
      });
      await writeReservationMetadata(
        tx,
        reservationId,
        metadataWithLeftUnpaid(reservation.metadata, {
          at: cancelled.value.issuedAt.toISOString(),
          by: ctx.userId,
          reason,
          cancelledInvoice: invoice.receiptNumber,
        }),
      );
      return answer(marked, false);
    },
  );
  if (!isOk(outcome)) return err(outcome.error);
  const { cancellation } = outcome.value.invoice;
  if (outcome.value.repeated || cancellation === null) {
    return ok({ ...outcome.value, fiscalizationFault: null });
  }

  const { fault } = await deps.receipts.fiscalizeAfterCommit(
    db,
    businessUnitId,
    cancellation.receiptId,
  );
  return ok({ ...outcome.value, fiscalizationFault: fault });
}

/** The stay's bill as it now is, to answer a cancellation with. */
async function billAfter(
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
