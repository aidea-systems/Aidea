import { isOk } from '@bi/core';
import { withTenantTx } from '@bi/db';
import {
  type AddToTabError,
  type RemoveFromTabError,
  type TabChange,
  addToTab,
  payTab,
  readTableTab,
  removeFromTab,
} from '@bi/table-service';
import { findReceiptById } from '@bi/till';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { readStaffSessionToken } from '../../lib/staff-session-header.js';
import { parseDiningTableIdPathParam } from '../../validation/table-service/floor.js';
import {
  parseAddToTabBody,
  parsePayTabBody,
  parseRemoveFromTabBody,
  parseTabIdPathParam,
} from '../../validation/table-service/tabs.js';
import { replyWithIssueError, serializeReceiptWithDetails } from '../till/receipts.js';
import {
  TABLE_SERVICE_BASE_PATH,
  type TableServiceRouteContext,
  replyWithBadId,
  replyWithUnitError,
} from './context.js';
import { serializeTab } from './serialize.js';

/**
 * Tabs: what a table has ordered and not yet paid (docs/modules/
 * table-service.md; ADR 0023).
 *
 *   GET  .../table-service/tables/:id/tab            the table's open tab, or `"tab": null`
 *   POST .../table-service/tables/:id/tab/lines      put something on
 *   POST .../table-service/tables/:id/tab/removals   take something off
 *   POST .../table-service/tabs/:id/pay              the table pays
 *
 * Putting on is `{ clientRequestId, lines: [{ articleId, quantity }] }`;
 * the table's tab is opened by the first of these. Taking off is
 * `{ clientRequestId, articleId, quantity, reason }`: nothing is
 * deleted, the removal is recorded with who and why, and a tab with
 * nothing left on it is closed as `emptied`. Both answer with the tab
 * as it is afterwards.
 *
 * Paying is `{ version, tillRegisterId, paymentMethod, clientRequestId }`
 * and answers with the receipt, exactly as a sale at the till does,
 * plus `tabId`. `version` is the tab's version as the client last read
 * it; a tab that changed since is refused with `TabChanged` and the
 * version it has now.
 *
 * No request carries an amount. A tab's totals are worked out from
 * today's prices on reading; the receipt's prices are read by the till.
 *
 * Who is at the table comes from the header `x-staff-session`.
 * `clientRequestId` is a UUID the client makes up per request and sends
 * again unchanged when it repeats one: a new write answers 201, a
 * repeat 200 with `"repeated": true`.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body or id
 *   403 - `staff_session_not_valid`. Never 401.
 *   404 - no such table, tab or article in this unit
 *   409 - the table is out of use; the article is not on sale; the
 *         table has no open tab or not that much of the article on it;
 *         the tab is not open or has changed; the client request id
 *         belongs to another sale; or the till refused the sale, with
 *         the code a sale at the till would get (no open shift, no OIB,
 *         a register that cannot sell, ...)
 */
const TABLE_TAB = `${TABLE_SERVICE_BASE_PATH}/tables/:id/tab`;
const TABS = `${TABLE_SERVICE_BASE_PATH}/tabs`;

export function registerTabRoutes(app: FastifyInstance, ctx: TableServiceRouteContext): void {
  const preHandler = ctx.guard;

  app.get(TABLE_TAB, { preHandler }, async (request, reply) => {
    const path = parseDiningTableIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'dining_table', path);
    const unit = guardedBusinessUnit(request);

    const result = await withTenantTx(ctx.userDb, (tx) =>
      readTableTab(tx, ctx.deps, unit.id, path.id),
    );
    if (!isOk(result)) {
      return reply.code(404).send({ error: 'dining_table_not_found', ...result.error });
    }
    return reply.code(200).send({ tab: result.value === null ? null : serializeTab(result.value) });
  });

  app.post(`${TABLE_TAB}/lines`, { preHandler }, async (request, reply) => {
    const token = readStaffSessionToken(request);
    if (token === null) {
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    const path = parseDiningTableIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'dining_table', path);
    const body = parseAddToTabBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidClientRequestId':
          return reply.code(400).send({ error: 'invalid_client_request_id' });
        case 'InvalidArticleId':
          return reply
            .code(400)
            .send({ error: 'invalid_article_id', lineNumber: e.lineNumber, details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);

    const result = await addToTab(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      staffSessionToken: token,
      diningTableId: path.id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithAddError(reply, result.error);
    return replyWithChange(reply, result.value);
  });

  app.post(`${TABLE_TAB}/removals`, { preHandler }, async (request, reply) => {
    const token = readStaffSessionToken(request);
    if (token === null) {
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    const path = parseDiningTableIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'dining_table', path);
    const body = parseRemoveFromTabBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidClientRequestId':
          return reply.code(400).send({ error: 'invalid_client_request_id' });
        case 'InvalidArticleId':
          return reply.code(400).send({ error: 'invalid_article_id', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);

    const result = await removeFromTab(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      staffSessionToken: token,
      diningTableId: path.id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithRemoveError(reply, result.error);
    return replyWithChange(reply, result.value);
  });

  app.post(`${TABS}/:id/pay`, { preHandler }, async (request, reply) => {
    const token = readStaffSessionToken(request);
    if (token === null) {
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    const path = parseTabIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'tab', path);
    const body = parsePayTabBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidClientRequestId':
          return reply.code(400).send({ error: 'invalid_client_request_id' });
        case 'InvalidTillRegisterId':
          return reply.code(400).send({ error: 'invalid_till_register_id', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);

    const result = await payTab(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      staffSessionToken: token,
      tabId: path.id,
      ...body.value,
    });
    if (!isOk(result)) {
      const e = result.error;
      switch (e.kind) {
        case 'StaffSessionNotValid':
          return reply.code(403).send({ error: 'staff_session_not_valid' });
        case 'TabNotFound':
          return reply.code(404).send({ error: 'tab_not_found', ...e });
        case 'TabNotOpen':
        case 'TabChanged':
        case 'ClientRequestIdAlreadyUsed':
          return reply.code(409).send({ error: e.kind, ...e });
        case 'ReceiptRefused':
          // The till's refusal, answered as the till's own route would:
          // a tablet handles "no open shift" the same way wherever it
          // meets it.
          return replyWithIssueError(reply, e.error);
      }
    }

    const paid = result.value;
    if (paid.fiscalizationFault !== null) {
      // The receipt is committed and `pending`. Say so in the log; the
      // answer below is still the receipt.
      request.log.error(
        { err: paid.fiscalizationFault.error, receiptId: paid.receiptId, tabId: paid.tab.id },
        'Tab paid, but the fiscalization of its receipt could not be attempted or recorded',
      );
    }
    // The receipt is the till's to read, and it goes out in the till's
    // own shape: a tablet shows it with the screen it has for a sale.
    const details = await withTenantTx(ctx.userDb, (tx) =>
      findReceiptById(tx, unit.id, paid.receiptId),
    );
    if (details === null) {
      throw new Error(`receipt ${paid.receiptId} of paid tab ${paid.tab.id} not found`);
    }
    return reply.code(paid.repeated ? 200 : 201).send({
      ...serializeReceiptWithDetails(details),
      repeated: paid.repeated,
      tabId: paid.tab.id,
    });
  });
}

/** The answer to a change that went through: the tab as it now is. */
function replyWithChange(reply: FastifyReply, change: TabChange): FastifyReply {
  return reply
    .code(change.repeated ? 200 : 201)
    .send({ tab: serializeTab(change), repeated: change.repeated });
}

function replyWithAddError(reply: FastifyReply, e: AddToTabError): FastifyReply {
  switch (e.kind) {
    case 'StaffSessionNotValid':
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    case 'BusinessUnitNotFound':
    case 'BusinessUnitInactive':
      return replyWithUnitError(reply, e);
    case 'DiningTableNotFound':
      return reply.code(404).send({ error: 'dining_table_not_found', ...e });
    case 'ArticleNotFound':
      return reply.code(404).send({ error: 'article_not_found', ...e });
    case 'NoLines':
    case 'TooManyLines':
    case 'InvalidQuantity':
      // The request schema already refuses these; this is for completeness.
      return reply.code(400).send({ error: e.kind, ...e });
    case 'DiningTableInactive':
    case 'ArticleNotOnSale':
      return reply.code(409).send({ error: e.kind, ...e });
  }
}

function replyWithRemoveError(reply: FastifyReply, e: RemoveFromTabError): FastifyReply {
  switch (e.kind) {
    case 'StaffSessionNotValid':
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    case 'BusinessUnitNotFound':
    case 'BusinessUnitInactive':
      return replyWithUnitError(reply, e);
    case 'DiningTableNotFound':
      return reply.code(404).send({ error: 'dining_table_not_found', ...e });
    case 'InvalidQuantity':
    case 'InvalidRemovalReason':
      // The request schema already refuses these; this is for completeness.
      return reply.code(400).send({ error: e.kind, ...e });
    case 'NoOpenTab':
    case 'NotOnTab':
      return reply.code(409).send({ error: e.kind, ...e });
  }
}
