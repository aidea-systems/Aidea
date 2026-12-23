import {
  RATE_PLAN_ADJUSTMENT_BP_MAX,
  RATE_PLAN_ADJUSTMENT_BP_MIN,
  RATE_PLAN_INCLUDES_MAX_LENGTH,
  RATE_PLAN_NAME_MAX_LENGTH,
  ROOM_FLOOR_MAX,
  ROOM_FLOOR_MIN,
  ROOM_NUMBER_MAX_LENGTH,
  ROOM_TYPE_CAPACITY_MAX,
  ROOM_TYPE_NAME_MAX_LENGTH,
  type UpdatableRatePlanFields,
  type UpdatableRoomFields,
  type UpdatableRoomTypeFields,
} from '@bi/accommodation';
import {
  type InvalidCurrencyError,
  type InvalidIdError,
  type Money,
  type Result,
  type RoomTypeId,
  err,
  isOk,
  money,
  ok,
  parseCurrency,
  parseRoomTypeId,
} from '@bi/core';
import { z } from 'zod';

/**
 * Request bodies for a venue's room types, rooms and rate plans, in the
 * usual two stages: Zod for shape, then the domain parsers for ids and
 * currencies. Names and numbers are trimmed here, so the services store
 * them as they arrive.
 *
 * A price is `{ "amount": 11800, "currency": "EUR" }`: whole minor
 * units, VAT included.
 */

const sortOrderSchema = z.number().int().min(0).max(1_000_000);
const metadataSchema = z.record(z.string(), z.unknown());
/** Whole minor units. The upper bound keeps the number exact in JSON. */
export const priceSchema = z
  .object({ amount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), currency: z.string() })
  .strict();

export type SetupBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidCurrency'; details: InvalidCurrencyError }
  | { kind: 'InvalidRoomTypeId'; details: InvalidIdError };

export function toMoney(price: z.infer<typeof priceSchema>): Result<Money, SetupBodyError> {
  const currency = parseCurrency(price.currency);
  if (!isOk(currency)) return err({ kind: 'InvalidCurrency', details: currency.error });
  return ok(money(BigInt(price.amount), currency.value));
}

// -----------------------------------------------------------------------------
// Room types
// -----------------------------------------------------------------------------

const roomTypeNameSchema = z.string().trim().min(1).max(ROOM_TYPE_NAME_MAX_LENGTH);
const capacitySchema = z.number().int().min(1).max(ROOM_TYPE_CAPACITY_MAX);

const createRoomTypeSchema = z
  .object({
    name: roomTypeNameSchema,
    capacity: capacitySchema,
    rate: priceSchema,
    sortOrder: sortOrderSchema.optional(),
    metadata: metadataSchema.optional(),
  })
  .strict();

export type ParsedCreateRoomTypeBody = {
  name: string;
  capacity: number;
  rate: Money;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

export function parseCreateRoomTypeBody(
  raw: unknown,
): Result<ParsedCreateRoomTypeBody, SetupBodyError> {
  const shape = createRoomTypeSchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const rate = toMoney(shape.data.rate);
  if (!isOk(rate)) return rate;
  const body: ParsedCreateRoomTypeBody = {
    name: shape.data.name,
    capacity: shape.data.capacity,
    rate: rate.value,
  };
  if (shape.data.sortOrder !== undefined) body.sortOrder = shape.data.sortOrder;
  if (shape.data.metadata !== undefined) body.metadata = shape.data.metadata;
  return ok(body);
}

const updateRoomTypeSchema = z
  .object({
    name: roomTypeNameSchema.optional(),
    capacity: capacitySchema.optional(),
    rate: priceSchema.optional(),
    sortOrder: sortOrderSchema.optional(),
    metadata: metadataSchema.optional(),
  })
  .strict();

export function parseUpdateRoomTypeBody(
  raw: unknown,
): Result<Partial<UpdatableRoomTypeFields>, SetupBodyError> {
  const shape = updateRoomTypeSchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const fields: Partial<UpdatableRoomTypeFields> = {};
  if (shape.data.name !== undefined) fields.name = shape.data.name;
  if (shape.data.capacity !== undefined) fields.capacity = shape.data.capacity;
  if (shape.data.rate !== undefined) {
    const rate = toMoney(shape.data.rate);
    if (!isOk(rate)) return rate;
    fields.rate = rate.value;
  }
  if (shape.data.sortOrder !== undefined) fields.sortOrder = shape.data.sortOrder;
  if (shape.data.metadata !== undefined) fields.metadata = shape.data.metadata;
  return ok(fields);
}

// -----------------------------------------------------------------------------
// Rooms
// -----------------------------------------------------------------------------

const roomNumberSchema = z.string().trim().min(1).max(ROOM_NUMBER_MAX_LENGTH);
const floorSchema = z.number().int().min(ROOM_FLOOR_MIN).max(ROOM_FLOOR_MAX);

const createRoomSchema = z
  .object({
    roomTypeId: z.string(),
    number: roomNumberSchema,
    floor: floorSchema,
    metadata: metadataSchema.optional(),
  })
  .strict();

export type ParsedCreateRoomBody = {
  roomTypeId: RoomTypeId;
  number: string;
  floor: number;
  metadata?: Record<string, unknown>;
};

export function parseCreateRoomBody(raw: unknown): Result<ParsedCreateRoomBody, SetupBodyError> {
  const shape = createRoomSchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const roomTypeId = parseRoomTypeId(shape.data.roomTypeId);
  if (!isOk(roomTypeId)) return err({ kind: 'InvalidRoomTypeId', details: roomTypeId.error });
  const body: ParsedCreateRoomBody = {
    roomTypeId: roomTypeId.value,
    number: shape.data.number,
    floor: shape.data.floor,
  };
  if (shape.data.metadata !== undefined) body.metadata = shape.data.metadata;
  return ok(body);
}

// The type of a room is not in the schema: it cannot be changed, and
// the strict schema says so to a client that tries.
const updateRoomSchema = z
  .object({
    number: roomNumberSchema.optional(),
    floor: floorSchema.optional(),
    metadata: metadataSchema.optional(),
  })
  .strict();

export function parseUpdateRoomBody(
  raw: unknown,
): Result<Partial<UpdatableRoomFields>, SetupBodyError> {
  const shape = updateRoomSchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const fields: Partial<UpdatableRoomFields> = {};
  if (shape.data.number !== undefined) fields.number = shape.data.number;
  if (shape.data.floor !== undefined) fields.floor = shape.data.floor;
  if (shape.data.metadata !== undefined) fields.metadata = shape.data.metadata;
  return ok(fields);
}

// -----------------------------------------------------------------------------
// Rate plans
// -----------------------------------------------------------------------------

const ratePlanNameSchema = z.string().trim().min(1).max(RATE_PLAN_NAME_MAX_LENGTH);
const includesSchema = z.string().trim().min(1).max(RATE_PLAN_INCLUDES_MAX_LENGTH);
/** Signed basis points of the room type's price: 1500 is 15 % more, -1000 is 10 % less. */
const adjustmentSchema = z
  .number()
  .int()
  .min(RATE_PLAN_ADJUSTMENT_BP_MIN)
  .max(RATE_PLAN_ADJUSTMENT_BP_MAX);

const createRatePlanSchema = z
  .object({
    name: ratePlanNameSchema,
    includes: includesSchema.optional(),
    adjustmentBp: adjustmentSchema.optional(),
    sortOrder: sortOrderSchema.optional(),
    metadata: metadataSchema.optional(),
  })
  .strict();

export type ParsedCreateRatePlanBody = {
  name: string;
  includes?: string;
  adjustmentBp?: number;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

export function parseCreateRatePlanBody(
  raw: unknown,
): Result<ParsedCreateRatePlanBody, SetupBodyError> {
  const shape = createRatePlanSchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const body: ParsedCreateRatePlanBody = { name: shape.data.name };
  if (shape.data.includes !== undefined) body.includes = shape.data.includes;
  if (shape.data.adjustmentBp !== undefined) body.adjustmentBp = shape.data.adjustmentBp;
  if (shape.data.sortOrder !== undefined) body.sortOrder = shape.data.sortOrder;
  if (shape.data.metadata !== undefined) body.metadata = shape.data.metadata;
  return ok(body);
}

const updateRatePlanSchema = z
  .object({
    name: ratePlanNameSchema.optional(),
    // `null` clears it.
    includes: z.union([includesSchema, z.null()]).optional(),
    adjustmentBp: adjustmentSchema.optional(),
    sortOrder: sortOrderSchema.optional(),
    metadata: metadataSchema.optional(),
  })
  .strict();

export function parseUpdateRatePlanBody(
  raw: unknown,
): Result<Partial<UpdatableRatePlanFields>, SetupBodyError> {
  const shape = updateRatePlanSchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const fields: Partial<UpdatableRatePlanFields> = {};
  if (shape.data.name !== undefined) fields.name = shape.data.name;
  if (shape.data.includes !== undefined) fields.includes = shape.data.includes;
  if (shape.data.adjustmentBp !== undefined) fields.adjustmentBp = shape.data.adjustmentBp;
  if (shape.data.sortOrder !== undefined) fields.sortOrder = shape.data.sortOrder;
  if (shape.data.metadata !== undefined) fields.metadata = shape.data.metadata;
  return ok(fields);
}
