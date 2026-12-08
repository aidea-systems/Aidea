import { type Money, isOk } from '@bi/core';
import { withTenantTx } from '@bi/db';
import {
  type IssueReceiptError,
  NOT_FISCALIZED_NOTICE,
  type Receipt,
  type ReceiptWithDetails,
  findReceiptById,
  formatReceiptNumber,
  issueReceipt,
  listReceipts,
} from '@bi/till';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { readStaffSessionToken } from '../../lib/staff-session-header.js';
import { bigintToSafeNumber } from '../../serialize/bigint.js';
import {
  parseIssueReceiptBody,
  parseListReceiptsQuery,
  parseReceiptIdPathParam,
} from '../../validation/till/receipts.js';
import { TILL_BASE_PATH, type TillRouteContext, replyWithUnitError } from './context.js';

/**
 * Receipts of a business unit (docs/modules/till.md, "Receipt"; ADR 0022):
 *
 *   POST .../till/receipts        ring up a sale
 *   GET  .../till/receipts        newest first; businessDateFrom,
 *                                 businessDateTo, tillRegisterId,
 *                                 staffMemberId
 *   GET  .../till/receipts/:id    with lines and tax lines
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
 * There is no PATCH and no DELETE: a receipt is never edited.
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
 *         another currency, the total is zero, the accounting period is
 *         closed, or the ledger refused the entry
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

    const issued = result.value;
    if (issued.fiscalizationFault !== null) {
      // The sale is committed and the receipt is `pending`. Say so in
      // the log; the answer below is still the receipt.
      request.log.error(
        { err: issued.fiscalizationFault.error, receiptId: issued.receipt.id },
        'Receipt issued, but its fiscalization could not be attempted or recorded',
      );
    }
    return reply
      .code(issued.repeated ? 200 : 201)
      .send({ ...serializeReceiptWithDetails(issued), repeated: issued.repeated });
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

    const details = await withTenantTx(ctx.userDb, (tx) => findReceiptById(tx, unit.id, path.id));
    if (details === null) {
      return reply.code(404).send({ error: 'receipt_not_found' });
    }
    return reply.code(200).send(serializeReceiptWithDetails(details));
  });
}

function replyWithIssueError(reply: FastifyReply, e: IssueReceiptError): FastifyReply {
  switch (e.kind) {
    case 'StaffSessionNotValid':
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    case 'BusinessUnitNotFound':
    case 'BusinessUnitInactive':
      return replyWithUnitError(reply, e);
    case 'TillRegisterNotFound':
      return reply.code(404).send({ error: 'till_register_not_found', ...e });
    case 'ArticleNotFound':
      return reply.code(404).send({ error: 'article_not_found', ...e });
    case 'NoLines':
    case 'InvalidQuantity':
      // The request schema already refuses these; this is for completeness.
      return reply.code(400).send({ error: e.kind, ...e });
    case 'StaffMemberHasNoOib':
    case 'TillNotSetUp':
    case 'TillRegisterNotUsable':
    case 'ArticleInactive':
    case 'ArticleCurrencyMismatch':
    case 'TaxClassInactive':
    case 'ZeroTotal':
      return reply.code(409).send({ error: e.kind, ...e });
    case 'AccountingPeriodClosed':
      return reply.code(409).send({
        error: e.kind,
        kind: e.kind,
        businessDate: e.businessDate.toISOString().slice(0, 10),
        periodId: e.periodId,
      });
    case 'LedgerRefused':
      // The ledger's error can hold Money (a bigint), so it is not
      // spread; its kind says what is wrong with the till's setup.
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
    clientRequestId: receipt.clientRequestId,
    transactionId: receipt.transactionId,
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

function serializeReceiptWithDetails(details: ReceiptWithDetails): Record<string, unknown> {
  return {
    ...serializeReceipt(details.receipt),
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
