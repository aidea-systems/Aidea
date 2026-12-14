import {
  DOCUMENT_NUMBER_MAX_LENGTH,
  DOCUMENT_TYPES,
  GUEST_ADDRESS_MAX_LENGTH,
  GUEST_CITY_MAX_LENGTH,
  GUEST_NAME_MAX_LENGTH,
  GUEST_SEXES,
  type GuestParticulars,
  TAX_EXEMPTIONS,
  type UpdatableStayGuestFields,
} from '@bi/accommodation';
import {
  type InvalidIdError,
  type Result,
  type RoomReservationId,
  type StayGuestId,
  err,
  isOk,
  ok,
  parseRoomReservationId,
  parseStayGuestId,
} from '@bi/core';
import { z } from 'zod';
import { isoDateString } from '../iso-date.js';

/**
 * Request validation for the guests of a stay (ADR 0027), in the usual
 * two stages. Zod checks shape and trims what a person typed; whether a
 * country is one, and whether a date of birth can be, is the service's
 * to say, because the answer names the field without echoing the value.
 *
 * **A body here is personal data.** A refusal names fields and never
 * repeats what was sent: Zod's issues carry paths and messages, not the
 * input.
 */

type InvalidBody = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };

const name = z.string().trim().min(1).max(GUEST_NAME_MAX_LENGTH);
const city = z.string().trim().min(1).max(GUEST_CITY_MAX_LENGTH);
// Three letters, in either case: a reception types "hrv". Whether it is a country is asked later.
const country = z
  .string()
  .trim()
  .length(3)
  .transform((value) => value.toUpperCase());

const particulars = {
  givenName: name,
  surname: name,
  sex: z.enum(GUEST_SEXES),
  dateOfBirth: isoDateString,
  countryOfBirth: country,
  cityOfBirth: city,
  citizenship: country,
  countryOfResidence: country,
  cityOfResidence: city,
  residenceAddress: z.string().trim().min(1).max(GUEST_ADDRESS_MAX_LENGTH).nullable(),
  documentType: z.enum(DOCUMENT_TYPES),
  documentNumber: z.string().trim().min(1).max(DOCUMENT_NUMBER_MAX_LENGTH),
  taxExemption: z.enum(TAX_EXEMPTIONS).nullable(),
};

const addGuestBodySchema = z
  .object({
    ...particulars,
    residenceAddress: particulars.residenceAddress.optional(),
    taxExemption: particulars.taxExemption.optional(),
  })
  .strict();

/** POST .../reservations/:id/guests: everything a document says; the address and an exemption may be left out. */
export function parseAddGuestBody(
  raw: unknown,
): Result<GuestParticulars & { documentNumber: string }, InvalidBody> {
  const shape = addGuestBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: withoutInput(shape.error.issues) });
  const { residenceAddress, taxExemption, ...rest } = shape.data;
  return ok({
    ...rest,
    residenceAddress: residenceAddress ?? null,
    taxExemption: taxExemption ?? null,
  });
}

const updateGuestBodySchema = z.object(particulars).partial().strict();

/** PATCH .../reservations/:id/guests/:guestId: any of the particulars. An absent key is left as it is. */
export function parseUpdateGuestBody(
  raw: unknown,
): Result<Partial<UpdatableStayGuestFields>, InvalidBody> {
  const shape = updateGuestBodySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidBody', issues: withoutInput(shape.error.issues) });
  // `exactOptionalPropertyTypes`: a key Zod left undefined is dropped, not passed on as undefined.
  const fields: Partial<UpdatableStayGuestFields> = {};
  for (const [key, value] of Object.entries(shape.data)) {
    if (value !== undefined) Object.assign(fields, { [key]: value });
  }
  return ok(fields);
}

/**
 * Zod's issues without the value that failed. An issue for an enum or a
 * date can carry what was sent (`input`, `received`); what was sent is
 * a person's particulars, and a refusal must not repeat them.
 */
function withoutInput(issues: z.core.$ZodIssue[]): z.core.$ZodIssue[] {
  return issues.map((issue) => {
    const {
      input: _input,
      received: _received,
      ...rest
    } = issue as z.core.$ZodIssue & {
      input?: unknown;
      received?: unknown;
    };
    return {
      ...rest,
      message: issue.code === 'custom' ? 'invalid value' : issue.message,
    } as z.core.$ZodIssue;
  });
}

export type ParsedGuestPath =
  | { kind: 'ok'; id: RoomReservationId; guestId: StayGuestId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_id'; entity: 'reservation' | 'stay_guest'; details: InvalidIdError };

/** The `:id` and `:guestId` of a guest's path. */
export function parseGuestPath(raw: unknown): ParsedGuestPath {
  const shape = z.object({ id: z.string(), guestId: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const id = parseRoomReservationId(shape.data.id);
  if (!isOk(id)) return { kind: 'invalid_id', entity: 'reservation', details: id.error };
  const guestId = parseStayGuestId(shape.data.guestId);
  if (!isOk(guestId)) return { kind: 'invalid_id', entity: 'stay_guest', details: guestId.error };
  return { kind: 'ok', id: id.value, guestId: guestId.value };
}
