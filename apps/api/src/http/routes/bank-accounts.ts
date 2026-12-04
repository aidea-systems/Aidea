import { isOk, match, parseBankAccountId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type BankAccount,
  createBankAccount,
  deactivateBankAccount,
  findBankAccountById,
  listBankAccounts,
  reactivateBankAccount,
  updateBankAccount,
} from '@bi/financial';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../cursors.js';
import { registerLifecycleRoutes } from '../lib/lifecycle-routes.js';
// First HTTP-layer consumer of bigintToSafeNumber. Phase 2 Transaction
// amounts will reuse it. The throw-on-overflow path is preferable to
// silent precision loss when serializing minor-unit balances.
import { bigintToSafeNumber } from '../serialize/bigint.js';
import {
  type ListBankAccountsValidationError,
  parseBankAccountIdPathParam,
  parseCreateBankAccountBody,
  parseListBankAccountsQuery,
  parseUpdateBankAccountBody,
} from '../validation/bank-accounts.js';

/**
 * BankAccount routes per ADR 0014 (read side) and ADR 0013 (write side).
 *
 * Endpoints:
 *   GET   /v1/bank-accounts
 *   GET   /v1/bank-accounts/:id
 *   POST  /v1/bank-accounts
 *   PATCH /v1/bank-accounts/:id
 *   POST  /v1/bank-accounts/:id/deactivate   (via registerLifecycleRoutes)
 *   POST  /v1/bank-accounts/:id/reactivate   (via registerLifecycleRoutes)
 *
 * Conventions: two-stage Zod-then-domain-parser body validation; path
 * UUIDs use `z.string()` then domain `parse*`. Domain errors map to:
 *   400 — validation failures (body, ids, IBAN structural)
 *   404 — entity not found OR cross-tenant (RLS hides it)
 *   409 — IBAN duplicate, currency mismatch, linked-account-already-set,
 *         inactive update
 */
export interface BankAccountsRoutesOptions {
  userDb: Database;
}

export const bankAccountsRoutes: FastifyPluginAsync<BankAccountsRoutesOptions> = async (
  app,
  opts,
) => {
  app.get('/v1/bank-accounts', async (request, reply) => {
    const parsed = parseListBankAccountsQuery(request.query);
    if (!isOk(parsed)) {
      return replyWithListValidationError(reply, parsed.error);
    }
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(opts.userDb, (tx) =>
      listBankAccounts(tx, filters, cursor, limit),
    );

    return reply.code(200).send({
      bankAccounts: page.bankAccounts.map(serializeBankAccount),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get('/v1/bank-accounts/:id', async (request, reply) => {
    const path = parseBankAccountIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_bank_account_id') {
      return reply.code(400).send({ error: 'invalid_bank_account_id', details: path.details });
    }
    const ba = await withTenantTx(opts.userDb, (tx) => findBankAccountById(tx, path.id));
    if (ba === null) {
      return reply.code(404).send({ error: 'bank_account_not_found' });
    }
    return reply.code(200).send(serializeBankAccount(ba));
  });

  app.post('/v1/bank-accounts', async (request, reply) => {
    const parsed = parseCreateBankAccountBody(request.body);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidLegalEntityId':
          return reply.code(400).send({ error: 'invalid_legal_entity_id', details: e.details });
        case 'InvalidPartyId':
          return reply.code(400).send({ error: 'invalid_party_id', details: e.details });
        case 'InvalidLinkedAccountId':
          return reply.code(400).send({ error: 'invalid_linked_account_id', details: e.details });
        case 'InvalidIban':
          return reply.code(400).send({ error: 'invalid_iban', details: e.details });
      }
    }

    const result = await createBankAccount(opts.userDb, parsed.value);
    return match(result, {
      ok: (b) => reply.code(201).send(serializeBankAccount(b)),
      err: (e) => {
        switch (e.kind) {
          case 'LegalEntityNotFound':
            return reply.code(404).send({ error: 'legal_entity_not_found', ...e });
          case 'PartyNotFound':
            return reply.code(404).send({ error: 'party_not_found', ...e });
          case 'LinkedAccountNotFound':
            return reply.code(404).send({ error: 'account_not_found', ...e });
          case 'PartyInDifferentLegalEntity':
          case 'LinkedAccountInDifferentLegalEntity':
            return reply.code(409).send({ error: e.kind, ...e });
          case 'PartyInactive':
          case 'LinkedAccountCurrencyMismatch':
            return reply.code(409).send({ error: e.kind, ...e });
          case 'BankAccountIbanAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.patch('/v1/bank-accounts/:id', async (request, reply) => {
    const path = parseBankAccountIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_bank_account_id') {
      return reply.code(400).send({ error: 'invalid_bank_account_id', details: path.details });
    }
    const body = parseUpdateBankAccountBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidLinkedAccountId':
          return reply.code(400).send({ error: 'invalid_linked_account_id', details: e.details });
      }
    }
    const result = await updateBankAccount(opts.userDb, path.id, body.value);
    return match(result, {
      ok: (b) => reply.code(200).send(serializeBankAccount(b)),
      err: (e) => {
        switch (e.kind) {
          case 'BankAccountNotFound':
            return reply.code(404).send({ error: 'bank_account_not_found', ...e });
          case 'LinkedAccountNotFound':
            return reply.code(404).send({ error: 'account_not_found', ...e });
          case 'LinkedAccountInDifferentLegalEntity':
          case 'LinkedAccountCurrencyMismatch':
          case 'LinkedAccountAlreadySet':
          case 'CannotUpdateInactiveBankAccount':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  registerLifecycleRoutes(app, opts.userDb, {
    basePath: '/v1/bank-accounts',
    entityName: 'bank_account',
    parseId: parseBankAccountId,
    deactivate: deactivateBankAccount,
    reactivate: reactivateBankAccount,
    serialize: serializeBankAccount,
    mapDeactivateError: (e) => {
      switch (e.kind) {
        case 'BankAccountNotFound':
          return { status: 404, body: { error: 'bank_account_not_found', ...e } };
      }
    },
    mapReactivateError: (e) => {
      switch (e.kind) {
        case 'BankAccountNotFound':
          return { status: 404, body: { error: 'bank_account_not_found', ...e } };
      }
    },
  });
};

function replyWithListValidationError(
  reply: FastifyReply,
  err: ListBankAccountsValidationError,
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

function serializeBankAccount(b: BankAccount): Record<string, unknown> {
  return {
    id: b.id,
    tenantId: b.tenantId,
    legalEntityId: b.legalEntityId,
    partyId: b.partyId,
    iban: b.iban,
    swift: b.swift,
    bankName: b.bankName,
    currency: b.currency,
    linkedAccountId: b.linkedAccountId,
    adapterConfig: b.adapterConfig,
    openingBalance: bigintToSafeNumber(b.openingBalance, 'openingBalance'),
    metadata: b.metadata,
    isActive: b.isActive,
    deactivatedAt: b.deactivatedAt === null ? null : b.deactivatedAt.toISOString(),
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt.toISOString(),
  };
}
