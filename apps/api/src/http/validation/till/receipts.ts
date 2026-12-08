import {
  type ArticleId,
  type InvalidIdError,
  type ReceiptId,
  type Result,
  type TillRegisterId,
  err,
  isOk,
  isValidUuid,
  ok,
  parseArticleId,
  parseReceiptId,
  parseStaffMemberId,
  parseTillRegisterId,
  parseTillShiftId,
} from '@bi/core';
import {
  CANCELLATION_REASON_MAX_LENGTH,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  PAYMENT_METHODS,
  type PaymentMethod,
  RECEIPT_KINDS,
  RECEIPT_LINE_QUANTITY_MAX,
  type ReceiptCursor,
  type ReceiptListFilters,
} from '@bi/till';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../../cursors.js';
import { isoDateString } from '../iso-date.js';

/**
 * Request validation for the till's receipt routes, in the usual two
 * stages: Zod for shape, then the domain parsers for ids.
 *
 * A sale is articles and quantities. There is no amount, no price and
 * no tax rate in the body, and the schema is strict, so a client that
 * sends one is told so: the server reads them itself.
 */

/** More lines than this on one receipt is a mistake, not a sale. */
export const RECEIPT_MAX_LINES = 500;

// -----------------------------------------------------------------------------
// POST .../receipts body
// -----------------------------------------------------------------------------

const issueBodySchema = z
  .object({
    tillRegisterId: z.string(),
    paymentMethod: z.enum(PAYMENT_METHODS),
    clientRequestId: z.string(),
    lines: z
      .array(
        z
          .object({
            articleId: z.string(),
            quantity: z.number().int().min(1).max(RECEIPT_LINE_QUANTITY_MAX),
          })
          .strict(),
      )
      .min(1)
      .max(RECEIPT_MAX_LINES),
  })
  .strict();

export type IssueReceiptBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidTillRegisterId'; details: InvalidIdError }
  | { kind: 'InvalidClientRequestId' }
  | { kind: 'InvalidArticleId'; lineNumber: number; details: InvalidIdError };

export type ParsedIssueReceiptBody = {
  tillRegisterId: TillRegisterId;
  paymentMethod: PaymentMethod;
  clientRequestId: string;
  lines: { articleId: ArticleId; quantity: number }[];
};

export function parseIssueReceiptBody(
  raw: unknown,
): Result<ParsedIssueReceiptBody, IssueReceiptBodyError> {
  const shape = issueBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const b = shape.data;

  const tillRegisterId = parseTillRegisterId(b.tillRegisterId);
  if (!isOk(tillRegisterId)) {
    return err({ kind: 'InvalidTillRegisterId', details: tillRegisterId.error });
  }
  // The client's own id for this sale: a UUID. Stored lower-cased by the
  // database, so the same id in another letter case is the same request.
  if (!isValidUuid(b.clientRequestId)) {
    return err({ kind: 'InvalidClientRequestId' });
  }

  const lines: ParsedIssueReceiptBody['lines'] = [];
  for (const [index, line] of b.lines.entries()) {
    const articleId = parseArticleId(line.articleId);
    if (!isOk(articleId)) {
      return err({ kind: 'InvalidArticleId', lineNumber: index + 1, details: articleId.error });
    }
    lines.push({ articleId: articleId.value, quantity: line.quantity });
  }

  return ok({
    tillRegisterId: tillRegisterId.value,
    paymentMethod: b.paymentMethod,
    clientRequestId: b.clientRequestId,
    lines,
  });
}

// -----------------------------------------------------------------------------
// POST .../receipts/:id/cancel body
// -----------------------------------------------------------------------------

/**
 * The receipt to cancel is the one in the path. The body says why, and
 * carries the client's own id for this cancellation, as a sale does.
 * The reason is trimmed here; an empty one is refused.
 */
const cancelBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(CANCELLATION_REASON_MAX_LENGTH),
    clientRequestId: z.string(),
  })
  .strict();

export type CancelReceiptBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidClientRequestId' };

export function parseCancelReceiptBody(
  raw: unknown,
): Result<{ reason: string; clientRequestId: string }, CancelReceiptBodyError> {
  const shape = cancelBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  if (!isValidUuid(shape.data.clientRequestId)) {
    return err({ kind: 'InvalidClientRequestId' });
  }
  return ok(shape.data);
}

// -----------------------------------------------------------------------------
// GET .../receipts query
// -----------------------------------------------------------------------------

const listQuerySchema = z.object({
  businessDateFrom: isoDateString.optional(),
  businessDateTo: isoDateString.optional(),
  tillRegisterId: z.string().optional(),
  staffMemberId: z.string().optional(),
  kind: z.enum(RECEIPT_KINDS).optional(),
  shiftId: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListReceiptsValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidTillRegisterId'; details: InvalidIdError }
  | { kind: 'InvalidStaffMemberId'; details: InvalidIdError }
  | { kind: 'InvalidTillShiftId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListReceiptsQuery = {
  filters: ReceiptListFilters;
  cursor: ReceiptCursor | null;
  limit: number;
};

function validateCursor(parsed: unknown): ReceiptCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  if (!('issuedAt' in parsed) || typeof parsed.issuedAt !== 'string') {
    throw new Error('cursor.issuedAt: expected string');
  }
  if (Number.isNaN(new Date(parsed.issuedAt).getTime())) {
    throw new Error('cursor.issuedAt: not a timestamp');
  }
  if (!('id' in parsed) || typeof parsed.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseReceiptId(parsed.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { issuedAt: new Date(parsed.issuedAt).toISOString(), id: idResult.value };
}

export function parseListReceiptsQuery(
  raw: unknown,
): Result<ParsedListReceiptsQuery, ListReceiptsValidationError> {
  const shape = listQuerySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  }
  const q = shape.data;

  const filters: ReceiptListFilters = {};
  if (q.businessDateFrom !== undefined) filters.businessDateFrom = q.businessDateFrom;
  if (q.businessDateTo !== undefined) filters.businessDateTo = q.businessDateTo;
  if (q.tillRegisterId !== undefined) {
    const parsed = parseTillRegisterId(q.tillRegisterId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidTillRegisterId', details: parsed.error });
    }
    filters.tillRegisterId = parsed.value;
  }
  if (q.staffMemberId !== undefined) {
    const parsed = parseStaffMemberId(q.staffMemberId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidStaffMemberId', details: parsed.error });
    }
    filters.staffMemberId = parsed.value;
  }
  if (q.kind !== undefined) filters.kind = q.kind;
  if (q.shiftId !== undefined) {
    const parsed = parseTillShiftId(q.shiftId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidTillShiftId', details: parsed.error });
    }
    filters.shiftId = parsed.value;
  }

  let cursor: ReceiptCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  return ok({ filters, cursor, limit: q.limit ?? DEFAULT_LIST_LIMIT });
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedReceiptIdParam =
  | { kind: 'ok'; id: ReceiptId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_receipt_id'; details: InvalidIdError };

export function parseReceiptIdPathParam(raw: unknown): ParsedReceiptIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseReceiptId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_receipt_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}
