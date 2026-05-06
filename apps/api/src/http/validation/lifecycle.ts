import { type Result, err, ok } from '@bi/core';
import { z } from 'zod';

/**
 * POST /:basePath/:id/{deactivate,reactivate} body shape — an optional
 * `reason` string. Empty body, missing body, and `{}` all map to "no
 * reason." Extra keys are rejected.
 *
 * This is the canonical definition; entity-specific validation modules
 * (parties.ts, accounts.ts, bank-accounts.ts, ...) re-import from here
 * rather than duplicating the schema.
 */
const lifecycleBodySchema = z.object({ reason: z.string().min(1).optional() }).strict();

export type LifecycleValidationError = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };

export function parseLifecycleBody(
  raw: unknown,
): Result<{ reason: string | undefined }, LifecycleValidationError> {
  const candidate = raw === null || raw === undefined ? {} : raw;
  const parsed = lifecycleBodySchema.safeParse(candidate);
  if (!parsed.success) {
    return err({ kind: 'InvalidBody', issues: parsed.error.issues });
  }
  return ok({ reason: parsed.data.reason });
}
