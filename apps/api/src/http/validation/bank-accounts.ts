import {
  type AccountId,
  type BankAccountId,
  type Iban,
  type IbanError,
  type InvalidIdError,
  type LegalEntityId,
  type PartyId,
  type Result,
  err,
  isOk,
  ok,
  parseAccountId,
  parseBankAccountId,
  parseIban,
  parseLegalEntityId,
  parsePartyId,
} from '@bi/core';
import {
  type BankAccountCursor,
  type BankAccountListFilters,
  type CreateBankAccountInput,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  SEARCH_MIN_LENGTH,
  type UpdatableBankAccountFields,
} from '@bi/financial';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../cursors.js';

const currencyEnum = z.enum(['EUR', 'USD', 'HRK', 'GBP', 'CHF']);

// -----------------------------------------------------------------------------
// GET /v1/bank-accounts query
// -----------------------------------------------------------------------------

export const listBankAccountsQuerySchema = z.object({
  legalEntityId: z.string().optional(),
  currency: currencyEnum.optional(),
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

export type ListBankAccountsValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListBankAccountsQuery = {
  filters: BankAccountListFilters;
  cursor: BankAccountCursor | null;
  limit: number;
};

function validateBankAccountCursor(parsed: unknown): BankAccountCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.iban !== 'string') {
    throw new Error('cursor.iban: expected string');
  }
  if (typeof obj.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseBankAccountId(obj.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { iban: obj.iban, id: idResult.value };
}

export function parseListBankAccountsQuery(
  raw: unknown,
): Result<ParsedListBankAccountsQuery, ListBankAccountsValidationError> {
  const shape = listBankAccountsQuerySchema.safeParse(raw);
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

  let cursor: BankAccountCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateBankAccountCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  const filters: BankAccountListFilters = {};
  if (legalEntityId !== undefined) filters.legalEntityId = legalEntityId;
  if (q.currency !== undefined) filters.currency = q.currency;
  if (q.search !== undefined) filters.search = q.search;
  filters.includeInactive = q.includeInactive;

  return ok({
    filters,
    cursor,
    limit: q.limit ?? DEFAULT_LIST_LIMIT,
  });
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedBankAccountIdParam =
  | { kind: 'ok'; id: BankAccountId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_bank_account_id'; details: InvalidIdError };

export function parseBankAccountIdPathParam(raw: unknown): ParsedBankAccountIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseBankAccountId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_bank_account_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

// -----------------------------------------------------------------------------
// POST /v1/bank-accounts body
// -----------------------------------------------------------------------------

export const createBankAccountBodySchema = z
  .object({
    legalEntityId: z.string(),
    partyId: z.string(),
    iban: z.string(),
    swift: z.string().min(1).optional(),
    bankName: z.string().min(1),
    currency: currencyEnum,
    linkedAccountId: z.string().optional(),
    adapterConfig: z.record(z.string(), z.unknown()).optional(),
    openingBalance: z.number().int().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type CreateBankAccountValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidPartyId'; details: InvalidIdError }
  | { kind: 'InvalidLinkedAccountId'; details: InvalidIdError }
  | { kind: 'InvalidIban'; details: IbanError };

export function parseCreateBankAccountBody(
  raw: unknown,
): Result<CreateBankAccountInput, CreateBankAccountValidationError> {
  const shape = createBankAccountBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const legalEntityIdResult = parseLegalEntityId(body.legalEntityId);
  if (!isOk(legalEntityIdResult)) {
    return err({ kind: 'InvalidLegalEntityId', details: legalEntityIdResult.error });
  }
  const partyIdResult = parsePartyId(body.partyId);
  if (!isOk(partyIdResult)) {
    return err({ kind: 'InvalidPartyId', details: partyIdResult.error });
  }
  const ibanResult = parseIban(body.iban);
  if (!isOk(ibanResult)) {
    return err({ kind: 'InvalidIban', details: ibanResult.error });
  }
  let linkedAccountId: AccountId | undefined;
  if (body.linkedAccountId !== undefined) {
    const parsed = parseAccountId(body.linkedAccountId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidLinkedAccountId', details: parsed.error });
    }
    linkedAccountId = parsed.value;
  }

  const input: CreateBankAccountInput = {
    legalEntityId: legalEntityIdResult.value,
    partyId: partyIdResult.value,
    iban: ibanResult.value,
    bankName: body.bankName,
    currency: body.currency,
  };
  if (body.swift !== undefined) input.swift = body.swift;
  if (linkedAccountId !== undefined) input.linkedAccountId = linkedAccountId;
  if (body.adapterConfig !== undefined) input.adapterConfig = body.adapterConfig;
  if (body.openingBalance !== undefined) input.openingBalance = BigInt(body.openingBalance);
  if (body.metadata !== undefined) input.metadata = body.metadata;
  return ok(input);
}

// -----------------------------------------------------------------------------
// PATCH /v1/bank-accounts/:id body
// -----------------------------------------------------------------------------

export const updateBankAccountBodySchema = z
  .object({
    bankName: z.string().min(1).optional(),
    swift: z.union([z.string().min(1), z.null()]).optional(),
    linkedAccountId: z.union([z.string(), z.null()]).optional(),
    adapterConfig: z.record(z.string(), z.unknown()).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type UpdateBankAccountValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLinkedAccountId'; details: InvalidIdError };

export function parseUpdateBankAccountBody(
  raw: unknown,
): Result<Partial<UpdatableBankAccountFields>, UpdateBankAccountValidationError> {
  const shape = updateBankAccountBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;
  const fields: Partial<UpdatableBankAccountFields> = {};
  if (body.bankName !== undefined) fields.bankName = body.bankName;
  if (body.swift !== undefined) fields.swift = body.swift;
  if ('linkedAccountId' in body && body.linkedAccountId !== undefined) {
    if (body.linkedAccountId === null) {
      fields.linkedAccountId = null;
    } else {
      const parsed = parseAccountId(body.linkedAccountId);
      if (!isOk(parsed)) {
        return err({ kind: 'InvalidLinkedAccountId', details: parsed.error });
      }
      fields.linkedAccountId = parsed.value;
    }
  }
  if (body.adapterConfig !== undefined) fields.adapterConfig = body.adapterConfig;
  if (body.metadata !== undefined) fields.metadata = body.metadata;
  return ok(fields);
}
