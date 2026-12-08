import {
  type BusinessUnitId,
  type CashRegisterId,
  type LegalEntityId,
  type ReceiptId,
  type StaffMemberId,
  type TillRegisterId,
  type TransactionId,
  unsafeReceiptId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, gte, lte, sql } from 'drizzle-orm';
import {
  type FiscalError,
  type FiscalMode,
  type PaymentMethod,
  type Receipt,
  type ReceiptLine,
  type ReceiptTax,
  type ReceiptWithDetails,
  rowToReceipt,
  rowToReceiptLine,
  rowToReceiptTax,
} from '../../domain/receipt.js';
import { receiptLines } from '../db/tables/receipt-lines.js';
import { receiptTaxes } from '../db/tables/receipt-taxes.js';
import { receipts } from '../db/tables/receipts.js';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

// ---------------------------------------------------------------------------
// Numbering.
// ---------------------------------------------------------------------------

/**
 * Take the numbering lock of a cash register, held until the caller's
 * transaction ends (ADR 0022, decision 2).
 *
 * Everything that reads "the register's last number" in order to act on
 * it takes this first: issuing a receipt, and setting the first number
 * of a year. Two sales on one register therefore get their numbers one
 * after the other, and a sale that fails afterwards takes its number
 * back with its transaction, which is what leaves no gap.
 *
 * The lock is per register, not per register and year: the year is read
 * from the clock *after* the lock is held, so that within a register a
 * higher number never carries an earlier time.
 *
 * The key has a prefix of its own so that it can never collide with the
 * ledger's number lock (ADR 0016), which hashes a legal entity and a
 * year.
 */
export async function lockReceiptNumbering(
  tx: TenantTx,
  cashRegisterId: CashRegisterId,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('till.receipt_number:' || ${cashRegisterId}::uuid::text, 0))`,
  );
}

/**
 * The highest receipt number of a cash register in a year, or `null`
 * when it has issued none. Only meaningful under `lockReceiptNumbering`.
 */
export async function findLastReceiptNumber(
  tx: TenantTx,
  cashRegisterId: CashRegisterId,
  year: number,
): Promise<number | null> {
  const rows = await tx
    .select({ highest: sql<number | null>`max(${receipts.number})` })
    .from(receipts)
    .where(and(eq(receipts.cashRegisterId, cashRegisterId), eq(receipts.numberYear, year)));
  return rows[0]?.highest ?? null;
}

/**
 * Ask the database for the id of a receipt that is about to be issued.
 *
 * The ledger entry is posted before the receipt row is inserted (the
 * row's `transaction_id` is NOT NULL) and must name the receipt as its
 * cause, so the id has to exist first. It still comes from Postgres'
 * `gen_random_uuid()`, as every entity id does.
 */
export async function newReceiptId(tx: TenantTx): Promise<ReceiptId> {
  const rows = await tx.execute(sql`select gen_random_uuid()::text as id`);
  const id = (rows[0] as { id?: unknown } | undefined)?.id;
  if (typeof id !== 'string') {
    throw new Error('newReceiptId: the database returned no id');
  }
  return unsafeReceiptId(id);
}

// ---------------------------------------------------------------------------
// Writes. A receipt is inserted once, with its lines and tax lines.
// ---------------------------------------------------------------------------

export type ReceiptInsertData = {
  id: ReceiptId;
  tenantId: string;
  businessUnitId: BusinessUnitId;
  legalEntityId: LegalEntityId;
  tillRegisterId: TillRegisterId;
  cashRegisterId: CashRegisterId;
  premisesCode: string;
  registerCode: string;
  numberYear: number;
  number: number;
  issuedAt: Date;
  businessDate: Date;
  staffMemberId: StaffMemberId;
  operatorName: string;
  operatorOib: string;
  paymentMethod: PaymentMethod;
  currency: string;
  total: bigint;
  totalNet: bigint;
  totalVat: bigint;
  totalConsumptionTax: bigint;
  clientRequestId: string;
  transactionId: TransactionId;
  fiscalMode: FiscalMode;
  lines: readonly ReceiptLine[];
  taxes: readonly ReceiptTax[];
};

/**
 * Insert a receipt with its lines and tax lines. Throws on
 * `receipts_unit_client_request_unique` (two copies of one request that
 * raced), which the service translates into "return the receipt that is
 * there".
 */
export async function insertReceipt(tx: TenantTx, data: ReceiptInsertData): Promise<void> {
  const { lines, taxes, ...header } = data;
  await tx.insert(receipts).values(header);

  await tx.insert(receiptLines).values(
    lines.map((line) => ({
      tenantId: data.tenantId,
      receiptId: data.id,
      lineNumber: line.lineNumber,
      articleId: line.articleId,
      articleName: line.articleName,
      articleGroupName: line.articleGroupName,
      quantity: line.quantity,
      unitPrice: line.unitPrice.amount,
      lineTotal: line.lineTotal.amount,
      taxClassId: line.taxClassId,
      vatRateBp: line.vatRateBp,
      consumptionTaxRateBp: line.consumptionTaxRateBp,
    })),
  );

  await tx.insert(receiptTaxes).values(
    taxes.map((tax) => ({
      tenantId: data.tenantId,
      receiptId: data.id,
      vatRateBp: tax.vatRateBp,
      consumptionTaxRateBp: tax.consumptionTaxRateBp,
      gross: tax.gross.amount,
      net: tax.net.amount,
      vat: tax.vat.amount,
      consumptionTax: tax.consumptionTax.amount,
    })),
  );
}

export function isReceiptClientRequestUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'receipts_unit_client_request_unique';
}

/**
 * Record that a receipt was fiscalized. Touches only the fiscal
 * columns, the only ones the application roles may update. Does nothing
 * to a receipt that is already fiscalized, so a second answer for the
 * same receipt cannot replace its JIR.
 */
export async function recordFiscalized(
  tx: TenantTx,
  id: ReceiptId,
  data: { mode: FiscalMode; zki: string; jir: string; fiscalizedAt: Date },
): Promise<void> {
  await tx
    .update(receipts)
    .set({
      fiscalStatus: 'fiscalized',
      fiscalMode: data.mode,
      zki: data.zki,
      jir: data.jir,
      fiscalizedAt: data.fiscalizedAt,
      fiscalAttempts: sql`${receipts.fiscalAttempts} + 1`,
      fiscalLastError: null,
    })
    .where(and(eq(receipts.id, id), eq(receipts.fiscalStatus, 'pending')));
}

/**
 * Record a fiscalization attempt that did not produce a JIR. The
 * receipt stays `pending`. A ZKI the attempt computed is kept.
 */
export async function recordFiscalizationFailure(
  tx: TenantTx,
  id: ReceiptId,
  data: { zki: string | null; error: FiscalError },
): Promise<void> {
  const set: Record<string, unknown> = {
    fiscalAttempts: sql`${receipts.fiscalAttempts} + 1`,
    fiscalLastError: data.error,
  };
  if (data.zki !== null) set.zki = data.zki;
  await tx
    .update(receipts)
    .set(set)
    .where(and(eq(receipts.id, id), eq(receipts.fiscalStatus, 'pending')));
}

// ---------------------------------------------------------------------------
// Reads. Every read is scoped to a business unit: a receipt of another
// unit is not found.
// ---------------------------------------------------------------------------

async function withDetails(tx: TenantTx, receipt: Receipt): Promise<ReceiptWithDetails> {
  const currency = receipt.total.currency;
  const lineRows = await tx
    .select()
    .from(receiptLines)
    .where(eq(receiptLines.receiptId, receipt.id))
    .orderBy(receiptLines.lineNumber);
  const taxRows = await tx
    .select()
    .from(receiptTaxes)
    .where(eq(receiptTaxes.receiptId, receipt.id))
    .orderBy(receiptTaxes.vatRateBp, receiptTaxes.consumptionTaxRateBp);
  return {
    receipt,
    lines: lineRows.map((row) => rowToReceiptLine(row, currency)),
    taxes: taxRows.map((row) => rowToReceiptTax(row, currency)),
  };
}

/** The receipt with this id in this business unit, with its lines and tax lines. */
export async function findReceiptById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: ReceiptId,
): Promise<ReceiptWithDetails | null> {
  const rows = await tx
    .select()
    .from(receipts)
    .where(and(eq(receipts.id, id), eq(receipts.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? withDetails(tx, rowToReceipt(row)) : null;
}

/** The receipt this business unit issued for a client request id, if it issued one. */
export async function findReceiptByClientRequestId(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  clientRequestId: string,
): Promise<ReceiptWithDetails | null> {
  const rows = await tx
    .select()
    .from(receipts)
    .where(
      and(
        eq(receipts.businessUnitId, businessUnitId),
        eq(receipts.clientRequestId, clientRequestId),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? withDetails(tx, rowToReceipt(row)) : null;
}

export type ReceiptListFilters = {
  /** Business days, both ends included. Calendar dates at UTC midnight. */
  businessDateFrom?: Date;
  businessDateTo?: Date;
  tillRegisterId?: TillRegisterId;
  staffMemberId?: StaffMemberId;
};

export type ReceiptCursor = {
  /** ISO timestamp of the last receipt's issue time. */
  issuedAt: string;
  id: ReceiptId;
};

export type ReceiptPage = {
  receipts: readonly Receipt[];
  nextCursor: ReceiptCursor | null;
};

/**
 * The receipts of one business unit, newest first, forward-paginated
 * per ADR 0014 on `(issued_at, id)` descending. Headers only: lines and
 * tax lines come with `findReceiptById`.
 */
export async function listReceipts(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  filters: ReceiptListFilters,
  cursor: ReceiptCursor | null,
  limit: number,
): Promise<ReceiptPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listReceipts: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [eq(receipts.businessUnitId, businessUnitId)];
  if (filters.businessDateFrom !== undefined) {
    conditions.push(gte(receipts.businessDate, filters.businessDateFrom));
  }
  if (filters.businessDateTo !== undefined) {
    conditions.push(lte(receipts.businessDate, filters.businessDateTo));
  }
  if (filters.tillRegisterId !== undefined) {
    conditions.push(eq(receipts.tillRegisterId, filters.tillRegisterId));
  }
  if (filters.staffMemberId !== undefined) {
    conditions.push(eq(receipts.staffMemberId, filters.staffMemberId));
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${receipts.issuedAt}, ${receipts.id}) < (${cursor.issuedAt}::timestamptz, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(receipts)
    .where(and(...conditions))
    .orderBy(sql`${receipts.issuedAt} desc`, sql`${receipts.id} desc`)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToReceipt);

  const lastRow = pageRows[pageRows.length - 1];
  if (!hasMore || !lastRow) {
    return { receipts: hydrated, nextCursor: null };
  }
  return {
    receipts: hydrated,
    nextCursor: { issuedAt: lastRow.issuedAt.toISOString(), id: lastRow.id },
  };
}
