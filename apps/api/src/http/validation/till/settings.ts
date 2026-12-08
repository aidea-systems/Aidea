import { type InvalidIdError, type Result, err, isOk, ok, parseAccountId } from '@bi/core';
import type { TillAccounts } from '@bi/till';
import { z } from 'zod';

/**
 * Request validation for the till's settings, in the usual two stages:
 * Zod for shape, then the domain parser for the ids.
 *
 * `.strict()` rejects `businessUnitId` and `legalEntityId`: the unit is
 * the one in the path, and the legal entity is the unit's.
 */
const bodySchema = z
  .object({
    revenueAccountId: z.string(),
    vatAccountId: z.string(),
    consumptionTaxAccountId: z.string(),
    cardReceivablesAccountId: z.string(),
  })
  .strict();

export type TillSettingsBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidAccountId'; field: keyof TillAccounts; details: InvalidIdError };

export function parseTillSettingsBody(raw: unknown): Result<TillAccounts, TillSettingsBodyError> {
  const shape = bodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const b = shape.data;

  const revenue = parseAccountId(b.revenueAccountId);
  if (!isOk(revenue)) {
    return err({ kind: 'InvalidAccountId', field: 'revenueAccountId', details: revenue.error });
  }
  const vat = parseAccountId(b.vatAccountId);
  if (!isOk(vat)) {
    return err({ kind: 'InvalidAccountId', field: 'vatAccountId', details: vat.error });
  }
  const consumptionTax = parseAccountId(b.consumptionTaxAccountId);
  if (!isOk(consumptionTax)) {
    return err({
      kind: 'InvalidAccountId',
      field: 'consumptionTaxAccountId',
      details: consumptionTax.error,
    });
  }
  const card = parseAccountId(b.cardReceivablesAccountId);
  if (!isOk(card)) {
    return err({
      kind: 'InvalidAccountId',
      field: 'cardReceivablesAccountId',
      details: card.error,
    });
  }

  return ok({
    revenueAccountId: revenue.value,
    vatAccountId: vat.value,
    consumptionTaxAccountId: consumptionTax.value,
    cardReceivablesAccountId: card.value,
  });
}
