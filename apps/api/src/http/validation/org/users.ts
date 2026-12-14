import {
  type AccessGrantId,
  type InvalidIdError,
  type Result,
  type StaffMemberId,
  err,
  isOk,
  isValidUuid,
  ok,
  parseAccessGrantId,
  parseBusinessUnitId,
  parseLegalEntityId,
  parseStaffMemberId,
} from '@bi/core';
import { type GrantPlace, USER_NAME_MAX_LENGTH, type UpdatableUserProfileFields } from '@bi/org';
import { z } from 'zod';

/**
 * Request parsing for the routes of Administration > Users (ADR 0026,
 * second stage). Two stages as everywhere: Zod for the shape, the
 * domain's parsers for ids.
 */

/** `:userId` is an id of the sign-in service. It has no branded type; its shape is all that is checked. */
export type ParsedUserIdParam =
  | { kind: 'ok'; userId: string }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_user_id'; input: string };

export function parseUserIdPathParam(raw: unknown): ParsedUserIdParam {
  const shape = z.object({ userId: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  if (!isValidUuid(shape.data.userId)) return { kind: 'invalid_user_id', input: shape.data.userId };
  return { kind: 'ok', userId: shape.data.userId };
}

export type ParsedAccessGrantIdParam =
  | { kind: 'ok'; id: AccessGrantId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_access_grant_id'; details: InvalidIdError };

export function parseAccessGrantIdPathParam(raw: unknown): ParsedAccessGrantIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const id = parseAccessGrantId(shape.data.id);
  if (!isOk(id)) return { kind: 'invalid_access_grant_id', details: id.error };
  return { kind: 'ok', id: id.value };
}

export type UserBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidStaffMemberId'; details: InvalidIdError }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidBusinessUnitId'; details: InvalidIdError };

// A name is trimmed here, at the boundary, like every name a person
// types. One that is empty after trimming is refused, not stored as
// empty: `null` is how a name is cleared.
const updateUserBodySchema = z
  .object({
    name: z.string().trim().min(1).max(USER_NAME_MAX_LENGTH).nullable().optional(),
    staffMemberId: z.string().nullable().optional(),
  })
  .strict();

/** PATCH /v1/users/:userId. Both fields optional; `null` clears. */
export function parseUpdateUserBody(
  raw: unknown,
): Result<Partial<UpdatableUserProfileFields>, UserBodyError> {
  const shape = updateUserBodySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });

  const fields: Partial<UpdatableUserProfileFields> = {};
  if (shape.data.name !== undefined) fields.displayName = shape.data.name;
  if (shape.data.staffMemberId !== undefined) {
    if (shape.data.staffMemberId === null) {
      fields.staffMemberId = null;
    } else {
      const id = parseStaffMemberId(shape.data.staffMemberId);
      if (!isOk(id)) return err({ kind: 'InvalidStaffMemberId', details: id.error });
      fields.staffMemberId = id.value satisfies StaffMemberId;
    }
  }
  return ok(fields);
}

const grantBodySchema = z
  .object({
    // Checked for being a string only. Whether it names a role is the
    // service's question, answered against the list of roles.
    roleId: z.string(),
    at: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('group') }).strict(),
      z.object({ kind: z.literal('company'), legalEntityId: z.string() }).strict(),
      z
        .object({
          kind: z.literal('unit'),
          businessUnitId: z.string(),
          withOutlets: z.boolean().optional(),
        })
        .strict(),
    ]),
  })
  .strict();

/** POST /v1/users/:userId/grants: a role and the place it is held at. */
export function parseGrantBody(
  raw: unknown,
): Result<{ roleId: string; place: GrantPlace }, UserBodyError> {
  const shape = grantBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const { roleId, at } = shape.data;

  switch (at.kind) {
    case 'group':
      return ok({ roleId, place: { kind: 'group' } });
    case 'company': {
      const id = parseLegalEntityId(at.legalEntityId);
      if (!isOk(id)) return err({ kind: 'InvalidLegalEntityId', details: id.error });
      return ok({ roleId, place: { kind: 'company', legalEntityId: id.value } });
    }
    case 'unit': {
      const id = parseBusinessUnitId(at.businessUnitId);
      if (!isOk(id)) return err({ kind: 'InvalidBusinessUnitId', details: id.error });
      return ok({
        roleId,
        place: { kind: 'unit', businessUnitId: id.value, withOutlets: at.withOutlets ?? false },
      });
    }
  }
}
