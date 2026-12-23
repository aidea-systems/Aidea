import {
  BILL_LINE_KEY_PATTERN,
  type BillNumber,
  CHARGE_DEPARTMENTS,
  type ChargeDepartment,
  INVOICE_CANCELLATION_REASON_MAX_LENGTH,
  INVOICE_PAYMENT_METHODS,
  type InvoicePaymentMethod,
  STAY_CHARGE_DESCRIPTION_MAX_LENGTH,
  STAY_CHARGE_DESCRIPTION_MIN_LENGTH,
  STAY_CHARGE_REASON_MAX_LENGTH,
} from '@bi/accommodation';
import {
  type AccountId,
  type InvalidCurrencyError,
  type InvalidIdError,
  type Money,
  type Result,
  type RoomReservationId,
  type StayChargeId,
  type StayInvoiceId,
  type TaxClassId,
  type TillRegisterId,
  err,
  isOk,
  isValidUuid,
  money,
  ok,
  parseAccountId,
  parseCurrency,
  parseOib,
  parseRoomReservationId,
  parseStayChargeId,
  parseStayInvoiceId,
  parseTaxClassId,
  parseTillRegisterId,
} from '@bi/core';
import {
  RECEIPT_BUYER_ADDRESS_MAX_LENGTH,
  RECEIPT_BUYER_NAME_MAX_LENGTH,
  type ReceiptBuyer,
} from '@bi/till';
import { z } from 'zod';

/**
 * Request validation for the guest's bill, in the usual two stages:
 * Zod for shape, then the domain parsers for ids and currencies.
 *
 * An amount is a whole number of minor units, VAT included, in the
 * bill's currency: no currency is sent with a charge, because a bill
 * has one. Descriptions and reasons are trimmed here, so the services
 * store them as they arrive.
 */

type InvalidBody = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };
const billNumber = z.union([z.literal(1), z.literal(2)]);

// -----------------------------------------------------------------------------
// GET .../reservations/:id/bill
// -----------------------------------------------------------------------------

const billQuerySchema = z.object({ leavingNow: z.enum(['true', 'false']).optional() }).strict();

export function parseBillQuery(
  raw: unknown,
): Result<{ leavingNow: boolean }, { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }> {
  const shape = billQuerySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  return ok({ leavingNow: shape.data.leavingNow === 'true' });
}

// -----------------------------------------------------------------------------
// POST .../reservations/:id/bill/charges
// -----------------------------------------------------------------------------

const chargeBodySchema = z
  .object({
    // The client's own id for this request: a UUID.
    clientRequestId: z.string(),
    department: z.enum(CHARGE_DEPARTMENTS),
    description: z
      .string()
      .trim()
      .min(STAY_CHARGE_DESCRIPTION_MIN_LENGTH)
      .max(STAY_CHARGE_DESCRIPTION_MAX_LENGTH),
    // More than zero. The upper bound keeps the number exact in JSON.
    amount: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    bill: billNumber.optional(),
  })
  .strict();

export type ParsedChargeBody = {
  clientRequestId: string;
  department: ChargeDepartment;
  description: string;
  amount: bigint;
  bill?: BillNumber;
};

export function parseChargeBody(
  raw: unknown,
): Result<ParsedChargeBody, InvalidBody | { kind: 'InvalidClientRequestId' }> {
  const shape = chargeBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  if (!isValidUuid(b.clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  return ok({
    clientRequestId: b.clientRequestId,
    department: b.department,
    description: b.description,
    amount: BigInt(b.amount),
    ...(b.bill === undefined ? {} : { bill: b.bill }),
  });
}

// -----------------------------------------------------------------------------
// POST .../reservations/:id/bill/charges/:chargeId/remove
// -----------------------------------------------------------------------------

const removeBodySchema = z
  .object({ reason: z.string().trim().min(1).max(STAY_CHARGE_REASON_MAX_LENGTH) })
  .strict();

export function parseRemoveChargeBody(raw: unknown): Result<{ reason: string }, InvalidBody> {
  const shape = removeBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  return ok({ reason: shape.data.reason });
}

export type ParsedChargePath =
  | { kind: 'ok'; id: RoomReservationId; chargeId: StayChargeId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_id'; entity: 'reservation' | 'stay_charge'; details: InvalidIdError };

/** The `:id` and `:chargeId` of a charge's path. */
export function parseChargePath(raw: unknown): ParsedChargePath {
  const shape = z.object({ id: z.string(), chargeId: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const id = parseRoomReservationId(shape.data.id);
  if (!isOk(id)) return { kind: 'invalid_id', entity: 'reservation', details: id.error };
  const chargeId = parseStayChargeId(shape.data.chargeId);
  if (!isOk(chargeId))
    return { kind: 'invalid_id', entity: 'stay_charge', details: chargeId.error };
  return { kind: 'ok', id: id.value, chargeId: chargeId.value };
}

// -----------------------------------------------------------------------------
// POST .../reservations/:id/bill/split
// -----------------------------------------------------------------------------

const splitBodySchema = z
  .object({
    // Line keys as the bill gives them: night:2026-12-10, charge:<id>.
    lines: z.array(z.string().regex(BILL_LINE_KEY_PATTERN)).min(1).max(500),
    bill: billNumber,
  })
  .strict();

export function parseSplitBody(
  raw: unknown,
): Result<{ lines: string[]; bill: BillNumber }, InvalidBody> {
  const shape = splitBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  return ok({ lines: shape.data.lines, bill: shape.data.bill });
}

// -----------------------------------------------------------------------------
// POST .../reservations/:id/bill/pay
// -----------------------------------------------------------------------------

const payBodySchema = z
  .object({
    // The client's own id for this payment: a UUID.
    clientRequestId: z.string(),
    bill: billNumber,
    paymentMethod: z.enum(INVOICE_PAYMENT_METHODS),
    // The reception's register the receipt is issued at.
    tillRegisterId: z.string(),
    // What the guest was told, in minor units. Compared, never used.
    expectedTotal: z.number().int().positive().safe().optional(),
    // The company the invoice is made out to, when it is not the guest's
    // own (ADR 0022, "A receipt with a buyer"): all three or nothing.
    buyer: z
      .object({
        name: z.string().trim().min(1).max(RECEIPT_BUYER_NAME_MAX_LENGTH),
        address: z.string().trim().min(1).max(RECEIPT_BUYER_ADDRESS_MAX_LENGTH),
        // A Croatian OIB; `parseOib` checks it.
        oib: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type ParsedPayBody = {
  clientRequestId: string;
  bill: BillNumber;
  paymentMethod: InvoicePaymentMethod;
  tillRegisterId: TillRegisterId;
  expectedTotal?: bigint;
  buyer?: ReceiptBuyer;
};

/**
 * Why a buyer's OIB was refused, without the OIB: a sole trader's is a
 * person's own, so the answer never repeats what was typed.
 */
export type InvalidBuyerOibReason = 'length' | 'not_digits' | 'checksum';

/** No amount is sent: what is paid is what the server works the bill out to. */
export function parsePayBody(
  raw: unknown,
): Result<
  ParsedPayBody,
  | InvalidBody
  | { kind: 'InvalidClientRequestId' }
  | { kind: 'InvalidTillRegisterId'; details: InvalidIdError }
  | { kind: 'InvalidBuyerOib'; reason: InvalidBuyerOibReason }
> {
  const shape = payBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  if (!isValidUuid(b.clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  const register = parseTillRegisterId(b.tillRegisterId);
  if (!isOk(register)) return err({ kind: 'InvalidTillRegisterId', details: register.error });
  const parsed: ParsedPayBody = {
    clientRequestId: b.clientRequestId,
    bill: b.bill,
    paymentMethod: b.paymentMethod,
    tillRegisterId: register.value,
    ...(b.expectedTotal === undefined ? {} : { expectedTotal: BigInt(b.expectedTotal) }),
  };
  if (b.buyer === undefined) return ok(parsed);
  const oib = parseOib(b.buyer.oib);
  if (!isOk(oib)) {
    const reason: InvalidBuyerOibReason =
      oib.error.kind === 'OibInvalidLength'
        ? 'length'
        : oib.error.kind === 'OibNonDigit'
          ? 'not_digits'
          : 'checksum';
    return err({ kind: 'InvalidBuyerOib', reason });
  }
  return ok({
    ...parsed,
    buyer: { name: b.buyer.name, address: b.buyer.address, oib: oib.value },
  });
}

// -----------------------------------------------------------------------------
// POST .../reservations/:id/bill/invoices/:invoiceId/cancel
// -----------------------------------------------------------------------------

const cancelInvoiceBodySchema = z
  .object({
    // The client's own id for this cancellation: a UUID.
    clientRequestId: z.string(),
    // Why. It goes onto the cancellation receipt, so the bound is the till's.
    reason: z.string().trim().min(1).max(INVOICE_CANCELLATION_REASON_MAX_LENGTH),
  })
  .strict();

export function parseCancelInvoiceBody(
  raw: unknown,
): Result<
  { clientRequestId: string; reason: string },
  InvalidBody | { kind: 'InvalidClientRequestId' }
> {
  const shape = cancelInvoiceBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  if (!isValidUuid(shape.data.clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  return ok({ clientRequestId: shape.data.clientRequestId, reason: shape.data.reason });
}

export type ParsedInvoicePath =
  | { kind: 'ok'; id: RoomReservationId; invoiceId: StayInvoiceId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_id'; entity: 'reservation' | 'stay_invoice'; details: InvalidIdError };

/** The `:id` and `:invoiceId` of an invoice's path. */
export function parseInvoicePath(raw: unknown): ParsedInvoicePath {
  const shape = z.object({ id: z.string(), invoiceId: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const id = parseRoomReservationId(shape.data.id);
  if (!isOk(id)) return { kind: 'invalid_id', entity: 'reservation', details: id.error };
  const invoiceId = parseStayInvoiceId(shape.data.invoiceId);
  if (!isOk(invoiceId)) {
    return { kind: 'invalid_id', entity: 'stay_invoice', details: invoiceId.error };
  }
  return { kind: 'ok', id: id.value, invoiceId: invoiceId.value };
}

// -----------------------------------------------------------------------------
// PUT .../bill-settings
// -----------------------------------------------------------------------------

const taxAmount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const settingsBodySchema = z
  .object({
    roomTaxClassId: z.string(),
    // A department left out, or given null, has no tax class and cannot be charged.
    departmentTaxClasses: z
      .partialRecord(z.enum(CHARGE_DEPARTMENTS), z.string().nullable())
      .optional(),
    // Per person per night, in minor units. `summer`: nights from 1 April to 30 September.
    touristTax: z.object({ summer: taxAmount, winter: taxAmount, currency: z.string() }).strict(),
    // The liability account the tourist tax is owed to. Left out or
    // null: none, and a bill with tourist tax on it cannot be invoiced.
    touristTaxAccountId: z.string().nullable().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type ParsedBillSettingsBody = {
  roomTaxClassId: TaxClassId;
  departmentTaxClasses: Partial<Record<ChargeDepartment, TaxClassId | null>>;
  touristTaxSummer: Money;
  touristTaxWinter: Money;
  touristTaxAccountId?: AccountId;
  metadata?: Record<string, unknown>;
};

export type BillSettingsBodyError =
  | InvalidBody
  | { kind: 'InvalidCurrency'; details: InvalidCurrencyError }
  | { kind: 'InvalidTaxClassId'; details: InvalidIdError }
  | { kind: 'InvalidAccountId'; details: InvalidIdError };

export function parseBillSettingsBody(
  raw: unknown,
): Result<ParsedBillSettingsBody, BillSettingsBodyError> {
  const shape = settingsBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  const currency = parseCurrency(b.touristTax.currency);
  if (!isOk(currency)) return err({ kind: 'InvalidCurrency', details: currency.error });
  const room = parseTaxClassId(b.roomTaxClassId);
  if (!isOk(room)) return err({ kind: 'InvalidTaxClassId', details: room.error });

  const departmentTaxClasses: Partial<Record<ChargeDepartment, TaxClassId | null>> = {};
  for (const department of CHARGE_DEPARTMENTS) {
    const given = b.departmentTaxClasses?.[department];
    if (given === undefined) continue;
    if (given === null) {
      departmentTaxClasses[department] = null;
      continue;
    }
    const id = parseTaxClassId(given);
    if (!isOk(id)) return err({ kind: 'InvalidTaxClassId', details: id.error });
    departmentTaxClasses[department] = id.value;
  }
  let touristTaxAccountId: AccountId | undefined;
  if (b.touristTaxAccountId !== undefined && b.touristTaxAccountId !== null) {
    const account = parseAccountId(b.touristTaxAccountId);
    if (!isOk(account)) return err({ kind: 'InvalidAccountId', details: account.error });
    touristTaxAccountId = account.value;
  }
  return ok({
    roomTaxClassId: room.value,
    departmentTaxClasses,
    touristTaxSummer: money(BigInt(b.touristTax.summer), currency.value),
    touristTaxWinter: money(BigInt(b.touristTax.winter), currency.value),
    ...(touristTaxAccountId === undefined ? {} : { touristTaxAccountId }),
    ...(b.metadata === undefined ? {} : { metadata: b.metadata }),
  });
}
