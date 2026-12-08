import { isOk, match } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type Period,
  closePeriod,
  createPeriod,
  dateToIsoDateString,
  findPeriodById,
  listPeriods,
  lockPeriod,
  updatePeriodNotes,
} from '@bi/financial';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../cursors.js';
import {
  type ListPeriodsValidationError,
  parseCreatePeriodBody,
  parseListPeriodsQuery,
  parsePeriodIdPathParam,
  parsePeriodTransitionBody,
  parseUpdatePeriodNotesBody,
} from '../validation/periods.js';

/**
 * Period routes per ADR 0014 (read side) and ADR 0015 (status-instead-
 * of-is_active lifecycle).
 *
 * Read endpoints:
 *   GET /v1/periods         — cursor-paginated, filterable by
 *                             legalEntityId / periodKind / status
 *                             (multi-value) / asOfDate
 *   GET /v1/periods/:id     — single period, hydrated
 *
 * Write endpoints:
 *   POST  /v1/periods                       — create (status='open')
 *   POST  /v1/periods/:id/close             — open → closed
 *   POST  /v1/periods/:id/lock              — closed → locked
 *   PATCH /v1/periods/:id/notes             — edit notes (any status)
 *
 * Period does NOT use the registerLifecycleRoutes helper — its
 * transitions are not the deactivate/reactivate binary that helper
 * encodes. Period is the only entity in 1.5 with a strictly-monotonic
 * three-state machine; if a second arrives (SourceRecord, future
 * sessions), an analogous `registerStatusMachineRoutes` helper might
 * be worth extracting. Until then, ad-hoc per the existing-precedent
 * decision in the plan.
 *
 * Status code mapping:
 *   200 — read, transition idempotency, notes update, transition success
 *   201 — POST /v1/periods (created)
 *   400 — invalid body / query / path param / cursor / date range
 *   404 — not found (or invisible under RLS)
 *   409 — overlap, cannot-close-with-open-subperiods, cannot-lock-open
 */
export interface PeriodsRoutesOptions {
  userDb: Database;
  /** The current time, for the rule on when a period may be closed. */
  clock: () => Date;
}

export const periodsRoutes: FastifyPluginAsync<PeriodsRoutesOptions> = async (app, opts) => {
  app.get('/v1/periods', async (request, reply) => {
    const parsed = parseListPeriodsQuery(request.query);
    if (!isOk(parsed)) {
      return replyWithListValidationError(reply, parsed.error);
    }
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(opts.userDb, async (tx) =>
      listPeriods(tx, filters, cursor, limit),
    );

    return reply.code(200).send({
      periods: page.periods.map(serializePeriod),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get('/v1/periods/:id', async (request, reply) => {
    const path = parsePeriodIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_period_id') {
      return reply.code(400).send({ error: 'invalid_period_id', details: path.details });
    }

    const period = await withTenantTx(opts.userDb, async (tx) => findPeriodById(tx, path.id));
    if (period === null) {
      return reply.code(404).send({ error: 'period_not_found' });
    }
    return reply.code(200).send(serializePeriod(period));
  });

  app.post('/v1/periods', async (request, reply) => {
    const parsed = parseCreatePeriodBody(request.body);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidLegalEntityId':
          return reply.code(400).send({ error: 'invalid_legal_entity_id', details: e.details });
      }
    }

    const result = await createPeriod(opts.userDb, parsed.value);
    return match(result, {
      ok: (p) => reply.code(201).send(serializePeriod(p)),
      err: (e) => {
        switch (e.kind) {
          case 'LegalEntityNotFound':
            return reply.code(404).send({ error: 'legal_entity_not_found', ...e });
          case 'InvalidDateRange':
            return reply.code(400).send({
              error: 'invalid_date_range',
              startDate: dateToIsoDateString(e.startDate),
              endDate: dateToIsoDateString(e.endDate),
            });
          case 'PeriodOverlap':
            return reply.code(409).send({
              error: 'PeriodOverlap',
              legalEntityId: e.legalEntityId,
              periodKind: e.periodKind,
              startDate: dateToIsoDateString(e.startDate),
              endDate: dateToIsoDateString(e.endDate),
            });
        }
      },
    });
  });

  app.post('/v1/periods/:id/close', async (request, reply) => {
    const path = parsePeriodIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_period_id') {
      return reply.code(400).send({ error: 'invalid_period_id', details: path.details });
    }
    const body = parsePeriodTransitionBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await closePeriod(
      opts.userDb,
      { clock: opts.clock },
      path.id,
      body.value.reason,
    );
    return match(result, {
      ok: (p) => reply.code(200).send(serializePeriod(p)),
      err: (e) => {
        switch (e.kind) {
          case 'PeriodNotFound':
            return reply.code(404).send({ error: 'period_not_found', ...e });
          case 'CannotClosePeriodWithOpenSubperiods':
            return reply.code(409).send({
              error: 'CannotClosePeriodWithOpenSubperiods',
              id: e.id,
              offendingPeriods: e.offendingPeriods,
            });
          case 'PeriodNotYetClosable':
            return reply.code(409).send({
              error: 'PeriodNotYetClosable',
              id: e.id,
              endDate: dateToIsoDateString(e.endDate),
              closableFrom: dateToIsoDateString(e.closableFrom),
            });
        }
      },
    });
  });

  app.post('/v1/periods/:id/lock', async (request, reply) => {
    const path = parsePeriodIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_period_id') {
      return reply.code(400).send({ error: 'invalid_period_id', details: path.details });
    }
    const body = parsePeriodTransitionBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await lockPeriod(opts.userDb, path.id, body.value.reason);
    return match(result, {
      ok: (p) => reply.code(200).send(serializePeriod(p)),
      err: (e) => {
        switch (e.kind) {
          case 'PeriodNotFound':
            return reply.code(404).send({ error: 'period_not_found', ...e });
          case 'CannotLockOpenPeriod':
            return reply.code(409).send({ error: 'CannotLockOpenPeriod', id: e.id });
        }
      },
    });
  });

  app.patch('/v1/periods/:id/notes', async (request, reply) => {
    const path = parsePeriodIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_period_id') {
      return reply.code(400).send({ error: 'invalid_period_id', details: path.details });
    }
    const body = parseUpdatePeriodNotesBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await updatePeriodNotes(opts.userDb, path.id, body.value.notes);
    return match(result, {
      ok: (p) => reply.code(200).send(serializePeriod(p)),
      err: (e) => {
        switch (e.kind) {
          case 'PeriodNotFound':
            return reply.code(404).send({ error: 'period_not_found', ...e });
        }
      },
    });
  });
};

function replyWithListValidationError(
  reply: FastifyReply,
  err: ListPeriodsValidationError,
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

function serializePeriod(p: Period) {
  return {
    id: p.id,
    tenantId: p.tenantId,
    legalEntityId: p.legalEntityId,
    periodKind: p.periodKind,
    // Calendar dates serialize as YYYY-MM-DD (no time component).
    startDate: dateToIsoDateString(p.startDate),
    endDate: dateToIsoDateString(p.endDate),
    status: p.status,
    closedAt: p.closedAt === null ? null : p.closedAt.toISOString(),
    closedBy: p.closedBy,
    lockedAt: p.lockedAt === null ? null : p.lockedAt.toISOString(),
    lockedBy: p.lockedBy,
    notes: p.notes,
    metadata: p.metadata,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    createdBy: p.createdBy,
  };
}
