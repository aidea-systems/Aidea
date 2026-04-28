import {
  type Currency,
  type InvalidCurrencyError,
  type Oib,
  type OibError,
  type Result,
  err,
  isOk,
  ok,
  parseCurrency,
  parseOib,
} from '@bi/core';
import type { CreateLegalEntityInput } from '@bi/financial';
import { z } from 'zod';

/**
 * Two-stage validation, per the apps/api convention:
 *   1. Zod parses the request body shape (presence, types, basic
 *      string/object constraints).
 *   2. Domain parsers (`parseOib`, `parseCurrency`) lift validated
 *      strings into branded values.
 *
 * We DO NOT fold parseOib/parseCurrency into Zod via `.refine` — doing
 * so loses the structured `Result` errors our parsers produce. The
 * route handler maps each stage's failure to a distinct 400-shape so
 * clients can tell "malformed JSON body" from "invalid OIB".
 */

const monthDayShape = z.object({
  month: z.number().int().min(1).max(12),
  day: z.number().int().min(1).max(31),
});

const vatIdShape = z.object({
  country: z.string().length(2),
  value: z.string().min(1),
});

export const createLegalEntityBodySchema = z.object({
  name: z.string().min(1),
  oib: z.string(),
  vatId: vatIdShape.optional(),
  fiscalYearStart: monthDayShape.optional(),
  defaultCurrency: z.string().optional(),
});

export type CreateLegalEntityBody = z.infer<typeof createLegalEntityBodySchema>;

export type CreateLegalEntityValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidOib'; details: OibError }
  | { kind: 'InvalidCurrency'; details: InvalidCurrencyError };

export function parseCreateLegalEntityBody(
  raw: unknown,
): Result<CreateLegalEntityInput, CreateLegalEntityValidationError> {
  const shape = createLegalEntityBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const oibResult = parseOib(body.oib);
  if (!isOk(oibResult)) {
    return err({ kind: 'InvalidOib', details: oibResult.error });
  }
  const oib: Oib = oibResult.value;

  let defaultCurrency: Currency | undefined;
  if (body.defaultCurrency !== undefined) {
    const currencyResult = parseCurrency(body.defaultCurrency);
    if (!isOk(currencyResult)) {
      return err({ kind: 'InvalidCurrency', details: currencyResult.error });
    }
    defaultCurrency = currencyResult.value;
  }

  // Build the input object only from fields we actually have. Under
  // exactOptionalPropertyTypes, an explicit `undefined` is not assignable
  // to optional fields — we have to omit the key.
  const input: CreateLegalEntityInput = { name: body.name, oib };
  if (body.vatId !== undefined) input.vatId = body.vatId;
  if (body.fiscalYearStart !== undefined) input.fiscalYearStart = body.fiscalYearStart;
  if (defaultCurrency !== undefined) input.defaultCurrency = defaultCurrency;
  return ok(input);
}
