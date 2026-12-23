import {
  type BusinessUnitId,
  type CashRegisterId,
  type LegalEntityId,
  type ReceiptId,
  type StaffMemberId,
  type TillRegisterId,
  type TillShiftId,
  type TransactionId,
  unsafeReceiptId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  type FiscalError,
  type FiscalMode,
  type PaymentMethod,
  type Receipt,
  type ReceiptKind,
  type ReceiptLine,
  type ReceiptReference,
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
  totalPassThrough: bigint;
  /** The document of another module the receipt is for, or both null. */
  sourceModule: string | null;
  sourceId: string | null;
  /** The business the receipt is issued to: all three, or all null. */
  buyerName: string | null;
  buyerAddress: string | null;
  buyerOib: string | null;
  clientRequestId: string;
  transactionId: TransactionId;
  kind: ReceiptKind;
  /** On a cancellation: the sale it takes back, and why. Null on a sale. */
  cancelsReceiptId: ReceiptId | null;
  cancellationReason: string | null;
  /** The register's open shift. The database refuses a closed one. */
  shiftId: TillShiftId;
  fiscalMode: FiscalMode;
  lines: readonly ReceiptLine[];
  taxes: readonly ReceiptTax[];
};

/**
 * Insert a receipt, sale or cancellation, with its lines and tax lines.
 * Throws on `receipts_unit_client_request_unique` (two copies of one
 * request that raced) and on `receipts_cancels_receipt_unique` (two
 * cancellations of one receipt that raced); the services run the
 * request once more, and its own checks then find what is there.
 *
 * The rows are checked against each other when the transaction commits
 * (`receipts_consistency_check`, migration 0001): a receipt whose lines
 * do not add up, or a cancellation that is not the negative of what it
 * cancels, does not commit.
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
      passThroughAccountId: line.passThroughAccountId,
    })),
  );

  // A receipt on which everything is a pass-through amount has no tax line.
  if (taxes.length === 0) return;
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

/**
 * The receipt issued for a document of another module, or `null`.
 * `receipts_source_document_unique` says there is at most one.
 */
export async function findReceiptIdBySource(
  tx: TenantTx,
  sourceModule: string,
  sourceId: string,
): Promise<ReceiptId | null> {
  const rows = await tx
    .select({ id: receipts.id })
    .from(receipts)
    .where(and(eq(receipts.sourceModule, sourceModule), eq(receipts.sourceId, sourceId)))
    .limit(1);
  return rows[0]?.id ?? null;
}

/**
 * True for the two unique violations a racing copy of a request can
 * meet: the same client request id, or a second cancellation of the
 * same receipt.
 */
export function isReceiptRaceViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return (
    r.code === '23505' &&
    (r.constraint_name === 'receipts_unit_client_request_unique' ||
      r.constraint_name === 'receipts_cancels_receipt_unique')
  );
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
//
// A receipt row never changes when it is cancelled, so "was this
// cancelled, and by what?" is answered by looking for the cancellation
// that names it. Every read below does that with one left join; the
// unique index `receipts_cancels_receipt_unique` means there is at most
// one such row.
// ---------------------------------------------------------------------------

/** The cancellation of a receipt, joined to the receipt it cancels. */
const cancellation = alias(receipts, 'cancellation');

function selectReceipts(tx: TenantTx) {
  return tx
    .select({ row: receipts, cancelledByReceiptId: cancellation.id })
    .from(receipts)
    .leftJoin(cancellation, eq(cancellation.cancelsReceiptId, receipts.id));
}

type SelectedReceipt = Awaited<ReturnType<typeof selectReceipts>>[number];

function toReceipt(selected: SelectedReceipt): Receipt {
  return rowToReceipt(selected.row, selected.cancelledByReceiptId);
}

/**
 * The receipt with this id in this business unit, without its lines.
 * This is what the services read again under the numbering lock to see
 * whether a receipt has been cancelled in the meantime.
 */
export async function findReceiptHeaderById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: ReceiptId,
): Promise<Receipt | null> {
  const rows = await selectReceipts(tx)
    .where(and(eq(receipts.id, id), eq(receipts.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? toReceipt(row) : null;
}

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

  // The receipt on the other end of a cancellation, to be named by its
  // number. Most receipts have neither, and then nothing is read.
  const otherIds = [receipt.cancelsReceiptId, receipt.cancelledByReceiptId].filter(
    (id): id is ReceiptId => id !== null,
  );
  const references = new Map<ReceiptId, ReceiptReference>();
  if (otherIds.length > 0) {
    const others = await selectReceipts(tx).where(
      and(eq(receipts.businessUnitId, receipt.businessUnitId), inArray(receipts.id, otherIds)),
    );
    for (const other of others.map(toReceipt)) {
      references.set(other.id, {
        id: other.id,
        number: other.number,
        premisesCode: other.premisesCode,
        registerCode: other.registerCode,
        issuedAt: other.issuedAt,
      });
    }
  }
  const referenceTo = (id: ReceiptId | null): ReceiptReference | null =>
    id === null ? null : (references.get(id) ?? null);

  return {
    receipt,
    lines: lineRows.map((row) => rowToReceiptLine(row, currency)),
    taxes: taxRows.map((row) => rowToReceiptTax(row, currency)),
    cancels: referenceTo(receipt.cancelsReceiptId),
    cancelledBy: referenceTo(receipt.cancelledByReceiptId),
  };
}

/** The receipt with this id in this business unit, with its lines and tax lines. */
export async function findReceiptById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: ReceiptId,
): Promise<ReceiptWithDetails | null> {
  const receipt = await findReceiptHeaderById(tx, businessUnitId, id);
  return receipt === null ? null : withDetails(tx, receipt);
}

/** The receipt this business unit issued for a client request id, if it issued one. */
export async function findReceiptByClientRequestId(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  clientRequestId: string,
): Promise<ReceiptWithDetails | null> {
  const rows = await selectReceipts(tx)
    .where(
      and(
        eq(receipts.businessUnitId, businessUnitId),
        eq(receipts.clientRequestId, clientRequestId),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? withDetails(tx, toReceipt(row)) : null;
}

export type ReceiptListFilters = {
  /** Business days, both ends included. Calendar dates at UTC midnight. */
  businessDateFrom?: Date;
  businessDateTo?: Date;
  tillRegisterId?: TillRegisterId;
  staffMemberId?: StaffMemberId;
  /** Only sales, or only cancellations. */
  kind?: ReceiptKind;
  /** Only the receipts issued in this till shift. */
  shiftId?: TillShiftId;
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
 * tax lines come with `findReceiptById`. Sales and cancellations are
 * both receipts and are listed together unless `kind` asks for one.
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
  if (filters.kind !== undefined) {
    conditions.push(eq(receipts.kind, filters.kind));
  }
  if (filters.shiftId !== undefined) {
    conditions.push(eq(receipts.shiftId, filters.shiftId));
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${receipts.issuedAt}, ${receipts.id}) < (${cursor.issuedAt}::timestamptz, ${cursor.id})`,
    );
  }

  const rows = await selectReceipts(tx)
    .where(and(...conditions))
    .orderBy(desc(receipts.issuedAt), desc(receipts.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(toReceipt);

  const last = hydrated[hydrated.length - 1];
  if (!hasMore || !last) {
    return { receipts: hydrated, nextCursor: null };
  }
  return {
    receipts: hydrated,
    nextCursor: { issuedAt: last.issuedAt.toISOString(), id: last.id },
  };
}
