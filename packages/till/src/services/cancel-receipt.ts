import {
  type BusinessUnitId,
  type PeriodId,
  type ReceiptId,
  type Result,
  err,
  getCurrentTenantContext,
  isOk,
  isValidUuid,
  negate,
  ok,
} from '@bi/core';
import type { Database, TenantTx } from '@bi/db';
import type { ReverseTransactionError } from '@bi/financial-api';
import { CANCELLATION_REASON_MAX_LENGTH, type ReceiptWithDetails } from '../domain/receipt.js';
import {
  findReceiptByClientRequestId,
  findReceiptById,
  findReceiptHeaderById,
  insertReceipt,
  lockReceiptNumbering,
  newReceiptId,
} from '../infrastructure/repositories/receipt-repository.js';
import { TILL_MODULE_KEY } from '../module.js';
import {
  type IssuedInTx,
  type IssuedReceipt,
  type NoOpenShiftError,
  type OperatorError,
  type RegisterError,
  commitThenFiscalize,
  requireOpenShift,
  requireOperator,
  requireUsableRegister,
  takeNextNumber,
} from './issuing-steps.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TillDeps } from './till-deps.js';

/**
 * What a client sends to cancel a receipt.
 *
 * `reason` is required: 1 to `CANCELLATION_REASON_MAX_LENGTH`
 * characters, already trimmed. `clientRequestId` is a UUID the client
 * makes up for this cancellation and sends again unchanged if it has to
 * repeat the request, exactly as for a sale.
 */
export type CancelReceiptInput = {
  businessUnitId: BusinessUnitId;
  staffSessionToken: string;
  receiptId: ReceiptId;
  reason: string;
  clientRequestId: string;
};

/**
 * Why a cancellation was refused.
 *
 *   - `ReceiptNotFound` also covers a receipt of another business unit.
 *   - `ClientRequestIdAlreadyUsed`: the id was used for some other
 *     receipt of this unit, so this is not a repeat of an earlier
 *     cancellation of this receipt. `receiptId` is that other receipt.
 *   - `TillRegisterNotUsable` and `NoOpenShift` are about the register
 *     that issued the receipt; a cancellation is issued on the same
 *     one, in the shift that is open there now.
 *   - `LedgerRefused` means the receipt's ledger entry is not in the
 *     state the till expects, which the ledger's own rule about module
 *     documents is there to prevent.
 *   - `ReceiptOwnedByModule`: the receipt was issued for another
 *     module's document, a hotel guest's bill for one. A cancellation
 *     rung up here would leave that module believing its document was
 *     invoiced, so only that module may ask for it (ADR 0022,
 *     "Receipts for another module's document").
 */
export type CancelReceiptError =
  | OperatorError
  | BusinessUnitGateError
  | { kind: 'InvalidCancellationReason' }
  | { kind: 'ClientRequestIdAlreadyUsed'; receiptId: ReceiptId }
  | { kind: 'ReceiptNotFound'; receiptId: ReceiptId }
  | { kind: 'CannotCancelACancellation'; receiptId: ReceiptId }
  | { kind: 'ReceiptAlreadyCancelled'; receiptId: ReceiptId; cancelledByReceiptId: ReceiptId }
  | { kind: 'ReceiptOwnedByModule'; receiptId: ReceiptId; module: string }
  | RegisterError
  | NoOpenShiftError
  | { kind: 'AccountingPeriodClosed'; businessDate: Date; periodId: PeriodId }
  | { kind: 'LedgerRefused'; error: ReverseTransactionError };

/**
 * What a repeat of this request must have produced: a cancellation of
 * this very receipt. Anything else under the same client request id is
 * a client that reused an id.
 */
function asRepeat(
  existing: ReceiptWithDetails,
  receiptId: ReceiptId,
): Result<IssuedInTx, CancelReceiptError> {
  if (existing.receipt.cancelsReceiptId !== receiptId) {
    return err({ kind: 'ClientRequestIdAlreadyUsed', receiptId: existing.receipt.id });
  }
  return ok({ details: existing, repeated: true });
}

/**
 * Steps 1 to 7 of "Cancelling a receipt" in docs/modules/till.md, in
 * one database transaction.
 */
async function cancelInTx(
  tx: TenantTx,
  deps: Omit<TillDeps, 'accounts' | 'legalEntities'>,
  input: CancelReceiptInput,
): Promise<Result<IssuedInTx, CancelReceiptError>> {
  const ctx = getCurrentTenantContext();
  const { businessUnitId, clientRequestId, receiptId, reason } = input;

  // 1. Who. The cancellation carries whoever cancels, not whoever sold.
  const operator = await requireOperator(tx, deps, businessUnitId, input.staffSessionToken);
  if (!isOk(operator)) return err(operator.error);

  // 2. Repeat.
  const existing = await findReceiptByClientRequestId(tx, businessUnitId, clientRequestId);
  if (existing !== null) {
    return asRepeat(existing, receiptId);
  }

  const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
  if (!isOk(gate)) return err(gate.error);
  const unit = gate.value;

  // 3. What: a sale of this unit that has not been cancelled.
  const original = await findReceiptById(tx, unit.id, receiptId);
  if (original === null) {
    return err({ kind: 'ReceiptNotFound', receiptId });
  }
  const sale = original.receipt;
  if (sale.kind !== 'sale') {
    return err({ kind: 'CannotCancelACancellation', receiptId });
  }
  if (sale.sourceModule !== null) {
    return err({ kind: 'ReceiptOwnedByModule', receiptId, module: sale.sourceModule });
  }
  if (sale.cancelledByReceiptId !== null) {
    return err({
      kind: 'ReceiptAlreadyCancelled',
      receiptId,
      cancelledByReceiptId: sale.cancelledByReceiptId,
    });
  }

  // 4. Where: on the register that issued it. No linked account is
  // asked for; the reversal below uses the accounts of the original.
  const usable = await requireUsableRegister(tx, deps, unit.id, sale.tillRegisterId, {
    linkedAccount: 'not_needed',
  });
  if (!isOk(usable)) return err(usable.error);
  const { tillRegister, cashRegister } = usable.value;

  // 5. Lock. Every cancellation of a receipt is issued on that
  // receipt's register, so this lock also puts two cancellations of
  // one receipt one after the other.
  await lockReceiptNumbering(tx, cashRegister.id);

  const issuedMeanwhile = await findReceiptByClientRequestId(tx, businessUnitId, clientRequestId);
  if (issuedMeanwhile !== null) {
    return asRepeat(issuedMeanwhile, receiptId);
  }
  const saleNow = await findReceiptHeaderById(tx, unit.id, receiptId);
  if (saleNow === null) {
    throw new Error(`cancelReceipt: receipt ${receiptId} disappeared mid-transaction`);
  }
  if (saleNow.cancelledByReceiptId !== null) {
    return err({
      kind: 'ReceiptAlreadyCancelled',
      receiptId,
      cancelledByReceiptId: saleNow.cancelledByReceiptId,
    });
  }

  // The shift that is open now. The cancellation belongs to it, not to
  // the shift of the sale: this is the drawer the money leaves.
  const shift = await requireOpenShift(tx, tillRegister);
  if (!isOk(shift)) return err(shift.error);

  const { issuedAt, businessDate, numberYear, number } = await takeNextNumber(
    tx,
    deps,
    unit,
    tillRegister,
  );

  // 6. Reverse the sale's ledger entry, dated with the business day of
  // the cancellation: the day of the sale keeps its figures.
  const reversed = await deps.ledger.reverseTransaction(tx, {
    transactionId: sale.transactionId,
    effectiveDate: businessDate,
    reason,
    onBehalfOfModule: TILL_MODULE_KEY,
  });
  if (!isOk(reversed)) {
    // Nothing was written, by the ledger's contract, and nothing by us.
    const refusal = reversed.error;
    if (refusal.kind === 'PeriodNotOpen') {
      return err({ kind: 'AccountingPeriodClosed', businessDate, periodId: refusal.periodId });
    }
    return err({ kind: 'LedgerRefused', error: refusal });
  }

  // 7. Store: the sale's own lines and tax lines with every quantity
  // and amount negated. Copied from the receipt, never read again from
  // the catalog: the article may be renamed, repriced or gone.
  const cancellationId = await newReceiptId(tx);
  await insertReceipt(tx, {
    id: cancellationId,
    tenantId: ctx.tenantId,
    businessUnitId: unit.id,
    legalEntityId: unit.legalEntityId,
    tillRegisterId: tillRegister.id,
    cashRegisterId: cashRegister.id,
    premisesCode: cashRegister.premisesCode,
    registerCode: cashRegister.code,
    numberYear,
    number,
    issuedAt,
    businessDate,
    staffMemberId: operator.value.staffMemberId,
    operatorName: operator.value.name,
    operatorOib: operator.value.oib,
    paymentMethod: sale.paymentMethod,
    currency: sale.total.currency,
    total: negate(sale.total).amount,
    totalNet: negate(sale.totalNet).amount,
    totalVat: negate(sale.totalVat).amount,
    totalConsumptionTax: negate(sale.totalConsumptionTax).amount,
    totalPassThrough: negate(sale.totalPassThrough).amount,
    // A cancellation names the receipt it cancels, not a document.
    sourceModule: null,
    sourceId: null,
    clientRequestId,
    transactionId: reversed.value.id,
    kind: 'cancellation',
    cancelsReceiptId: sale.id,
    cancellationReason: reason,
    shiftId: shift.value.id,
    fiscalMode: deps.fiscalization.mode,
    lines: original.lines.map((line) => ({
      ...line,
      quantity: -line.quantity,
      lineTotal: negate(line.lineTotal),
    })),
    taxes: original.taxes.map((tax) => ({
      ...tax,
      gross: negate(tax.gross),
      net: negate(tax.net),
      vat: negate(tax.vat),
      consumptionTax: negate(tax.consumptionTax),
    })),
  });

  const details = await findReceiptById(tx, unit.id, cancellationId);
  if (details === null) {
    throw new Error(`cancelReceipt: receipt ${cancellationId} disappeared mid-transaction`);
  }
  return ok({ details, repeated: false });
}

/**
 * Cancel a receipt: issue the receipt that takes it back (a storno).
 * Sole sanctioned entry point for creating cancellations. The rules are
 * docs/modules/till.md, "Cancelling a receipt", and ADR 0022,
 * "Cancelling a receipt (2026-12-08)".
 *
 * The receipt that was issued is never touched. A new receipt is
 * written, of kind `cancellation`: the next number of the same
 * register, the same lines and tax lines with negative quantities and
 * amounts, the same payment method, the name and OIB of whoever
 * cancels, and the reason. In the ledger the sale's entry is reversed
 * on the business day of the cancellation.
 *
 * What it guarantees:
 *
 *   - **One transaction**, as for a sale: the cancellation, its number
 *     and the reversal exist together or not at all, and an `err`
 *     result means nothing was written and no number was used.
 *   - **Once.** A receipt is cancelled at most once, also when two
 *     requests arrive together: the register's numbering lock puts them
 *     in a row, and a unique index stands behind it.
 *   - **Only a sale** can be cancelled. To undo a cancellation made by
 *     mistake, ring the sale up again.
 *   - **Safe to repeat**, by `clientRequestId`, as for a sale.
 *   - **No time limit.** A receipt can be cancelled on a later day; the
 *     law sets no deadline.
 *   - **Fiscalization never stops it**, as for a sale.
 *
 * Anyone logged in at the till with an OIB may cancel; there are no
 * permissions per staff member yet. Who did it and why is on the
 * cancellation, and cancellations can be listed (`kind` filter).
 *
 * `clientRequestId` must be a UUID; anything else is a programming
 * error and throws. Tenant context required.
 */
export async function cancelReceipt(
  db: Database,
  deps: Omit<TillDeps, 'accounts'>,
  input: CancelReceiptInput,
): Promise<Result<IssuedReceipt, CancelReceiptError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('cancelReceipt: clientRequestId must be a UUID');
  }
  const reason = input.reason;
  if (
    reason.length === 0 ||
    reason.length > CANCELLATION_REASON_MAX_LENGTH ||
    reason !== reason.trim()
  ) {
    return err({ kind: 'InvalidCancellationReason' });
  }
  return commitThenFiscalize(db, deps, input.businessUnitId, (tx) => cancelInTx(tx, deps, input));
}
