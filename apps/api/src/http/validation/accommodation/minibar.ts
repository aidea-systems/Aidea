import {
  MINIBAR_ITEM_NAME_MAX_LENGTH,
  MINIBAR_QUANTITY_MAX,
  type UpdatableMinibarItemFields,
} from '@bi/accommodation';
import {
  type InvalidIdError,
  type MinibarItemId,
  type Money,
  type Result,
  type RoomId,
  type TaxClassId,
  err,
  isOk,
  isValidUuid,
  ok,
  parseMinibarItemId,
  parseRoomId,
  parseTaxClassId,
} from '@bi/core';
import { z } from 'zod';
import { type SetupBodyError, priceSchema, toMoney } from './setup.js';

/**
 * Request validation for the minibar, in the usual two stages: Zod for
 * shape, then the domain parsers. No amount comes with a check: what an
 * item costs is the server's to say.
 */

type InvalidBody = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };
type InvalidId = { kind: 'InvalidId'; entity: string; details: InvalidIdError };

const checkSchema = z
  .object({
    clientRequestId: z.string(),
    roomId: z.string(),
    // Empty: someone looked and nothing was used.
    used: z
      .array(
        z
          .object({
            itemId: z.string(),
            quantity: z.number().int().min(1).max(MINIBAR_QUANTITY_MAX),
          })
          .strict(),
      )
      .max(100)
      .refine((used) => new Set(used.map((line) => line.itemId)).size === used.length, {
        message: 'an item is named twice',
      }),
  })
  .strict();

export function parseMinibarCheckBody(raw: unknown): Result<
  {
    clientRequestId: string;
    roomId: RoomId;
    used: { itemId: MinibarItemId; quantity: number }[];
  },
  InvalidBody | { kind: 'InvalidClientRequestId' } | InvalidId
> {
  const shape = checkSchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const { clientRequestId } = shape.data;
  if (!isValidUuid(clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  const room = parseRoomId(shape.data.roomId);
  if (!isOk(room)) return err({ kind: 'InvalidId', entity: 'room', details: room.error });
  const used: { itemId: MinibarItemId; quantity: number }[] = [];
  for (const line of shape.data.used) {
    // Lower case, so that one item written two ways is still one.
    const id = parseMinibarItemId(line.itemId.toLowerCase());
    if (!isOk(id)) return err({ kind: 'InvalidId', entity: 'minibar_item', details: id.error });
    used.push({ itemId: id.value, quantity: line.quantity });
  }
  return ok({ clientRequestId, roomId: room.value, used });
}

const name = z.string().trim().min(1).max(MINIBAR_ITEM_NAME_MAX_LENGTH);
const sortOrder = z.number().int().min(0).max(2_147_483_647);
const createSchema = z
  .object({ name, price: priceSchema, sortOrder: sortOrder.optional() })
  .strict();

export function parseCreateMinibarItemBody(
  raw: unknown,
): Result<{ name: string; price: Money; sortOrder?: number }, SetupBodyError> {
  const shape = createSchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const price = toMoney(shape.data.price);
  if (!isOk(price)) return price;
  return ok({
    name: shape.data.name,
    price: price.value,
    ...(shape.data.sortOrder === undefined ? {} : { sortOrder: shape.data.sortOrder }),
  });
}

export function parseUpdateMinibarItemBody(
  raw: unknown,
): Result<Partial<UpdatableMinibarItemFields>, SetupBodyError> {
  const shape = createSchema.partial().safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const fields: Partial<UpdatableMinibarItemFields> = {};
  if (shape.data.name !== undefined) fields.name = shape.data.name;
  if (shape.data.sortOrder !== undefined) fields.sortOrder = shape.data.sortOrder;
  if (shape.data.price !== undefined) {
    const price = toMoney(shape.data.price);
    if (!isOk(price)) return price;
    fields.price = price.value;
  }
  return ok(fields);
}

export function parseMinibarTaxClassBody(
  raw: unknown,
): Result<{ taxClassId: TaxClassId | null }, InvalidBody | InvalidId> {
  const shape = z.object({ taxClassId: z.string().nullable() }).strict().safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  if (shape.data.taxClassId === null) return ok({ taxClassId: null });
  const id = parseTaxClassId(shape.data.taxClassId);
  if (!isOk(id)) return err({ kind: 'InvalidId', entity: 'tax_class', details: id.error });
  return ok({ taxClassId: id.value });
}
