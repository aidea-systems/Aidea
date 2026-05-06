import {
  type AccountId,
  type InvalidIdError,
  type LegalEntityId,
  type Result,
  err,
  isOk,
  ok,
  parseAccountId,
  parseLegalEntityId,
} from '@bi/core';
import {
  type AccountCursor,
  type AccountListFilters,
  type CreateAccountInput,
  DEFAULT_LIST_LIMIT,
  type ImportKontniPlanInput,
  MAX_LIST_LIMIT,
  SEARCH_MIN_LENGTH,
  type UpdatableAccountFields,
} from '@bi/financial';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../cursors.js';

/**
 * Two-stage validation for the account endpoints. Zod validates surface
 * shape; domain parsers (`parseAccountId`, `parseLegalEntityId`,
 * `decodeCursor`) lift validated strings into branded values. Path UUIDs
 * use `z.string()` then domain `parse*` per the codebase's convention
 * (Zod's `.uuid()` is RFC-strict and rejects sentinel-shaped UUIDs we
 * use elsewhere).
 *
 * The route handler maps each validation-stage failure to a distinct
 * 400-shape so clients can tell "malformed body/query" from "invalid id"
 * from "invalid cursor."
 */

const accountTypeEnum = z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']);
const currencyEnum = z.enum(['EUR', 'USD', 'HRK', 'GBP', 'CHF']);
const triStateBool = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === 'true'));

/**
 * `parentId` is tri-state with the asymmetric magic-literal `'null'`:
 *   - absent → no filter
 *   - the literal string 'null' → top-level only (parent_id IS NULL)
 *   - any other string → parsed as AccountId, filters children of that id
 *
 * `'null'` is a string literal in the query-param surface because
 * URL query params are strings; the alternative (`topLevelOnly: boolean`)
 * breaks symmetry with the AccountId case. Documented here so consumers
 * can find the convention.
 */
export const listAccountsQuerySchema = z.object({
  legalEntityId: z.string().optional(),
  accountType: accountTypeEnum.optional(),
  isPostable: triStateBool,
  parentId: z.string().optional(),
  search: z
    .string()
    .min(SEARCH_MIN_LENGTH, `search must be at least ${SEARCH_MIN_LENGTH} characters`)
    .optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListAccountsQuery = z.infer<typeof listAccountsQuerySchema>;

export type ListAccountsValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidParentId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListAccountsQuery = {
  filters: AccountListFilters;
  cursor: AccountCursor | null;
  limit: number;
};

function validateAccountCursor(parsed: unknown): AccountCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.code !== 'string') {
    throw new Error('cursor.code: expected string');
  }
  if (typeof obj.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseAccountId(obj.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { code: obj.code, id: idResult.value };
}

export function parseListAccountsQuery(
  raw: unknown,
): Result<ParsedListAccountsQuery, ListAccountsValidationError> {
  const shape = listAccountsQuerySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  }
  const q = shape.data;

  let legalEntityId: LegalEntityId | undefined;
  if (q.legalEntityId !== undefined) {
    const parsed = parseLegalEntityId(q.legalEntityId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidLegalEntityId', details: parsed.error });
    }
    legalEntityId = parsed.value;
  }

  // parentId tri-state: absent | literal 'null' | UUID-shaped string.
  let parentIdField: { present: false } | { present: true; value: AccountId | null } = {
    present: false,
  };
  if (q.parentId !== undefined) {
    if (q.parentId === 'null') {
      parentIdField = { present: true, value: null };
    } else {
      const parsed = parseAccountId(q.parentId);
      if (!isOk(parsed)) {
        return err({ kind: 'InvalidParentId', details: parsed.error });
      }
      parentIdField = { present: true, value: parsed.value };
    }
  }

  let cursor: AccountCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateAccountCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  const filters: AccountListFilters = {};
  if (legalEntityId !== undefined) filters.legalEntityId = legalEntityId;
  if (q.accountType !== undefined) filters.accountType = q.accountType;
  if (q.isPostable !== undefined) filters.isPostable = q.isPostable;
  if (parentIdField.present) filters.parentId = parentIdField.value;
  if (q.search !== undefined) filters.search = q.search;
  filters.includeInactive = q.includeInactive;

  return ok({
    filters,
    cursor,
    limit: q.limit ?? DEFAULT_LIST_LIMIT,
  });
}

export type ParsedAccountIdParam =
  | { kind: 'ok'; id: AccountId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_account_id'; details: InvalidIdError };

export function parseAccountIdPathParam(raw: unknown): ParsedAccountIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseAccountId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_account_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

/**
 * POST /v1/accounts body. `normalBalance` is intentionally absent —
 * derived server-side from `accountType`. `.strict()` rejects unknown
 * keys, which catches a client trying to send `normalBalance` in the
 * body with a generic "unknown field" 400.
 */
export const createAccountBodySchema = z
  .object({
    legalEntityId: z.string(),
    code: z.string().min(1),
    name: z.string().min(1),
    parentId: z.string().optional(),
    accountType: accountTypeEnum,
    isPostable: z.boolean().optional(),
    currency: currencyEnum.optional(),
    description: z.string().min(1).optional(),
  })
  .strict();

export type CreateAccountValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidParentId'; details: InvalidIdError };

export function parseCreateAccountBody(
  raw: unknown,
): Result<CreateAccountInput, CreateAccountValidationError> {
  const shape = createAccountBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const legalEntityIdResult = parseLegalEntityId(body.legalEntityId);
  if (!isOk(legalEntityIdResult)) {
    return err({ kind: 'InvalidLegalEntityId', details: legalEntityIdResult.error });
  }

  let parentId: AccountId | undefined;
  if (body.parentId !== undefined) {
    const parsed = parseAccountId(body.parentId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidParentId', details: parsed.error });
    }
    parentId = parsed.value;
  }

  const input: CreateAccountInput = {
    legalEntityId: legalEntityIdResult.value,
    code: body.code,
    name: body.name,
    accountType: body.accountType,
  };
  if (parentId !== undefined) input.parentId = parentId;
  if (body.isPostable !== undefined) input.isPostable = body.isPostable;
  if (body.currency !== undefined) input.currency = body.currency;
  if (body.description !== undefined) input.description = body.description;
  return ok(input);
}

/**
 * PATCH /v1/accounts/:id body. Strict so an unknown field (notably
 * `code`, `accountType`, `parentId`, `isPostable`, `currency`,
 * `normalBalance`, `legalEntityId`) is rejected with 400 — the
 * UpdatableAccountFields surface is intentionally narrow per ADR 0013.
 *
 * `description` accepts string or null (callers can clear by passing
 * null; absent means "don't touch"). Empty string is rejected — we
 * treat it as a malformed input rather than "clear" since the caller
 * has the explicit null option.
 */
export const updateAccountBodySchema = z
  .object({
    name: z.string().min(1).optional(),
    description: z.union([z.string().min(1), z.null()]).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type UpdateAccountValidationError = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };

export function parseUpdateAccountBody(
  raw: unknown,
): Result<Partial<UpdatableAccountFields>, UpdateAccountValidationError> {
  const shape = updateAccountBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;
  const fields: Partial<UpdatableAccountFields> = {};
  if (body.name !== undefined) fields.name = body.name;
  if (body.description !== undefined) fields.description = body.description;
  if (body.metadata !== undefined) fields.metadata = body.metadata;
  return ok(fields);
}

/**
 * POST /v1/accounts/:id/{deactivate,reactivate} body — same shape as
 * parties: optional `reason` string. Empty body, missing body, and `{}`
 * all map to "no reason." Extra keys rejected.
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

/**
 * POST /v1/accounts/import body. The Zod schema validates surface
 * shape; the importer service performs domain validation (cycles,
 * missing parents, etc.) and returns structured errors.
 */
export const importKontniPlanBodySchema = z
  .object({
    legalEntityId: z.string(),
    accounts: z.array(
      z
        .object({
          code: z.string().min(1),
          name: z.string().min(1),
          accountType: accountTypeEnum,
          isPostable: z.boolean(),
          parent: z.union([z.string().min(1), z.null()]),
          description: z.union([z.string().min(1), z.null()]).optional(),
          currency: currencyEnum.optional(),
        })
        .strict(),
    ),
  })
  .strict();

export type ImportKontniPlanValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError };

export function parseImportKontniPlanBody(
  raw: unknown,
): Result<ImportKontniPlanInput, ImportKontniPlanValidationError> {
  const shape = importKontniPlanBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const legalEntityIdResult = parseLegalEntityId(body.legalEntityId);
  if (!isOk(legalEntityIdResult)) {
    return err({ kind: 'InvalidLegalEntityId', details: legalEntityIdResult.error });
  }

  // Drop explicitly-undefined optional fields so exactOptionalPropertyTypes
  // is happy on assignment.
  const accounts = body.accounts.map((a) => {
    const out: ImportKontniPlanInput['accounts'][number] = {
      code: a.code,
      name: a.name,
      accountType: a.accountType,
      isPostable: a.isPostable,
      parent: a.parent,
    };
    if (a.description !== undefined) out.description = a.description;
    if (a.currency !== undefined) out.currency = a.currency;
    return out;
  });

  return ok({ legalEntityId: legalEntityIdResult.value, accounts });
}
