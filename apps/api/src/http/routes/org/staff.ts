import { isOk, match, parseStaffMemberId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type StaffAssignmentError,
  type StaffMember,
  createStaffMember,
  deactivateStaffMember,
  findStaffMemberById,
  listStaffMembers,
  reactivateStaffMember,
  setStaffPin,
  updateStaffMember,
  verifyStaffPin,
} from '@bi/org';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { registerLifecycleRoutes } from '../../lib/lifecycle-routes.js';
import {
  type PinBodyError,
  type StaffBodyError,
  parseCreateStaffBody,
  parseListStaffQuery,
  parsePinBody,
  parseStaffIdPathParam,
  parseUpdateStaffBody,
  parseVerifyPinPathParams,
} from '../../validation/org/staff.js';

/**
 * Staff routes (org module). See docs/modules/org.md "StaffMember".
 *
 * Endpoints:
 *   GET   /v1/staff                   by name; businessUnitId (the pick
 *                                     list of a venue), includeInactive
 *   GET   /v1/staff/:id
 *   POST  /v1/staff
 *   PATCH /v1/staff/:id               name, oib, businessUnitIds, metadata
 *   POST  /v1/staff/:id/pin           set a new PIN
 *   POST  /v1/staff/:id/deactivate    (via registerLifecycleRoutes)
 *   POST  /v1/staff/:id/reactivate    (via registerLifecycleRoutes)
 *   POST  /v1/business-units/:unitId/staff/:id/verify-pin
 *
 * No response contains a PIN or its hash, and no error echoes a PIN.
 *
 * Status codes:
 *   400 - malformed body, query, id or cursor; a PIN that is not 4 to 8
 *         digits; an invalid OIB
 *   404 - no such staff member; a business unit that cannot be found;
 *         on verify-pin, anyone who cannot identify themselves at that
 *         venue
 *   409 - name or OIB already used, staff member inactive, or a venue
 *         being newly assigned is inactive
 *
 * verify-pin also answers:
 *   403 wrong_pin        with `attemptsLeft`
 *   423 staff_pin_locked with `lockedUntil`
 * and never 401. That status means the signed-in session is invalid,
 * and a client reacting to it would sign the tablet out.
 */
export interface StaffRoutesOptions {
  userDb: Database;
  /** The current time, for PIN lockouts. The composition root passes the real clock. */
  clock: () => Date;
}

export const staffRoutes: FastifyPluginAsync<StaffRoutesOptions> = async (app, opts) => {
  app.get('/v1/staff', async (request, reply) => {
    const parsed = parseListStaffQuery(request.query);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidQuery':
          return reply.code(400).send({ error: 'invalid_query', issues: e.issues });
        case 'InvalidBusinessUnitId':
          return reply.code(400).send({ error: 'invalid_business_unit_id', details: e.details });
        case 'InvalidCursor':
          return reply.code(400).send({ error: 'invalid_cursor', details: e.details });
      }
    }
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(opts.userDb, (tx) =>
      listStaffMembers(tx, filters, cursor, limit),
    );
    return reply.code(200).send({
      staff: page.staffMembers.map(serializeStaffMember),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get('/v1/staff/:id', async (request, reply) => {
    const path = parseStaffIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, path);

    const member = await withTenantTx(opts.userDb, (tx) => findStaffMemberById(tx, path.id));
    if (member === null) {
      return reply.code(404).send({ error: 'staff_member_not_found' });
    }
    return reply.code(200).send(serializeStaffMember(member));
  });

  app.post('/v1/staff', async (request, reply) => {
    const body = parseCreateStaffBody(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);

    const result = await createStaffMember(opts.userDb, body.value);
    return match(result, {
      ok: (member) => reply.code(201).send(serializeStaffMember(member)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithAssignmentError(reply, e);
          case 'StaffNameAlreadyExists':
          case 'StaffOibAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.patch('/v1/staff/:id', async (request, reply) => {
    const path = parseStaffIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, path);
    const body = parseUpdateStaffBody(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);

    const result = await updateStaffMember(opts.userDb, path.id, body.value);
    return match(result, {
      ok: (member) => reply.code(200).send(serializeStaffMember(member)),
      err: (e) => {
        switch (e.kind) {
          case 'StaffMemberNotFound':
            return reply.code(404).send({ error: 'staff_member_not_found', ...e });
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithAssignmentError(reply, e);
          case 'CannotUpdateInactiveStaffMember':
          case 'StaffNameAlreadyExists':
          case 'StaffOibAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.post('/v1/staff/:id/pin', async (request, reply) => {
    const path = parseStaffIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, path);
    const pin = parsePinBody(request.body);
    if (!isOk(pin)) return replyWithPinBodyError(reply, pin.error);

    const result = await setStaffPin(opts.userDb, path.id, pin.value);
    return match(result, {
      ok: (member) => reply.code(200).send(serializeStaffMember(member)),
      err: (e) => {
        switch (e.kind) {
          case 'StaffMemberNotFound':
            return reply.code(404).send({ error: 'staff_member_not_found', ...e });
          case 'CannotUpdateInactiveStaffMember':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.post('/v1/business-units/:unitId/staff/:id/verify-pin', async (request, reply) => {
    const path = parseVerifyPinPathParams(request.params);
    switch (path.kind) {
      case 'invalid_path_param':
        return reply.code(400).send({ error: 'invalid_path_param' });
      case 'invalid_business_unit_id':
        return reply.code(400).send({ error: 'invalid_business_unit_id', details: path.details });
      case 'invalid_staff_member_id':
        return reply.code(400).send({ error: 'invalid_staff_member_id', details: path.details });
      case 'ok':
        break;
    }
    const pin = parsePinBody(request.body);
    if (!isOk(pin)) return replyWithPinBodyError(reply, pin.error);

    const result = await verifyStaffPin(
      opts.userDb,
      { clock: opts.clock },
      { businessUnitId: path.businessUnitId, staffMemberId: path.staffMemberId, pin: pin.value },
    );
    return match(result, {
      ok: (member) => reply.code(200).send({ staffMember: serializeStaffMember(member) }),
      err: (e) => {
        switch (e.kind) {
          case 'StaffMemberNotFound':
            return reply.code(404).send({ error: 'staff_member_not_found' });
          case 'WrongPin':
            return reply.code(403).send({ error: 'wrong_pin', attemptsLeft: e.attemptsLeft });
          case 'StaffPinLocked':
            return reply
              .code(423)
              .send({ error: 'staff_pin_locked', lockedUntil: e.lockedUntil.toISOString() });
        }
      },
    });
  });

  registerLifecycleRoutes(app, opts.userDb, {
    basePath: '/v1/staff',
    entityName: 'staff_member',
    parseId: parseStaffMemberId,
    deactivate: deactivateStaffMember,
    reactivate: reactivateStaffMember,
    serialize: serializeStaffMember,
    mapDeactivateError: (e) => {
      switch (e.kind) {
        case 'StaffMemberNotFound':
          return { status: 404, body: { error: 'staff_member_not_found', ...e } };
      }
    },
    mapReactivateError: (e) => {
      switch (e.kind) {
        case 'StaffMemberNotFound':
          return { status: 404, body: { error: 'staff_member_not_found', ...e } };
      }
    },
  });
};

function replyWithBadId(
  reply: FastifyReply,
  path: Exclude<ReturnType<typeof parseStaffIdPathParam>, { kind: 'ok' }>,
): FastifyReply {
  if (path.kind === 'invalid_path_param') {
    return reply.code(400).send({ error: 'invalid_path_param' });
  }
  return reply.code(400).send({ error: 'invalid_staff_member_id', details: path.details });
}

function replyWithBodyError(reply: FastifyReply, e: StaffBodyError): FastifyReply {
  switch (e.kind) {
    case 'InvalidBody':
      return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
    case 'InvalidPin':
      return reply.code(400).send({ error: 'invalid_pin', reason: e.details.reason });
    case 'InvalidOib':
      return reply.code(400).send({ error: 'invalid_oib', details: e.details });
    case 'InvalidBusinessUnitId':
      return reply
        .code(400)
        .send({ error: 'invalid_business_unit_id', index: e.index, details: e.details });
  }
}

function replyWithPinBodyError(reply: FastifyReply, e: PinBodyError): FastifyReply {
  switch (e.kind) {
    case 'InvalidBody':
      return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
    case 'InvalidPin':
      return reply.code(400).send({ error: 'invalid_pin', reason: e.details.reason });
  }
}

function replyWithAssignmentError(reply: FastifyReply, e: StaffAssignmentError): FastifyReply {
  switch (e.kind) {
    case 'BusinessUnitNotFound':
      return reply.code(404).send({ error: 'business_unit_not_found', ...e });
    case 'BusinessUnitInactive':
      return reply.code(409).send({ error: e.kind, ...e });
  }
}

/** Everything a client may know about a staff member. There is no PIN in the source type either. */
function serializeStaffMember(member: StaffMember): Record<string, unknown> {
  return {
    id: member.id,
    tenantId: member.tenantId,
    name: member.name,
    oib: member.oib,
    businessUnitIds: member.businessUnitIds,
    pinLockedUntil: member.pinLockedUntil === null ? null : member.pinLockedUntil.toISOString(),
    metadata: member.metadata,
    isActive: member.isActive,
    deactivatedAt: member.deactivatedAt === null ? null : member.deactivatedAt.toISOString(),
    createdAt: member.createdAt.toISOString(),
    updatedAt: member.updatedAt.toISOString(),
  };
}
