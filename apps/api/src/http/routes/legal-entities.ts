import { isOk, match } from '@bi/core';
import type { Database } from '@bi/db';
import { type LegalEntity, createLegalEntity } from '@bi/financial';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { parseCreateLegalEntityBody } from '../validation/legal-entities.js';

/**
 * POST /v1/legal-entities — sole HTTP entry point for materializing a
 * LegalEntity. The auth middleware has already established the
 * TenantContext for the request; the service reads it via
 * getCurrentTenantContext().
 *
 *   201 → created, returns the full LegalEntity shape (dates as ISO)
 *   400 → body validation failed at one of the two stages (Zod / domain
 *         parser); error body discriminates via `error` and `details`
 *   401 → from auth middleware (missing/invalid JWT)
 *   403 → from auth middleware (no access to the active tenant)
 *   409 → uniqueness conflict (OIB or vatId already exists in tenant)
 */
export interface LegalEntitiesRoutesOptions {
  userDb: Database;
}

export const legalEntitiesRoutes: FastifyPluginAsync<LegalEntitiesRoutesOptions> = async (
  app,
  opts,
) => {
  app.post('/v1/legal-entities', async (request, reply) => {
    const parsed = parseCreateLegalEntityBody(request.body);
    if (!isOk(parsed)) {
      return replyWithValidationError(reply, parsed.error);
    }

    const result = await createLegalEntity(opts.userDb, parsed.value);
    return match(result, {
      ok: (le) => reply.code(201).send(serializeLegalEntity(le)),
      err: (e) => reply.code(409).send({ error: e.kind, ...e }),
    });
  });
};

function replyWithValidationError(
  reply: FastifyReply,
  err: ReturnType<typeof parseCreateLegalEntityBody> extends infer R
    ? R extends { kind: 'err'; error: infer E }
      ? E
      : never
    : never,
): FastifyReply {
  switch (err.kind) {
    case 'InvalidBody':
      return reply.code(400).send({ error: 'invalid_body', issues: err.issues });
    case 'InvalidOib':
      return reply.code(400).send({ error: 'invalid_oib', details: err.details });
    case 'InvalidCurrency':
      return reply.code(400).send({ error: 'invalid_currency', details: err.details });
  }
}

function serializeLegalEntity(le: LegalEntity) {
  return {
    id: le.id,
    tenantId: le.tenantId,
    name: le.name,
    oib: le.oib,
    vatId: le.vatId,
    fiscalYearStart: le.fiscalYearStart,
    defaultCurrency: le.defaultCurrency,
    basePartyId: le.basePartyId,
    isActive: le.isActive,
    deactivatedAt: le.deactivatedAt ? le.deactivatedAt.toISOString() : null,
    createdAt: le.createdAt.toISOString(),
    updatedAt: le.updatedAt.toISOString(),
  };
}
