import { isOk, match } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type SourceRecord,
  findSourceRecordById,
  ingestManualSourceRecord,
  listSourceRecords,
  updateSourceRecordNotes,
} from '@bi/financial';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../cursors.js';
import {
  type ListSourceRecordsValidationError,
  parseIngestManualSourceRecordBody,
  parseListSourceRecordsQuery,
  parseSourceRecordIdPathParam,
  parseUpdateSourceRecordNotesBody,
} from '../validation/source-records.js';

/**
 * SourceRecord routes per ADR 0008 (preservation), ADR 0009 (carve-out
 * from soft-delete), and ADR 0014 (read side).
 *
 * Endpoints:
 *   GET   /v1/source-records              — cursor-paginated, filterable
 *   GET   /v1/source-records/:id          — single record
 *   POST  /v1/source-records/manual       — manual-entry ingestion
 *   PATCH /v1/source-records/:id/notes    — edit notes
 *
 * Notably absent: there is NO generic POST /v1/source-records (real
 * adapters are background processes, not HTTP-driven), NO deactivate /
 * reactivate (SourceRecord is append-only per ADR 0009), and NO DELETE
 * (Fastify's default not-found handler returns 404 for any DELETE).
 *
 * Status code mapping:
 *   200 — read, notes update success
 *   201 — POST /v1/source-records/manual (created)
 *   400 — invalid body / query / path param / cursor / source_record_type / raw_payload
 *   404 — not found (or invisible under RLS), unknown LE for ingest
 *   409 — duplicate external_id within tenant
 */
export interface SourceRecordsRoutesOptions {
  userDb: Database;
}

export const sourceRecordsRoutes: FastifyPluginAsync<SourceRecordsRoutesOptions> = async (
  app,
  opts,
) => {
  app.get('/v1/source-records', async (request, reply) => {
    const parsed = parseListSourceRecordsQuery(request.query);
    if (!isOk(parsed)) {
      return replyWithListValidationError(reply, parsed.error);
    }
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(opts.userDb, (tx) =>
      listSourceRecords(tx, filters, cursor, limit),
    );

    return reply.code(200).send({
      sourceRecords: page.sourceRecords.map(serializeSourceRecord),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get('/v1/source-records/:id', async (request, reply) => {
    const path = parseSourceRecordIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_source_record_id') {
      return reply.code(400).send({ error: 'invalid_source_record_id', details: path.details });
    }

    const record = await withTenantTx(opts.userDb, (tx) => findSourceRecordById(tx, path.id));
    if (record === null) {
      return reply.code(404).send({ error: 'source_record_not_found' });
    }
    return reply.code(200).send(serializeSourceRecord(record));
  });

  app.post('/v1/source-records/manual', async (request, reply) => {
    const parsed = parseIngestManualSourceRecordBody(request.body);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidLegalEntityId':
          return reply.code(400).send({ error: 'invalid_legal_entity_id', details: e.details });
      }
    }

    const result = await ingestManualSourceRecord(opts.userDb, parsed.value);
    return match(result, {
      ok: (r) => reply.code(201).send(serializeSourceRecord(r)),
      err: (e) => {
        switch (e.kind) {
          case 'LegalEntityNotFound':
            return reply.code(404).send({ error: 'legal_entity_not_found', ...e });
          case 'InvalidSourceRecordType':
            return reply.code(400).send({ error: 'invalid_source_record_type', ...e });
          case 'InvalidRawPayload':
            return reply.code(400).send({ error: 'invalid_raw_payload', ...e });
          case 'DuplicateExternalId':
            return reply.code(409).send({ error: 'DuplicateExternalId', ...e });
        }
      },
    });
  });

  app.patch('/v1/source-records/:id/notes', async (request, reply) => {
    const path = parseSourceRecordIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_source_record_id') {
      return reply.code(400).send({ error: 'invalid_source_record_id', details: path.details });
    }
    const body = parseUpdateSourceRecordNotesBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await updateSourceRecordNotes(opts.userDb, path.id, body.value.notes);
    return match(result, {
      ok: (r) => reply.code(200).send(serializeSourceRecord(r)),
      err: (e) => {
        switch (e.kind) {
          case 'SourceRecordNotFound':
            return reply.code(404).send({ error: 'source_record_not_found', ...e });
        }
      },
    });
  });
};

function replyWithListValidationError(
  reply: FastifyReply,
  err: ListSourceRecordsValidationError,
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

function serializeSourceRecord(r: SourceRecord): Record<string, unknown> {
  return {
    id: r.id,
    tenantId: r.tenantId,
    legalEntityId: r.legalEntityId,
    sourceSystem: r.sourceSystem,
    sourceRecordType: r.sourceRecordType,
    externalId: r.externalId,
    receivedAt: r.receivedAt.toISOString(),
    sourceTimestamp: r.sourceTimestamp === null ? null : r.sourceTimestamp.toISOString(),
    rawPayload: r.rawPayload,
    payloadHash: r.payloadHash,
    normalizedData: r.normalizedData,
    processingErrors: r.processingErrors,
    processedAt: r.processedAt === null ? null : r.processedAt.toISOString(),
    notes: r.notes,
    metadata: r.metadata,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    createdBy: r.createdBy,
  };
}
