import { isOk, match } from '@bi/core';
import {
  type Account,
  type Database,
  createAccount,
  findAccountById,
  listAccounts,
  withTenantTx,
} from '@bi/financial';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../cursors.js';
import {
  type ListAccountsValidationError,
  parseAccountIdPathParam,
  parseCreateAccountBody,
  parseListAccountsQuery,
} from '../validation/accounts.js';

/**
 * Account routes per ADR 0014 (read side) and ADR 0013 (write side).
 *
 * Read endpoints:
 *   GET /v1/accounts        — cursor-paginated, filterable, searchable
 *   GET /v1/accounts/:id    — single account, hydrated
 *
 * Write endpoint:
 *   POST /v1/accounts       — create one account, normal_balance derived
 *
 * Update / deactivate / reactivate land in Session 1.3b alongside
 * tree-aware operations and the JSON importer.
 *
 * Conventions: two-stage Zod-then-domain-parser body validation. Path
 * UUIDs use `z.string()` then domain `parse*` (the `.uuid()` exception
 * note in CLAUDE.md). Domain errors map to:
 *   400 — validation (invalid body, invalid IDs)
 *   404 — entity not found OR cross-tenant (RLS hides it) OR parent
 *         account not found / parent in different LegalEntity (the
 *         resource you referenced isn't in your view)
 *   409 — duplicate (legal_entity_id, code)
 */
export interface AccountsRoutesOptions {
  userDb: Database;
}

export const accountsRoutes: FastifyPluginAsync<AccountsRoutesOptions> = async (app, opts) => {
  app.get('/v1/accounts', async (request, reply) => {
    const parsed = parseListAccountsQuery(request.query);
    if (!isOk(parsed)) {
      return replyWithListValidationError(reply, parsed.error);
    }
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(opts.userDb, async (tx) =>
      listAccounts(tx, filters, cursor, limit),
    );

    return reply.code(200).send({
      accounts: page.accounts.map(serializeAccount),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get('/v1/accounts/:id', async (request, reply) => {
    const parsed = parseAccountIdPathParam(request.params);
    if (parsed.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (parsed.kind === 'invalid_account_id') {
      return reply.code(400).send({ error: 'invalid_account_id', details: parsed.details });
    }

    const account = await withTenantTx(opts.userDb, async (tx) => findAccountById(tx, parsed.id));
    if (account === null) {
      return reply.code(404).send({ error: 'account_not_found' });
    }
    return reply.code(200).send(serializeAccount(account));
  });

  app.post('/v1/accounts', async (request, reply) => {
    const parsed = parseCreateAccountBody(request.body);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidLegalEntityId':
          return reply.code(400).send({ error: 'invalid_legal_entity_id', details: e.details });
        case 'InvalidParentId':
          return reply.code(400).send({ error: 'invalid_parent_id', details: e.details });
      }
    }

    const result = await createAccount(opts.userDb, parsed.value);
    return match(result, {
      ok: (a) => reply.code(201).send(serializeAccount(a)),
      err: (e) => {
        switch (e.kind) {
          case 'LegalEntityNotFound':
            return reply.code(404).send({ error: 'legal_entity_not_found', ...e });
          case 'ParentAccountNotFound':
          case 'ParentAccountInDifferentLegalEntity':
            return reply.code(404).send({ error: e.kind, ...e });
          case 'AccountCodeAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });
};

function replyWithListValidationError(
  reply: FastifyReply,
  err: ListAccountsValidationError,
): FastifyReply {
  switch (err.kind) {
    case 'InvalidQuery':
      return reply.code(400).send({ error: 'invalid_query', issues: err.issues });
    case 'InvalidLegalEntityId':
      return reply.code(400).send({ error: 'invalid_legal_entity_id', details: err.details });
    case 'InvalidParentId':
      return reply.code(400).send({ error: 'invalid_parent_id', details: err.details });
    case 'InvalidCursor':
      return reply.code(400).send({ error: 'invalid_cursor', details: err.details });
  }
}

function serializeAccount(a: Account) {
  return {
    id: a.id,
    tenantId: a.tenantId,
    legalEntityId: a.legalEntityId,
    code: a.code,
    name: a.name,
    parentId: a.parentId,
    accountType: a.accountType,
    normalBalance: a.normalBalance,
    isPostable: a.isPostable,
    currency: a.currency,
    description: a.description,
    isActive: a.isActive,
    deactivatedAt: a.deactivatedAt === null ? null : a.deactivatedAt.toISOString(),
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}
