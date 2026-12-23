import { type Money, isOk } from '@bi/core';
import { withTenantTx } from '@bi/db';
import {
  type CancelReceiptError,
  type IssueDocumentError,
  type IssueReceiptError,
  type IssuedReceipt,
  NOT_FISCALIZED_NOTICE,
  type NoOpenShiftError,
  type OperatorError,
  type Receipt,
  type ReceiptIssuer,
  type ReceiptReference,
  type ReceiptWithDetails,
  type RegisterError,
  cancelReceipt,
  findReceiptById,
  formatReceiptNumber,
  isPassThroughLine,
  issueReceipt,
  listReceipts,
  readReceiptIssuer,
} from '@bi/till';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { readStaffSessionToken } from '../../lib/staff-session-header.js';
import { bigintToSafeNumber } from '../../serialize/bigint.js';
import {
  parseCancelReceiptBody,
  parseIssueReceiptBody,
  parseListReceiptsQuery,
  parseReceiptIdPathParam,
} from '../../validation/till/receipts.js';
import { TILL_BASE_PATH, type TillRouteContext, replyWithUnitError } from './context.js';

/**
 * Receipts of a business unit (docs/modules/till.md, "Receipt"; ADR 0022):
 *
 *   POST .../till/receipts             ring up a sale
 *   POST .../till/receipts/:id/cancel  cancel a receipt (storno)
 *   GET  .../till/receipts             newest first; businessDateFrom,
 *                                      businessDateTo, tillRegisterId,
 *                                      staffMemberId, kind, shiftId
 *   GET  .../till/receipts/:id         with lines, tax lines and who issued it
 *
 * A sale is `{ tillRegisterId, paymentMethod, clientRequestId, lines:
 * [{ articleId, quantity }] }`. It carries no amounts: prices and tax
 * rates are read on the server. Who is selling comes from the header
 * `x-staff-session`; a PIN never appears here.
 *
 * `clientRequestId` is a UUID the client makes up per sale and sends
 * again unchanged when it repeats a request. A new receipt answers 201;
 * a repeat answers 200 with the same receipt and `"repeated": true`.
 *
 * Amounts are integer minor units of the receipt's `currency`. A
 * receipt fiscalized by the simulator carries `fiscal.notice`, the
 * sentence that must be shown and printed with it. The operator's OIB
 * is stored for the tax authority and is not returned.
 *
 * There is no PATCH and no DELETE: a receipt is never edited. What was
 * rung up wrongly is cancelled: `{ reason, clientRequestId }` to
 * `.../cancel` issues a second receipt, of `kind` `cancellation`, with
 * the same lines and negative amounts, and answers with it like a sale
 * (201, or 200 when repeated). A receipt names the one it cancels in
 * `cancels` and the one that cancelled it in `cancelledBy`.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body, query, id or cursor
 *   403 - `staff_session_not_valid`: no staff session, or one that is
 *         not valid at this unit. Never 401, which would mean the
 *         tablet's own sign-in is invalid.
 *   404 - no such receipt, till register or article in this unit
 *   409 - the sale is refused for what it is: the staff member has no
 *         OIB, the till is not set up, the register cannot be sold
 *         from, an article or its tax class is inactive or priced in
 *         another currency, the total is zero, the register has no
 *         open shift, the accounting period is closed, or the ledger
 *         refused the entry. For a cancellation:
 *         the receipt is already cancelled or is itself a cancellation,
 *         its register cannot issue a receipt, or the client request id
 *         was used for another receipt.
 */
const BASE = `${TILL_BASE_PATH}/receipts`;

export function registerReceiptRoutes(app: FastifyInstance, ctx: TillRouteContext): void {
  const preHandler = ctx.guard;

  app.post(BASE, { preHandler }, async (request, reply) => {
    const token = readStaffSessionToken(request);
    if (token === null) {
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    const body = parseIssueReceiptBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidTillRegisterId':
          return reply.code(400).send({ error: 'invalid_till_register_id', details: e.details });
        case 'InvalidClientRequestId':
          return reply.code(400).send({ error: 'invalid_client_request_id' });
        case 'InvalidArticleId':
          return reply
            .code(400)
            .send({ error: 'invalid_article_id', lineNumber: e.lineNumber, details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);

    const result = await issueReceipt(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      staffSessionToken: token,
      ...body.value,
    });
    if (!isOk(result)) {
      return replyWithIssueError(reply, result.error);
    }

    return replyWithIssued(request, reply, result.value);
  });

  app.post(`${BASE}/:id/cancel`, { preHandler }, async (request, reply) => {
    const token = readStaffSessionToken(request);
    if (token === null) {
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    const path = parseReceiptIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_receipt_id') {
      return reply.code(400).send({ error: 'invalid_receipt_id', details: path.details });
    }
    const body = parseCancelReceiptBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidClientRequestId':
          return reply.code(400).send({ error: 'invalid_client_request_id' });
      }
    }
    const unit = guardedBusinessUnit(request);

    const result = await cancelReceipt(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      staffSessionToken: token,
      receiptId: path.id,
      ...body.value,
    });
    if (!isOk(result)) {
      return replyWithCancelError(reply, result.error);
    }
    return replyWithIssued(request, reply, result.value);
  });

  app.get(BASE, { preHandler }, async (request, reply) => {
    const parsed = parseListReceiptsQuery(request.query);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidQuery':
          return reply.code(400).send({ error: 'invalid_query', issues: e.issues });
        case 'InvalidTillRegisterId':
          return reply.code(400).send({ error: 'invalid_till_register_id', details: e.details });
        case 'InvalidStaffMemberId':
          return reply.code(400).send({ error: 'invalid_staff_member_id', details: e.details });
        case 'InvalidTillShiftId':
          return reply.code(400).send({ error: 'invalid_till_shift_id', details: e.details });
        case 'InvalidCursor':
          return reply.code(400).send({ error: 'invalid_cursor', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(ctx.userDb, (tx) =>
      listReceipts(tx, unit.id, filters, cursor, limit),
    );
    return reply.code(200).send({
      receipts: page.receipts.map(serializeReceipt),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get(`${BASE}/:id`, { preHandler }, async (request, reply) => {
    const path = parseReceiptIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_receipt_id') {
      return reply.code(400).send({ error: 'invalid_receipt_id', details: path.details });
    }
    const unit = guardedBusinessUnit(request);

    // One read, so that the receipt and who issued it are of one moment.
    const found = await withTenantTx(ctx.userDb, async (tx) => {
      const details = await findReceiptById(tx, unit.id, path.id);
      if (details === null) return null;
      return { details, issuer: await readReceiptIssuer(tx, ctx.deps, details.receipt) };
    });
    if (found === null) {
      return reply.code(404).send({ error: 'receipt_not_found' });
    }
    return reply.code(200).send({
      ...serializeReceiptWithDetails(found.details),
      issuer: serializeIssuer(found.issuer),
    });
  });
}

/** The answer to a sale or a cancellation that went through: the receipt. */
function replyWithIssued(
  request: FastifyRequest,
  reply: FastifyReply,
  issued: IssuedReceipt,
): FastifyReply {
  if (issued.fiscalizationFault !== null) {
    // The receipt is committed and `pending`. Say so in the log; the
    // answer below is still the receipt.
    request.log.error(
      { err: issued.fiscalizationFault.error, receiptId: issued.receipt.id },
      'Receipt issued, but its fiscalization could not be attempted or recorded',
    );
  }
  return reply
    .code(issued.repeated ? 200 : 201)
    .send({ ...serializeReceiptWithDetails(issued), repeated: issued.repeated });
}

/**
 * What a sale and a cancellation can both be refused for: who, from
 * which register, and in which shift.
 */
function replyWithOperatorOrRegisterError(
  reply: FastifyReply,
  e: OperatorError | RegisterError | NoOpenShiftError,
): FastifyReply {
  switch (e.kind) {
    case 'StaffSessionNotValid':
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    case 'TillRegisterNotFound':
      return reply.code(404).send({ error: 'till_register_not_found', ...e });
    case 'StaffMemberHasNoOib':
    case 'TillRegisterNotUsable':
    // Nobody has counted the drawer in: open a shift on the register first.
    case 'NoOpenShift':
      return reply.code(409).send({ error: e.kind, ...e });
  }
}

function replyWithPeriodClosed(
  reply: FastifyReply,
  e: Extract<IssueReceiptError, { kind: 'AccountingPeriodClosed' }>,
): FastifyReply {
  return reply.code(409).send({
    error: e.kind,
    kind: e.kind,
    businessDate: e.businessDate.toISOString().slice(0, 10),
    periodId: e.periodId,
  });
}

/**
 * Exported for a module that has the receipt of its own document
 * cancelled (a hotel guest's invoice): the till refuses it for the same
 * reasons and they are answered the same way.
 */
export function replyWithCancelError(reply: FastifyReply, e: CancelReceiptError): FastifyReply {
  switch (e.kind) {
    // The person at the till does not hold cancel-receipts (ADR 0026, decision 16).
    case 'StaffNotPermitted':
      return reply.code(403).send({ error: 'staff_not_permitted', ...e });
    case 'StaffSessionNotValid':
    case 'StaffMemberHasNoOib':
    case 'TillRegisterNotFound':
    case 'TillRegisterNotUsable':
    case 'NoOpenShift':
      return replyWithOperatorOrRegisterError(reply, e);
    case 'BusinessUnitNotFound':
    case 'BusinessUnitInactive':
      return replyWithUnitError(reply, e);
    case 'ReceiptNotFound':
      return reply.code(404).send({ error: 'receipt_not_found', ...e });
    case 'InvalidCancellationReason':
      // The request schema already refuses this; here for completeness.
      return reply.code(400).send({ error: e.kind, ...e });
    case 'CannotCancelACancellation':
    case 'ReceiptAlreadyCancelled':
    case 'ClientRequestIdAlreadyUsed':
    // A receipt issued for another module's document, a hotel guest's
    // bill for one: only that module may have it cancelled.
    case 'ReceiptOwnedByModule':
      return reply.code(409).send({ error: e.kind, ...e });
    case 'AccountingPeriodClosed':
      return replyWithPeriodClosed(reply, e);
    case 'LedgerRefused':
      return reply.code(409).send({ error: e.kind, kind: e.kind, reason: e.error.kind });
  }
}

/**
 * Exported for table service, whose payment of a tab is refused by the
 * till for the same reasons and answers them the same way.
 */
export function replyWithIssueError(reply: FastifyReply, e: IssueReceiptError): FastifyReply {
  switch (e.kind) {
    case 'StaffSessionNotValid':
    case 'StaffMemberHasNoOib':
    case 'TillRegisterNotFound':
    case 'TillRegisterNotUsable':
    case 'NoOpenShift':
      return replyWithOperatorOrRegisterError(reply, e);
    case 'BusinessUnitNotFound':
    case 'BusinessUnitInactive':
      return replyWithUnitError(reply, e);
    case 'ArticleNotFound':
      return reply.code(404).send({ error: 'article_not_found', ...e });
    case 'NoLines':
    case 'InvalidQuantity':
      // The request schema already refuses these; this is for completeness.
      return reply.code(400).send({ error: e.kind, ...e });
    case 'TillNotSetUp':
    case 'ArticleInactive':
    case 'ArticleCurrencyMismatch':
    case 'TaxClassInactive':
    case 'ZeroTotal':
      return reply.code(409).send({ error: e.kind, ...e });
    case 'AccountingPeriodClosed':
      return replyWithPeriodClosed(reply, e);
    case 'LedgerRefused':
      // The ledger's error can hold Money (a bigint), so it is not
      // spread; its kind says what is wrong with the till's setup.
      return reply.code(409).send({ error: e.kind, kind: e.kind, reason: e.error.kind });
  }
}

/**
 * Exported for a module whose document the till refuses to issue a
 * receipt for (a hotel guest's bill): the reasons a sale is refused for
 * are answered as above, the ones only a document has as 409, because
 * each says the venue's own setup is wrong and none is the caller's
 * request.
 */
export function replyWithIssueDocumentError(
  reply: FastifyReply,
  e: IssueDocumentError,
): FastifyReply {
  switch (e.kind) {
    case 'StaffSessionNotValid':
    case 'StaffMemberHasNoOib':
    case 'TillRegisterNotFound':
    case 'TillRegisterNotUsable':
    case 'NoOpenShift':
      return replyWithOperatorOrRegisterError(reply, e);
    case 'BusinessUnitNotFound':
    case 'BusinessUnitInactive':
      return replyWithUnitError(reply, e);
    case 'NoLines':
    case 'TillNotSetUp':
    case 'LineCurrencyMismatch':
    case 'TaxClassNotFound':
    case 'PassThroughAccountNotUsable':
    case 'ZeroTotal':
    case 'DocumentAlreadyIssued':
      return reply.code(409).send({ error: e.kind, ...e });
    case 'BusinessCashLimitExceeded':
      // Money is a bigint and is not spread: both go out as whole minor
      // units beside their currency.
      return reply.code(409).send({
        error: e.kind,
        kind: e.kind,
        limit: { amount: amount(e.limit, 'limit'), currency: e.limit.currency },
        total: { amount: amount(e.total, 'total'), currency: e.total.currency },
      });
    case 'AccountingPeriodClosed':
      return replyWithPeriodClosed(reply, e);
    case 'LedgerRefused':
      return reply.code(409).send({ error: e.kind, kind: e.kind, reason: e.error.kind });
  }
}

const amount = (m: Money, field: string): number => bigintToSafeNumber(m.amount, field);

/** A receipt without its lines, as the listing returns it. */
function serializeReceipt(receipt: Receipt): Record<string, unknown> {
  return {
    id: receipt.id,
    tenantId: receipt.tenantId,
    businessUnitId: receipt.businessUnitId,
    legalEntityId: receipt.legalEntityId,
    tillRegisterId: receipt.tillRegisterId,
    cashRegisterId: receipt.cashRegisterId,
    // As printed: number/premises/register.
    receiptNumber: formatReceiptNumber(receipt),
    number: receipt.number,
    numberYear: receipt.numberYear,
    premisesCode: receipt.premisesCode,
    registerCode: receipt.registerCode,
    issuedAt: receipt.issuedAt.toISOString(),
    businessDate: receipt.businessDate.toISOString().slice(0, 10),
    staffMemberId: receipt.staffMemberId,
    operatorName: receipt.operatorName,
    paymentMethod: receipt.paymentMethod,
    currency: receipt.total.currency,
    total: amount(receipt.total, 'total'),
    totalNet: amount(receipt.totalNet, 'totalNet'),
    totalVat: amount(receipt.totalVat, 'totalVat'),
    totalConsumptionTax: amount(receipt.totalConsumptionTax, 'totalConsumptionTax'),
    // What on the receipt is neither revenue nor a base for VAT (a
    // guest's tourist tax). Zero on a sale over the counter. The four
    // parts add up to `total`.
    totalPassThrough: amount(receipt.totalPassThrough, 'totalPassThrough'),
    // The module whose document the receipt was issued for, or null.
    // Such a receipt is cancelled only through that module.
    sourceModule: receipt.sourceModule,
    sourceId: receipt.sourceId,
    // The business the receipt was issued to, as it stands on the paper,
    // or null. Its OIB can be a person's: it is never logged.
    buyer:
      receipt.buyer === null
        ? null
        : { name: receipt.buyer.name, address: receipt.buyer.address, oib: receipt.buyer.oib },
    clientRequestId: receipt.clientRequestId,
    transactionId: receipt.transactionId,
    // `sale`, or `cancellation` with what it cancels and why. On a sale
    // that was cancelled, `cancelledByReceiptId` names the cancellation.
    kind: receipt.kind,
    cancelsReceiptId: receipt.cancelsReceiptId,
    cancellationReason: receipt.cancellationReason,
    cancelledByReceiptId: receipt.cancelledByReceiptId,
    // The till shift it was issued in.
    shiftId: receipt.shiftId,
    fiscal: {
      status: receipt.fiscalStatus,
      mode: receipt.fiscalMode,
      zki: receipt.zki,
      jir: receipt.jir,
      fiscalizedAt: receipt.fiscalizedAt === null ? null : receipt.fiscalizedAt.toISOString(),
      attempts: receipt.fiscalAttempts,
      lastError: receipt.fiscalLastError,
      // No tax authority has seen a simulated receipt, and whatever
      // shows or prints it must say so in these words.
      notice: receipt.fiscalMode === 'simulated' ? NOT_FISCALIZED_NOTICE : null,
    },
    createdAt: receipt.createdAt.toISOString(),
  };
}

/**
 * Who issued a receipt, as a printed receipt says it: the company and
 * the premises its register is in, as they are when the receipt is read
 * (till.md, "A receipt as printed"). The company's OIB is on every
 * receipt it hands out; nothing here is private.
 */
function serializeIssuer(issuer: ReceiptIssuer): Record<string, unknown> {
  return {
    name: issuer.name,
    oib: issuer.oib,
    premises: {
      code: issuer.premises.code,
      name: issuer.premises.name,
      address: {
        street: issuer.premises.address.street,
        postalCode: issuer.premises.address.postalCode,
        city: issuer.premises.address.city,
        country: issuer.premises.address.country,
      },
    },
  };
}

/** Another receipt, named the way it is printed. */
function serializeReference(reference: ReceiptReference | null): Record<string, unknown> | null {
  if (reference === null) return null;
  return {
    id: reference.id,
    receiptNumber: formatReceiptNumber(reference),
    issuedAt: reference.issuedAt.toISOString(),
  };
}

/** Exported for table service: a paid tab answers with its receipt in this shape. */
export function serializeReceiptWithDetails(details: ReceiptWithDetails): Record<string, unknown> {
  return {
    ...serializeReceipt(details.receipt),
    cancels: serializeReference(details.cancels),
    cancelledBy: serializeReference(details.cancelledBy),
    lines: details.lines.map((line) => ({
      lineNumber: line.lineNumber,
      articleId: line.articleId,
      articleName: line.articleName,
      articleGroupName: line.articleGroupName,
      quantity: line.quantity,
      unitPrice: amount(line.unitPrice, 'lines.unitPrice'),
      lineTotal: amount(line.lineTotal, 'lines.lineTotal'),
      taxClassId: line.taxClassId,
      vatRateBp: line.vatRateBp,
      consumptionTaxRateBp: line.consumptionTaxRateBp,
      // A pass-through line is on the receipt and is nothing sold: no
      // article, no tax class, rates of zero.
      passThrough: isPassThroughLine(line),
    })),
    taxes: details.taxes.map((tax) => ({
      vatRateBp: tax.vatRateBp,
      consumptionTaxRateBp: tax.consumptionTaxRateBp,
      gross: amount(tax.gross, 'taxes.gross'),
      net: amount(tax.net, 'taxes.net'),
      vat: amount(tax.vat, 'taxes.vat'),
      consumptionTax: amount(tax.consumptionTax, 'taxes.consumptionTax'),
    })),
  };
}
