import { isOk, match } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type PeriodNotOpenError,
  type PostTransactionError,
  type PostedTransaction,
  type ReverseTransactionError,
  type Transaction,
  type TransactionLeg,
  dateToIsoDateString,
  findTransactionById,
  findTransactionLegsByTransactionId,
  formatTransactionNumber,
  listTransactions,
  postTransaction,
  reverseTransaction,
} from '@bi/financial';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../cursors.js';
import { bigintToSafeNumber } from '../serialize/bigint.js';
import {
  type ListTransactionsValidationError,
  parseListTransactionsQuery,
  parsePostTransactionBody,
  parseReverseTransactionBody,
  parseTransactionIdPathParam,
} from '../validation/transactions.js';

/**
 * Ledger routes. Rules in docs/domain-model.md, Transaction, "Posting"
 * and "Reversal".
 *
 * Endpoints:
 *   GET  /v1/transactions              cursor-paginated headers, by
 *                                      (effectiveDate, id); filters
 *                                      legalEntityId, effectiveDateAfter,
 *                                      effectiveDateBefore (both
 *                                      inclusive), sourceKind, status
 *   GET  /v1/transactions/:id          one Transaction with its legs
 *   POST /v1/transactions              post a manual entry
 *   POST /v1/transactions/:id/reverse  reverse one; answers with the
 *                                      reversal
 *
 * There is no PATCH and no DELETE: a posted Transaction is immutable,
 * and reversal is the only correction.
 *
 * This is the hand-posting door. Operational modules do not come
 * through here; they call `LedgerPosting` inside their own transaction.
 *
 * Status codes:
 *   200 - reads
 *   201 - posted; reversed (the reversal is a new Transaction)
 *   400 - malformed request, or legs that break a posting rule (too
 *         few, a non-positive amount, debits unequal to credits)
 *   404 - not found or in another tenant; also a legal entity, account,
 *         party, bank account or cash register named in the request
 *   409 - the request is well formed but the ledger's state refuses it:
 *         period closed or locked, account inactive, not postable or in
 *         another currency, already reversed, itself a reversal, or
 *         caused by a module's document (a receipt is cancelled at the
 *         till, not reversed here)
 */
export interface TransactionsRoutesOptions {
  userDb: Database;
}

export const transactionsRoutes: FastifyPluginAsync<TransactionsRoutesOptions> = async (
  app,
  opts,
) => {
  app.get('/v1/transactions', async (request, reply) => {
    const parsed = parseListTransactionsQuery(request.query);
    if (!isOk(parsed)) {
      return replyWithListValidationError(reply, parsed.error);
    }
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(opts.userDb, (tx) =>
      listTransactions(tx, filters, cursor, limit),
    );

    return reply.code(200).send({
      transactions: page.transactions.map(serializeTransaction),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get('/v1/transactions/:id', async (request, reply) => {
    const path = parseTransactionIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_transaction_id') {
      return reply.code(400).send({ error: 'invalid_transaction_id', details: path.details });
    }

    const found = await withTenantTx(opts.userDb, async (tx) => {
      const transaction = await findTransactionById(tx, path.id);
      if (transaction === null) return null;
      return { transaction, legs: await findTransactionLegsByTransactionId(tx, path.id) };
    });
    if (found === null) {
      return reply.code(404).send({ error: 'transaction_not_found' });
    }
    return reply.code(200).send(serializePostedTransaction(found));
  });

  app.post('/v1/transactions', async (request, reply) => {
    const parsed = parsePostTransactionBody(request.body);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidLegalEntityId':
          return reply.code(400).send({ error: 'invalid_legal_entity_id', details: e.details });
        case 'InvalidAccountId':
          return reply
            .code(400)
            .send({ error: 'invalid_account_id', lineNumber: e.lineNumber, details: e.details });
        case 'InvalidPartyId':
          return reply
            .code(400)
            .send({ error: 'invalid_party_id', lineNumber: e.lineNumber, details: e.details });
        case 'InvalidBankAccountId':
          return reply.code(400).send({
            error: 'invalid_bank_account_id',
            lineNumber: e.lineNumber,
            details: e.details,
          });
        case 'InvalidCashRegisterId':
          return reply.code(400).send({
            error: 'invalid_cash_register_id',
            lineNumber: e.lineNumber,
            details: e.details,
          });
      }
    }

    const result = await withTenantTx(opts.userDb, (tx) => postTransaction(tx, parsed.value));
    return match(result, {
      ok: (posted) => reply.code(201).send(serializePostedTransaction(posted)),
      err: (e) => replyWithPostError(reply, e),
    });
  });

  app.post('/v1/transactions/:id/reverse', async (request, reply) => {
    const path = parseTransactionIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_transaction_id') {
      return reply.code(400).send({ error: 'invalid_transaction_id', details: path.details });
    }
    const body = parseReverseTransactionBody(request.body, path.id);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }

    const result = await withTenantTx(opts.userDb, (tx) => reverseTransaction(tx, body.value));
    return match(result, {
      ok: (reversal) => reply.code(201).send(serializePostedTransaction(reversal)),
      err: (e) => replyWithReverseError(reply, e),
    });
  });
};

function replyWithListValidationError(
  reply: FastifyReply,
  err: ListTransactionsValidationError,
): FastifyReply {
  switch (err.kind) {
    case 'InvalidQuery':
      return reply.code(400).send({ error: 'invalid_query', issues: err.issues });
    case 'InvalidLegalEntityId':
      return reply.code(400).send({ error: 'invalid_legal_entity_id', details: err.details });
    case 'InvalidCursor':
      return reply.code(400).send({ error: 'invalid_cursor', details: err.details });
  }
}

function replyWithPostError(reply: FastifyReply, e: PostTransactionError): FastifyReply {
  switch (e.kind) {
    case 'TooFewLegs':
    case 'NonPositiveLegAmount':
    case 'MixedCurrencies':
      return reply.code(400).send({ error: e.kind, ...e });
    case 'UnbalancedTransaction':
      return reply.code(400).send({
        error: e.kind,
        currency: e.totalDebit.currency,
        totalDebit: bigintToSafeNumber(e.totalDebit.amount, 'totalDebit'),
        totalCredit: bigintToSafeNumber(e.totalCredit.amount, 'totalCredit'),
      });
    case 'LegalEntityNotFound':
      return reply.code(404).send({ error: 'legal_entity_not_found', ...e });
    case 'AccountNotFound':
      return reply.code(404).send({ error: 'account_not_found', ...e });
    case 'PartyNotFound':
      return reply.code(404).send({ error: 'party_not_found', ...e });
    case 'BankAccountNotFound':
      return reply.code(404).send({ error: 'bank_account_not_found', ...e });
    case 'CashRegisterNotFound':
      return reply.code(404).send({ error: 'cash_register_not_found', ...e });
    case 'AccountInactive':
    case 'AccountNotPostable':
    case 'AccountCurrencyMismatch':
    // Not reachable from this route: a manual entry cannot name a
    // module's document. Mapped so that the switch stays exhaustive.
    case 'SourceDocumentAlreadyPosted':
      return reply.code(409).send({ error: e.kind, ...e });
    case 'PeriodNotOpen':
      return replyWithPeriodNotOpen(reply, e);
  }
}

function replyWithReverseError(reply: FastifyReply, e: ReverseTransactionError): FastifyReply {
  switch (e.kind) {
    case 'TransactionNotFound':
      return reply.code(404).send({ error: 'transaction_not_found', ...e });
    case 'CannotReverseAReversal':
    case 'TransactionAlreadyReversed':
    // An entry a module posted for one of its documents (a till's
    // receipt). It is corrected in that module, never from here.
    case 'TransactionOwnedByModule':
      return reply.code(409).send({ error: e.kind, ...e });
    case 'PeriodNotOpen':
      return replyWithPeriodNotOpen(reply, e);
  }
}

function replyWithPeriodNotOpen(reply: FastifyReply, e: PeriodNotOpenError): FastifyReply {
  return reply.code(409).send({
    error: e.kind,
    periodId: e.periodId,
    status: e.status,
    effectiveDate: dateToIsoDateString(e.effectiveDate),
  });
}

function serializeTransaction(t: Transaction): Record<string, unknown> {
  return {
    id: t.id,
    tenantId: t.tenantId,
    legalEntityId: t.legalEntityId,
    transactionNumber: t.transactionNumber,
    yearOfEffectiveDate: t.yearOfEffectiveDate,
    // The identifier people read and quote, e.g. "2026-000042".
    displayNumber: formatTransactionNumber(t.yearOfEffectiveDate, t.transactionNumber),
    // Calendar date, no time component.
    effectiveDate: dateToIsoDateString(t.effectiveDate),
    postedAt: t.postedAt.toISOString(),
    currency: t.currency,
    description: t.description,
    sourceKind: t.sourceKind,
    sourceModule: t.sourceModule,
    sourceId: t.sourceId,
    status: t.status,
    reversesTransactionId: t.reversesTransactionId,
    reversedByTransactionId: t.reversedByTransactionId,
    metadata: t.metadata,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    createdBy: t.createdBy,
  };
}

function serializeLeg(leg: TransactionLeg): Record<string, unknown> {
  return {
    id: leg.id,
    lineNumber: leg.lineNumber,
    accountId: leg.accountId,
    direction: leg.direction,
    // Integer minor units in the Transaction's currency.
    amount: bigintToSafeNumber(leg.amount, 'amount'),
    partyId: leg.partyId,
    bankAccountId: leg.bankAccountId,
    cashRegisterId: leg.cashRegisterId,
    tags: leg.tags,
    description: leg.description,
    createdAt: leg.createdAt.toISOString(),
  };
}

function serializePostedTransaction(posted: PostedTransaction): Record<string, unknown> {
  return { ...serializeTransaction(posted.transaction), legs: posted.legs.map(serializeLeg) };
}
