import { isOk } from '@bi/core';
import { type Database, type Party, findPartyById, listParties, withTenantTx } from '@bi/financial';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../cursors.js';
import {
  type ListPartiesValidationError,
  parseListPartiesQuery,
  parsePartyIdPathParam,
} from '../validation/parties.js';

/**
 * GET /v1/parties — paginated, filterable, searchable list of Parties.
 * GET /v1/parties/:id — single Party by id, fully hydrated.
 *
 * Conventions per ADR 0014: cursor-based pagination (forward-only,
 * opaque base64url-encoded JSON cursors), ILIKE+pg_trgm search with
 * min length 2, AND'd tri-state boolean filters, default exclusion of
 * self-Parties (`?includeSelf=true` opts in) and inactive rows
 * (`?includeInactive=true` opts in). Responses are 200/400/401/403/404.
 */
export interface PartiesRoutesOptions {
  userDb: Database;
}

export const partiesRoutes: FastifyPluginAsync<PartiesRoutesOptions> = async (app, opts) => {
  app.get('/v1/parties', async (request, reply) => {
    const parsed = parseListPartiesQuery(request.query);
    if (!isOk(parsed)) {
      return replyWithListValidationError(reply, parsed.error);
    }
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(opts.userDb, async (tx) =>
      listParties(tx, filters, cursor, limit),
    );

    return reply.code(200).send({
      parties: page.parties.map(serializeParty),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get('/v1/parties/:id', async (request, reply) => {
    const parsed = parsePartyIdPathParam(request.params);
    if (parsed.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (parsed.kind === 'invalid_party_id') {
      return reply.code(400).send({ error: 'invalid_party_id', details: parsed.details });
    }

    const party = await withTenantTx(opts.userDb, async (tx) => findPartyById(tx, parsed.id));
    if (party === null) {
      return reply.code(404).send({ error: 'party_not_found' });
    }
    return reply.code(200).send(serializeParty(party));
  });
};

function replyWithListValidationError(
  reply: FastifyReply,
  err: ListPartiesValidationError,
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

function serializeParty(p: Party) {
  return {
    id: p.id,
    tenantId: p.tenantId,
    legalEntityId: p.legalEntityId,
    type: p.type,
    legalName: p.legalName,
    displayName: p.displayName,
    taxIds: p.taxIds.map((t) => ({
      id: t.id,
      partyId: t.partyId,
      legalEntityId: t.legalEntityId,
      kind: t.kind,
      value: t.value,
      country: t.country,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    })),
    addresses: p.addresses,
    contacts: p.contacts,
    bankAccounts: p.bankAccounts,
    relationships: p.relationships,
    metadata: p.metadata,
    isActive: p.isActive,
    deactivatedAt: p.deactivatedAt === null ? null : p.deactivatedAt.toISOString(),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}
