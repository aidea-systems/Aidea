import {
  type InvalidIdError,
  type LegalEntityId,
  type Result,
  type TransactionId,
  err,
  isOk,
  money,
  ok,
  parseAccountId,
  parseBankAccountId,
  parseCashRegisterId,
  parseLegalEntityId,
  parsePartyId,
  parseTransactionId,
} from '@bi/core';
import {
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  type PostTransactionInput,
  type PostTransactionLegInput,
  type ReverseTransactionInput,
  SOURCE_KINDS,
  TRANSACTION_STATUSES,
  type TransactionCursor,
  type TransactionListFilters,
  type TransactionStatus,
} from '@bi/financial';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../cursors.js';
import { isoDateString } from './iso-date.js';

/**
 * Request validation for /v1/transactions, in the usual two stages: Zod
 * for shape, then the domain parsers for ids.
 *
 * Zod checks only what a malformed request looks like. The posting
 * rules themselves (at least two legs, positive amounts, balance) stay
 * in `postTransaction`, so they are stated once and an API client gets
 * the same answer as a module calling the service.
 */

const currencyEnum = z.enum(['EUR', 'USD', 'HRK', 'GBP', 'CHF']);
const sourceKindEnum = z.enum(SOURCE_KINDS);

/**
 * The source kinds a person may post by hand. `system` is for postings
 * the platform makes itself and `reversal` is set only by the reverse
 * endpoint, so neither is accepted here.
 */
const manualSourceKindEnum = z.enum(['adjustment', 'opening_balance']);

/** Upper bound on the legs of one request, to keep a request bounded. */
const MAX_LEGS = 500;

// -----------------------------------------------------------------------------
// GET /v1/transactions query
// -----------------------------------------------------------------------------

/**
 * Multi-value `?status=posted,reversed`, the same convention as
 * `?status` on /v1/periods.
 */
const statusMultiValue = z
  .string()
  .optional()
  .transform((s, ctx) => {
    if (s === undefined || s === '') return undefined;
    const parts = s.split(',').map((x) => x.trim());
    for (const p of parts) {
      if (!(TRANSACTION_STATUSES as readonly string[]).includes(p)) {
        ctx.addIssue({ code: 'custom', message: `unknown status: ${p}` });
        return z.NEVER;
      }
    }
    return parts as TransactionStatus[];
  });

const listTransactionsQuerySchema = z.object({
  legalEntityId: z.string().optional(),
  // Both bounds are inclusive.
  effectiveDateAfter: isoDateString.optional(),
  effectiveDateBefore: isoDateString.optional(),
  sourceKind: sourceKindEnum.optional(),
  status: statusMultiValue,
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListTransactionsValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListTransactionsQuery = {
  filters: TransactionListFilters;
  cursor: TransactionCursor | null;
  limit: number;
};

function validateTransactionCursor(parsed: unknown): TransactionCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  if (!('effectiveDate' in parsed) || typeof parsed.effectiveDate !== 'string') {
    throw new Error('cursor.effectiveDate: expected string');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(parsed.effectiveDate)) {
    throw new Error('cursor.effectiveDate: expected YYYY-MM-DD');
  }
  if (!('id' in parsed) || typeof parsed.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseTransactionId(parsed.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { effectiveDate: parsed.effectiveDate, id: idResult.value };
}

export function parseListTransactionsQuery(
  raw: unknown,
): Result<ParsedListTransactionsQuery, ListTransactionsValidationError> {
  const shape = listTransactionsQuerySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  }
  const q = shape.data;

  let legalEntityId: LegalEntityId | undefined;
  if (q.legalEntityId !== undefined) {
    const parsed = parseLegalEntityId(q.legalEntityId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidLegalEntityId', details: parsed.error });
    }
    legalEntityId = parsed.value;
  }

  let cursor: TransactionCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateTransactionCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  const filters: TransactionListFilters = {};
  if (legalEntityId !== undefined) filters.legalEntityId = legalEntityId;
  if (q.effectiveDateAfter !== undefined) filters.effectiveDateAfter = q.effectiveDateAfter;
  if (q.effectiveDateBefore !== undefined) filters.effectiveDateBefore = q.effectiveDateBefore;
  if (q.sourceKind !== undefined) filters.sourceKind = q.sourceKind;
  if (q.status !== undefined) filters.status = q.status;

  return ok({ filters, cursor, limit: q.limit ?? DEFAULT_LIST_LIMIT });
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedTransactionIdParam =
  | { kind: 'ok'; id: TransactionId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_transaction_id'; details: InvalidIdError };

export function parseTransactionIdPathParam(raw: unknown): ParsedTransactionIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseTransactionId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_transaction_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

// -----------------------------------------------------------------------------
// POST /v1/transactions body
// -----------------------------------------------------------------------------

/**
 * One leg on the wire. `amount` is integer minor units (cents) in the
 * request's `currency`, within the range a JSON number carries exactly.
 * Whether it is positive is the service's rule, not this schema's.
 */
const legSchema = z
  .object({
    accountId: z.string(),
    direction: z.enum(['debit', 'credit']),
    amount: z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
    partyId: z.string().optional(),
    bankAccountId: z.string().optional(),
    cashRegisterId: z.string().optional(),
    tags: z.record(z.string(), z.unknown()).optional(),
    description: z.string().optional(),
  })
  .strict();

/**
 * `.strict()` rejects everything the server decides itself: the number,
 * the status, `postedAt`, `createdBy`, the reversal links.
 */
const postTransactionBodySchema = z
  .object({
    legalEntityId: z.string(),
    effectiveDate: isoDateString,
    currency: currencyEnum,
    sourceKind: manualSourceKindEnum,
    description: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    legs: z.array(legSchema).max(MAX_LEGS),
  })
  .strict();

/** `lineNumber` is the leg's position in the request, counted from 1. */
export type PostTransactionValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidAccountId'; lineNumber: number; details: InvalidIdError }
  | { kind: 'InvalidPartyId'; lineNumber: number; details: InvalidIdError }
  | { kind: 'InvalidBankAccountId'; lineNumber: number; details: InvalidIdError }
  | { kind: 'InvalidCashRegisterId'; lineNumber: number; details: InvalidIdError };

export function parsePostTransactionBody(
  raw: unknown,
): Result<PostTransactionInput, PostTransactionValidationError> {
  const shape = postTransactionBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const legalEntityIdResult = parseLegalEntityId(body.legalEntityId);
  if (!isOk(legalEntityIdResult)) {
    return err({ kind: 'InvalidLegalEntityId', details: legalEntityIdResult.error });
  }

  const legs: PostTransactionLegInput[] = [];
  for (const [index, rawLeg] of body.legs.entries()) {
    const lineNumber = index + 1;

    const accountIdResult = parseAccountId(rawLeg.accountId);
    if (!isOk(accountIdResult)) {
      return err({ kind: 'InvalidAccountId', lineNumber, details: accountIdResult.error });
    }
    const leg: PostTransactionLegInput = {
      accountId: accountIdResult.value,
      direction: rawLeg.direction,
      amount: money(BigInt(rawLeg.amount), body.currency),
    };

    if (rawLeg.partyId !== undefined) {
      const partyIdResult = parsePartyId(rawLeg.partyId);
      if (!isOk(partyIdResult)) {
        return err({ kind: 'InvalidPartyId', lineNumber, details: partyIdResult.error });
      }
      leg.partyId = partyIdResult.value;
    }
    if (rawLeg.bankAccountId !== undefined) {
      const bankAccountIdResult = parseBankAccountId(rawLeg.bankAccountId);
      if (!isOk(bankAccountIdResult)) {
        return err({
          kind: 'InvalidBankAccountId',
          lineNumber,
          details: bankAccountIdResult.error,
        });
      }
      leg.bankAccountId = bankAccountIdResult.value;
    }
    if (rawLeg.cashRegisterId !== undefined) {
      const cashRegisterIdResult = parseCashRegisterId(rawLeg.cashRegisterId);
      if (!isOk(cashRegisterIdResult)) {
        return err({
          kind: 'InvalidCashRegisterId',
          lineNumber,
          details: cashRegisterIdResult.error,
        });
      }
      leg.cashRegisterId = cashRegisterIdResult.value;
    }
    if (rawLeg.tags !== undefined) leg.tags = rawLeg.tags;
    if (rawLeg.description !== undefined) leg.description = rawLeg.description;
    legs.push(leg);
  }

  const input: PostTransactionInput = {
    legalEntityId: legalEntityIdResult.value,
    effectiveDate: body.effectiveDate,
    sourceKind: body.sourceKind,
    legs,
  };
  if (body.description !== undefined) input.description = body.description;
  if (body.metadata !== undefined) input.metadata = body.metadata;
  return ok(input);
}

// -----------------------------------------------------------------------------
// POST /v1/transactions/:id/reverse body
// -----------------------------------------------------------------------------

const reverseTransactionBodySchema = z
  .object({
    effectiveDate: isoDateString.optional(),
    reason: z.string().min(1).optional(),
  })
  .strict();

export type ReverseTransactionValidationError = {
  kind: 'InvalidBody';
  issues: z.core.$ZodIssue[];
};

/** The body is optional; an absent one means "same date, no reason". */
export function parseReverseTransactionBody(
  raw: unknown,
  transactionId: TransactionId,
): Result<ReverseTransactionInput, ReverseTransactionValidationError> {
  const candidate = raw === null || raw === undefined ? {} : raw;
  const shape = reverseTransactionBodySchema.safeParse(candidate);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const input: ReverseTransactionInput = { transactionId };
  if (shape.data.effectiveDate !== undefined) input.effectiveDate = shape.data.effectiveDate;
  if (shape.data.reason !== undefined) input.reason = shape.data.reason;
  return ok(input);
}
