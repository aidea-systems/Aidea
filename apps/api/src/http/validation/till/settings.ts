import { type InvalidIdError, type Result, err, isOk, ok, parseAccountId } from '@bi/core';
import type { TillAccounts, TillCashAccounts } from '@bi/till';
import { z } from 'zod';

/**
 * Request validation for the till's settings, in the usual two stages:
 * Zod for shape, then the domain parser for the ids.
 *
 * `.strict()` rejects `businessUnitId` and `legalEntityId`: the unit is
 * the one in the path, and the legal entity is the unit's.
 *
 * The four accounts of a sale are required. The two for cash movements
 * may be left out or sent as `null`; a PUT replaces the settings, so
 * either way they are then not set.
 */
const bodySchema = z
  .object({
    revenueAccountId: z.string(),
    vatAccountId: z.string(),
    consumptionTaxAccountId: z.string(),
    cardReceivablesAccountId: z.string(),
    safeAccountId: z.string().nullable().optional(),
    paidOutAccountId: z.string().nullable().optional(),
  })
  .strict();

type SettingsField = keyof TillAccounts | keyof TillCashAccounts;

export type TillSettingsBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidAccountId'; field: SettingsField; details: InvalidIdError };

export function parseTillSettingsBody(
  raw: unknown,
): Result<TillAccounts & TillCashAccounts, TillSettingsBodyError> {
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

  const optional = (
    field: keyof TillCashAccounts,
  ): Result<TillCashAccounts[typeof field], TillSettingsBodyError> => {
    const rawId = b[field];
    if (rawId === undefined || rawId === null) return ok(null);
    const parsed = parseAccountId(rawId);
    return isOk(parsed)
      ? ok(parsed.value)
      : err({ kind: 'InvalidAccountId', field, details: parsed.error });
  };
  const safe = optional('safeAccountId');
  if (!isOk(safe)) return err(safe.error);
  const paidOut = optional('paidOutAccountId');
  if (!isOk(paidOut)) return err(paidOut.error);

  return ok({
    revenueAccountId: revenue.value,
    vatAccountId: vat.value,
    consumptionTaxAccountId: consumptionTax.value,
    cardReceivablesAccountId: card.value,
    safeAccountId: safe.value,
    paidOutAccountId: paidOut.value,
  });
}
