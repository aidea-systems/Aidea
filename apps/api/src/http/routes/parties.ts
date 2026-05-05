import { isOk, match } from '@bi/core';
import {
  type Database,
  type Party,
  type PartyTaxId,
  addPartyTaxId,
  createParty,
  deactivateParty,
  findPartyById,
  findPartyTaxIdById,
  listParties,
  reactivateParty,
  removePartyTaxId,
  updateParty,
  withTenantTx,
} from '@bi/financial';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../cursors.js';
import {
  type ListPartiesValidationError,
  parseAddTaxIdBody,
  parseCreatePartyBody,
  parseLifecycleBody,
  parseListPartiesQuery,
  parsePartyIdPathParam,
  parsePartyTaxIdsPathParams,
  parseUpdatePartyBody,
} from '../validation/parties.js';

/**
 * Party routes per ADR 0014 (read side) and ADR 0013 (write side).
 *
 * Read endpoints: GET /v1/parties (cursor-paginated, filterable,
 * searchable), GET /v1/parties/:id (single, hydrated).
 *
 * Write endpoints: POST /v1/parties (createParty); PATCH
 * /v1/parties/:id (updateParty); POST /v1/parties/:id/deactivate and
 * /reactivate (lifecycle); POST /v1/parties/:id/tax-ids (addPartyTaxId);
 * DELETE /v1/parties/:id/tax-ids/:taxIdId (removePartyTaxId).
 *
 * Conventions: two-stage Zod-then-domain-parser body validation; path
 * UUIDs use `z.string()` then domain `parse*` (the .uuid() exception
 * note in CLAUDE.md). Domain errors map to:
 *   400 — validation (invalid body, invalid IDs, invalid OIB)
 *   404 — entity not found OR cross-tenant (RLS hides it)
 *   409 — duplicate uniqueness, self-Party rejection, inactive-Party
 *         rejection (state-based 4xx; clients can act on the kind tag)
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

  app.post('/v1/parties', async (request, reply) => {
    const parsed = parseCreatePartyBody(request.body);
    if (!isOk(parsed)) {
      const e = parsed.error;
      if (e.kind === 'InvalidBody') {
        return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
      }
      return reply.code(400).send({ error: 'invalid_legal_entity_id', details: e.details });
    }

    const result = await createParty(opts.userDb, parsed.value);
    return match(result, {
      ok: (p) => reply.code(201).send(serializeParty(p)),
      err: (e) => {
        switch (e.kind) {
          case 'LegalEntityNotFound':
            return reply.code(404).send({ error: 'legal_entity_not_found', ...e });
          case 'PartyTaxIdInvalidOib':
            return reply.code(400).send({ error: e.kind, ...e });
          case 'PartyTaxIdAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.patch('/v1/parties/:id', async (request, reply) => {
    const path = parsePartyIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_party_id') {
      return reply.code(400).send({ error: 'invalid_party_id', details: path.details });
    }
    const body = parseUpdatePartyBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await updateParty(opts.userDb, path.id, body.value);
    return match(result, {
      ok: (p) => reply.code(200).send(serializeParty(p)),
      err: (e) => {
        switch (e.kind) {
          case 'PartyNotFound':
            return reply.code(404).send({ error: 'party_not_found', ...e });
          case 'CannotUpdateSelfParty':
          case 'CannotUpdateInactiveParty':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.post('/v1/parties/:id/deactivate', async (request, reply) => {
    const path = parsePartyIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_party_id') {
      return reply.code(400).send({ error: 'invalid_party_id', details: path.details });
    }
    const body = parseLifecycleBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await deactivateParty(opts.userDb, path.id, body.value.reason);
    return match(result, {
      ok: (p) => reply.code(200).send(serializeParty(p)),
      err: (e) => {
        switch (e.kind) {
          case 'PartyNotFound':
            return reply.code(404).send({ error: 'party_not_found', ...e });
          case 'CannotDeactivateSelfParty':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.post('/v1/parties/:id/reactivate', async (request, reply) => {
    const path = parsePartyIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_party_id') {
      return reply.code(400).send({ error: 'invalid_party_id', details: path.details });
    }
    const body = parseLifecycleBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await reactivateParty(opts.userDb, path.id, body.value.reason);
    return match(result, {
      ok: (p) => reply.code(200).send(serializeParty(p)),
      err: (e) => {
        switch (e.kind) {
          case 'PartyNotFound':
            return reply.code(404).send({ error: 'party_not_found', ...e });
          case 'CannotReactivateSelfParty':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.post('/v1/parties/:id/tax-ids', async (request, reply) => {
    const path = parsePartyIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_party_id') {
      return reply.code(400).send({ error: 'invalid_party_id', details: path.details });
    }
    const body = parseAddTaxIdBody(request.body, path.id);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await addPartyTaxId(opts.userDb, body.value);
    return match(result, {
      ok: (t) => reply.code(201).send(serializeTaxId(t)),
      err: (e) => {
        switch (e.kind) {
          case 'PartyNotFound':
            return reply.code(404).send({ error: 'party_not_found', ...e });
          case 'PartyTaxIdInvalidOib':
            return reply.code(400).send({ error: e.kind, ...e });
          case 'CannotAddTaxIdToSelfParty':
          case 'CannotAddTaxIdToInactiveParty':
          case 'PartyTaxIdAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.delete('/v1/parties/:id/tax-ids/:taxIdId', async (request, reply) => {
    const path = parsePartyTaxIdsPathParams(request.params);
    switch (path.kind) {
      case 'invalid_path_param':
        return reply.code(400).send({ error: 'invalid_path_param' });
      case 'invalid_party_id':
        return reply.code(400).send({ error: 'invalid_party_id', details: path.details });
      case 'invalid_tax_id_id':
        return reply.code(400).send({ error: 'invalid_tax_id_id', details: path.details });
      case 'ok':
        break;
    }

    // Defense against malformed URLs hitting another Party's tax_id: the
    // `:id` segment is for clarity in the URL but we verify the tax_id
    // actually belongs to the named Party. Mismatch → 404 ("not found
    // for this Party") rather than silently deleting the wrong row.
    const taxId = await withTenantTx(opts.userDb, (tx) => findPartyTaxIdById(tx, path.taxIdId));
    if (taxId === null || taxId.partyId !== path.partyId) {
      return reply.code(404).send({ error: 'party_tax_id_not_found' });
    }

    const result = await removePartyTaxId(opts.userDb, path.taxIdId);
    return match(result, {
      ok: () => reply.code(204).send(),
      err: (e) => {
        // PartyTaxIdNotFound here is the concurrency case from the
        // service; map it the same as the URL-mismatch path above.
        return reply.code(404).send({ error: 'party_tax_id_not_found', ...e });
      },
    });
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

function serializeTaxId(t: PartyTaxId) {
  return {
    id: t.id,
    partyId: t.partyId,
    legalEntityId: t.legalEntityId,
    kind: t.kind,
    value: t.value,
    country: t.country,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

function serializeParty(p: Party) {
  return {
    id: p.id,
    tenantId: p.tenantId,
    legalEntityId: p.legalEntityId,
    type: p.type,
    legalName: p.legalName,
    displayName: p.displayName,
    taxIds: p.taxIds.map(serializeTaxId),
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
