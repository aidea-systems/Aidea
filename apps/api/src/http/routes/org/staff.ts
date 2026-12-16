import { getCurrentTenantContext, isOk, match, parseStaffMemberId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  MAX_LIST_LIMIT,
  type StaffAssignmentError,
  type StaffMember,
  type StaffMemberCursor,
  type VerifyStaffPinError,
  createStaffMember,
  deactivateStaffMember,
  endStaffSession,
  findBusinessUnitById,
  findStaffMemberById,
  listStaffMembers,
  reactivateStaffMember,
  resolveStaffSession,
  setStaffPin,
  staffDirectory,
  startOwnStaffSession,
  startStaffSession,
  updateStaffMember,
  verifyStaffPin,
} from '@bi/org';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { registerLifecycleRoutes } from '../../lib/lifecycle-routes.js';
import { readStaffSessionToken } from '../../lib/staff-session-header.js';
import {
  type PinBodyError,
  type StaffBodyError,
  parseCreateStaffBody,
  parseListStaffQuery,
  parsePinBody,
  parseStaffIdPathParam,
  parseUnitIdPathParam,
  parseUpdateStaffBody,
  parseVenueStaffQuery,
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
 *   POST  /v1/business-units/:unitId/staff/:id/sessions       log in
 *   GET   /v1/business-units/:unitId/staff-names              names to choose from
 *   POST  /v1/business-units/:unitId/staff-sessions/mine      log in as oneself, no PIN
 *   GET   /v1/business-units/:unitId/staff-sessions/current   who is logged in
 *   POST  /v1/business-units/:unitId/staff-sessions/end       log out
 *
 * No response contains a PIN or its hash, and no error echoes a PIN.
 * A staff session's token appears in exactly one response, the one that
 * starts the session; afterwards the client sends it in the header
 * `x-staff-session`.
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
 * verify-pin and log in also answer:
 *   403 wrong_pin        with `attemptsLeft`
 *   423 staff_pin_locked with `lockedUntil`
 * and never 401. That status means the signed-in session is invalid,
 * and a client reacting to it would sign the tablet out.
 *
 * `current` answers 403 staff_session_not_valid for a token that names
 * no valid session here, for the same reason not 401. Log out always
 * answers 204, whatever the token was, so it cannot be used to test
 * tokens.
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
      err: (e) => replyWithPinCheckError(reply, e),
    });
  });

  // Log in at a till: the same PIN check, followed by a session.
  app.post('/v1/business-units/:unitId/staff/:id/sessions', async (request, reply) => {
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

    const result = await startStaffSession(
      opts.userDb,
      { clock: opts.clock },
      { businessUnitId: path.businessUnitId, staffMemberId: path.staffMemberId, pin: pin.value },
    );
    return match(result, {
      ok: (started) =>
        reply.code(201).send({
          // The only time the token is sent. The client keeps it.
          token: started.token,
          expiresAt: started.session.expiresAt.toISOString(),
          staffMember: serializeStaffMember(started.staffMember),
        }),
      err: (e) => replyWithPinCheckError(reply, e),
    });
  });

  // The names at a venue, for whoever lists them before a PIN is asked
  // for: a till's tablet, a reception. A name and an id, nothing of the
  // staff record (ADR 0026): this route is open to roles that may not
  // read one.
  app.get('/v1/business-units/:unitId/staff-names', async (request, reply) => {
    const path = parseUnitIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_business_unit_id') {
      return reply.code(400).send({ error: 'invalid_business_unit_id', details: path.details });
    }
    const names = await withTenantTx(opts.userDb, async (tx) => {
      const unit = await findBusinessUnitById(tx, path.businessUnitId);
      return unit === null ? null : staffDirectory.listStaffAtUnit(tx, unit.id);
    });
    if (names === null) {
      return reply.code(404).send({ error: 'business_unit_not_found' });
    }
    return reply.code(200).send({ items: names.map(({ id, name }) => ({ id, name })) });
  });

  // The venue's staff, for its Employees screen (ADR 0026, decision 6 as
  // amended 2026-12-16): for the owner and the venue's managers
  // (`staff.read`). No OIB, PIN or sign-in: whether an OIB is on record
  // is all a manager learns of it. Every page at once: a venue has a
  // handful of staff, and the screen sorts and searches them itself.
  app.get('/v1/business-units/:unitId/staff', async (request, reply) => {
    const path = parseUnitIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_business_unit_id') {
      return reply.code(400).send({ error: 'invalid_business_unit_id', details: path.details });
    }
    const query = parseVenueStaffQuery(request.query);
    if (!isOk(query)) {
      return reply.code(400).send({ error: 'invalid_query', issues: query.error.issues });
    }
    const staff = await withTenantTx(opts.userDb, async (tx) => {
      const unit = await findBusinessUnitById(tx, path.businessUnitId);
      if (unit === null) return null;
      const all: StaffMember[] = [];
      let cursor: StaffMemberCursor | null = null;
      do {
        const page = await listStaffMembers(
          tx,
          { businessUnitId: unit.id, includeInactive: query.value.includeInactive },
          cursor,
          MAX_LIST_LIMIT,
        );
        all.push(...page.staffMembers);
        cursor = page.nextCursor;
      } while (cursor !== null);
      return all;
    });
    if (staff === null) {
      return reply.code(404).send({ error: 'business_unit_not_found' });
    }
    return reply.code(200).send({
      staff: staff.map((member) => ({
        id: member.id,
        name: member.name,
        hasOib: member.oib !== null,
        businessUnitIds: member.businessUnitIds,
        permissions: member.permissions,
        isActive: member.isActive,
      })),
    });
  });

  // Log in as oneself, with no PIN (ADR 0026, decision 15): the
  // staff member the signed-in user is linked to. Answered like a log-in
  // with a PIN; who may ask is the access table's (`staff.self`).
  app.post('/v1/business-units/:unitId/staff-sessions/mine', async (request, reply) => {
    const path = parseUnitIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_business_unit_id') {
      return reply.code(400).send({ error: 'invalid_business_unit_id', details: path.details });
    }
    const result = await startOwnStaffSession(
      opts.userDb,
      { clock: opts.clock },
      { businessUnitId: path.businessUnitId, userId: getCurrentTenantContext().userId },
    );
    if (!isOk(result)) {
      const e = result.error;
      switch (e.kind) {
        case 'NotLinkedToStaff':
          return reply.code(409).send({ error: 'not_linked_to_staff' });
        case 'StaffMemberNotFound':
          return reply.code(404).send({ error: 'staff_member_not_found', ...e });
      }
    }
    return reply.code(201).send({
      // The only time the token is sent. The client keeps it.
      token: result.value.token,
      expiresAt: result.value.session.expiresAt.toISOString(),
      staffMember: serializeStaffMember(result.value.staffMember),
    });
  });

  app.get('/v1/business-units/:unitId/staff-sessions/current', async (request, reply) => {
    const path = parseUnitIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_business_unit_id') {
      return reply.code(400).send({ error: 'invalid_business_unit_id', details: path.details });
    }
    const token = readStaffSessionToken(request);
    const resolved =
      token === null
        ? null
        : await withTenantTx(opts.userDb, (tx) =>
            resolveStaffSession(tx, {
              businessUnitId: path.businessUnitId,
              token,
              now: opts.clock(),
            }),
          );
    if (resolved === null) {
      // One answer for every reason. Not 401: the tablet's own sign-in is fine.
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    return reply.code(200).send({
      expiresAt: resolved.session.expiresAt.toISOString(),
      staffMember: serializeStaffMember(resolved.staffMember),
    });
  });

  app.post('/v1/business-units/:unitId/staff-sessions/end', async (request, reply) => {
    const path = parseUnitIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_business_unit_id') {
      return reply.code(400).send({ error: 'invalid_business_unit_id', details: path.details });
    }
    const token = readStaffSessionToken(request);
    if (token !== null) {
      await endStaffSession(opts.userDb, { businessUnitId: path.businessUnitId, token });
    }
    return reply.code(204).send();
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

/** The answers of a PIN check that did not succeed, shared by verify-pin and log in. */
function replyWithPinCheckError(reply: FastifyReply, e: VerifyStaffPinError): FastifyReply {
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
}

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
    permissions: member.permissions,
    pinLockedUntil: member.pinLockedUntil === null ? null : member.pinLockedUntil.toISOString(),
    metadata: member.metadata,
    isActive: member.isActive,
    deactivatedAt: member.deactivatedAt === null ? null : member.deactivatedAt.toISOString(),
    createdAt: member.createdAt.toISOString(),
    updatedAt: member.updatedAt.toISOString(),
  };
}
