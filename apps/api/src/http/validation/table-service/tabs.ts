import {
  type ArticleId,
  type InvalidIdError,
  type Result,
  type TabId,
  type TillRegisterId,
  err,
  isOk,
  isValidUuid,
  ok,
  parseArticleId,
  parseTabId,
  parseTillRegisterId,
} from '@bi/core';
import {
  TAB_LINE_QUANTITY_MAX,
  TAB_REMOVAL_REASON_MAX_LENGTH,
  TAB_REQUEST_MAX_LINES,
} from '@bi/table-service';
import { PAYMENT_METHODS, type PaymentMethod } from '@bi/till';
import { z } from 'zod';

/**
 * Request validation for tabs, in the usual two stages: Zod for shape,
 * then the domain parsers for ids.
 *
 * Nothing here carries an amount, a price or a tax rate, and the
 * schemas are strict, so a client that sends one is told so: the server
 * reads them itself.
 */

// The client's own id for a request: a UUID. Stored lower-cased by the
// database, so the same id in another letter case is the same request.
const clientRequestIdSchema = z.string();
const quantitySchema = z.number().int().min(1).max(TAB_LINE_QUANTITY_MAX);

export type TabBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidClientRequestId' };

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedTabIdParam =
  | { kind: 'ok'; id: TabId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_id'; details: InvalidIdError };

export function parseTabIdPathParam(raw: unknown): ParsedTabIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const id = parseTabId(shape.data.id);
  if (!isOk(id)) return { kind: 'invalid_id', details: id.error };
  return { kind: 'ok', id: id.value };
}

// -----------------------------------------------------------------------------
// POST .../tables/:id/tab/lines body
// -----------------------------------------------------------------------------

const addBodySchema = z
  .object({
    clientRequestId: clientRequestIdSchema,
    lines: z
      .array(z.object({ articleId: z.string(), quantity: quantitySchema }).strict())
      .min(1)
      .max(TAB_REQUEST_MAX_LINES),
  })
  .strict();

export type AddToTabBodyError =
  | TabBodyError
  | { kind: 'InvalidArticleId'; lineNumber: number; details: InvalidIdError };

export type ParsedAddToTabBody = {
  clientRequestId: string;
  lines: { articleId: ArticleId; quantity: number }[];
};

export function parseAddToTabBody(raw: unknown): Result<ParsedAddToTabBody, AddToTabBodyError> {
  const shape = addBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  if (!isValidUuid(b.clientRequestId)) return err({ kind: 'InvalidClientRequestId' });

  const lines: ParsedAddToTabBody['lines'] = [];
  for (const [index, line] of b.lines.entries()) {
    const articleId = parseArticleId(line.articleId);
    if (!isOk(articleId)) {
      return err({ kind: 'InvalidArticleId', lineNumber: index + 1, details: articleId.error });
    }
    lines.push({ articleId: articleId.value, quantity: line.quantity });
  }
  return ok({ clientRequestId: b.clientRequestId, lines });
}

// -----------------------------------------------------------------------------
// POST .../tables/:id/tab/removals body
// -----------------------------------------------------------------------------

/** The reason is trimmed here; an empty one is refused. */
const removeBodySchema = z
  .object({
    clientRequestId: clientRequestIdSchema,
    articleId: z.string(),
    quantity: quantitySchema,
    reason: z.string().trim().min(1).max(TAB_REMOVAL_REASON_MAX_LENGTH),
  })
  .strict();

export type RemoveFromTabBodyError =
  | TabBodyError
  | { kind: 'InvalidArticleId'; details: InvalidIdError };

export type ParsedRemoveFromTabBody = {
  clientRequestId: string;
  articleId: ArticleId;
  quantity: number;
  reason: string;
};

export function parseRemoveFromTabBody(
  raw: unknown,
): Result<ParsedRemoveFromTabBody, RemoveFromTabBodyError> {
  const shape = removeBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  if (!isValidUuid(b.clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  const articleId = parseArticleId(b.articleId);
  if (!isOk(articleId)) return err({ kind: 'InvalidArticleId', details: articleId.error });
  return ok({
    clientRequestId: b.clientRequestId,
    articleId: articleId.value,
    quantity: b.quantity,
    reason: b.reason,
  });
}

// -----------------------------------------------------------------------------
// POST .../tabs/:id/pay body
// -----------------------------------------------------------------------------

const payBodySchema = z
  .object({
    // The tab's version as the client last read it.
    version: z.number().int().min(0),
    tillRegisterId: z.string(),
    paymentMethod: z.enum(PAYMENT_METHODS),
    clientRequestId: clientRequestIdSchema,
  })
  .strict();

export type PayTabBodyError =
  | TabBodyError
  | { kind: 'InvalidTillRegisterId'; details: InvalidIdError };

export type ParsedPayTabBody = {
  version: number;
  tillRegisterId: TillRegisterId;
  paymentMethod: PaymentMethod;
  clientRequestId: string;
};

export function parsePayTabBody(raw: unknown): Result<ParsedPayTabBody, PayTabBodyError> {
  const shape = payBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  if (!isValidUuid(b.clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  const tillRegisterId = parseTillRegisterId(b.tillRegisterId);
  if (!isOk(tillRegisterId)) {
    return err({ kind: 'InvalidTillRegisterId', details: tillRegisterId.error });
  }
  return ok({
    version: b.version,
    tillRegisterId: tillRegisterId.value,
    paymentMethod: b.paymentMethod,
    clientRequestId: b.clientRequestId,
  });
}
