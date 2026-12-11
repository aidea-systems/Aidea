import {
  type BusinessUnitId,
  type Money,
  type ReceiptId,
  type RoomReservationId,
  type StayInvoiceId,
  money,
} from '@bi/core';
import type { stayInvoices } from '../infrastructure/db/tables/stay-charges.js';
import { parseCurrencyFromDb } from './currency.js';
import type { BillNumber } from './guest-bill.js';

/**
 * How an invoice was paid. The till's own two methods (`PaymentMethod`
 * in `@bi/till-api`), which is what the DB CHECK
 * `stay_invoices_payment_method_check` in migration 0003 holds too.
 */
export const INVOICE_PAYMENT_METHODS = ['cash', 'card'] as const;
export type InvoicePaymentMethod = (typeof INVOICE_PAYMENT_METHODS)[number];

/**
 * Domain shape of a StayInvoice row: the record that a bill of a stay
 * was paid with a receipt of the till (docs/modules/accommodation.md,
 * "StayInvoice"). **The invoice itself is the receipt**, in the till;
 * `receiptNumber`, `issuedAt`, `total` and `paymentMethod` are copies
 * of what stood on it when it was issued. A row is never changed.
 */
export type StayInvoice = {
  readonly id: StayInvoiceId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly reservationId: RoomReservationId;
  readonly bill: BillNumber;
  readonly receiptId: ReceiptId;
  /** As printed: `1234/POSL1/2`. */
  readonly receiptNumber: string;
  readonly issuedAt: Date;
  readonly total: Money;
  readonly paymentMethod: InvoicePaymentMethod;
  readonly clientRequestId: string;
  readonly createdBy: string;
  readonly createdAt: Date;
};

export function rowToStayInvoice(row: typeof stayInvoices.$inferSelect): StayInvoice {
  const paymentMethod = INVOICE_PAYMENT_METHODS.find((m) => m === row.paymentMethod);
  if (paymentMethod === undefined || (row.bill !== 1 && row.bill !== 2)) {
    // The table's CHECKs say otherwise.
    throw new Error(`stay invoice ${row.id}: a column holds a value its CHECK should have refused`);
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    reservationId: row.reservationId,
    bill: row.bill,
    receiptId: row.receiptId,
    receiptNumber: row.receiptNumber,
    issuedAt: row.issuedAt,
    total: money(row.totalAmount, parseCurrencyFromDb(row.currency, 'stay_invoices.currency')),
    paymentMethod,
    clientRequestId: row.clientRequestId,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}
