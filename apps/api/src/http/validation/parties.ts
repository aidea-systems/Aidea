import {
  type InvalidIdError,
  type LegalEntityId,
  type PartyId,
  type Result,
  err,
  isOk,
  ok,
  parseLegalEntityId,
  parsePartyId,
} from '@bi/core';
import {
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  type PartyCursor,
  type PartyListFilters,
  SEARCH_MIN_LENGTH,
} from '@bi/financial';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../cursors.js';

/**
 * Two-stage validation for `GET /v1/parties` query parameters: Zod
 * validates the surface shape (boolean encoding via 'true'|'false',
 * numeric coercion for limit, min-length on search), then the domain
 * parsers (`parseLegalEntityId`, `decodeCursor`) lift validated strings
 * into branded values. Per ADR 0014, an absent `search` applies no
 * filter; a present `search` must be at least SEARCH_MIN_LENGTH chars.
 *
 * The route handler maps each validation-stage failure to a distinct
 * 400-shape so clients can tell "malformed query" from "invalid cursor"
 * from "invalid legalEntityId."
 */

const triStateBool = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === 'true'));

export const listPartiesQuerySchema = z.object({
  // Format validation is `parseLegalEntityId`'s job downstream; here we
  // just confirm it's a string (Zod's `.uuid()` is RFC-strict and would
  // reject sentinel-shaped UUIDs we use elsewhere).
  legalEntityId: z.string().optional(),
  isCustomer: triStateBool,
  isSupplier: triStateBool,
  isEmployee: triStateBool,
  isTaxAuthority: triStateBool,
  isBank: triStateBool,
  search: z
    .string()
    .min(SEARCH_MIN_LENGTH, `search must be at least ${SEARCH_MIN_LENGTH} characters`)
    .optional(),
  includeSelf: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListPartiesQuery = z.infer<typeof listPartiesQuerySchema>;

export type ListPartiesValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListPartiesQuery = {
  filters: PartyListFilters;
  cursor: PartyCursor | null;
  limit: number;
};

/**
 * Validates the cursor shape: `{ legalName: string, id: <uuid> }`. Used
 * by `decodeCursor` after base64+JSON decode succeed. Throws on shape
 * mismatch; `decodeCursor` translates the throw into the
 * `InvalidCursorError`.
 */
function validatePartyCursor(parsed: unknown): PartyCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.legalName !== 'string') {
    throw new Error('cursor.legalName: expected string');
  }
  if (typeof obj.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parsePartyId(obj.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { legalName: obj.legalName, id: idResult.value };
}

export function parseListPartiesQuery(
  raw: unknown,
): Result<ParsedListPartiesQuery, ListPartiesValidationError> {
  const shape = listPartiesQuerySchema.safeParse(raw);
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

  let cursor: PartyCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validatePartyCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  // Build filters omitting undefined keys so exactOptionalPropertyTypes
  // is happy.
  const filters: PartyListFilters = {};
  if (legalEntityId !== undefined) filters.legalEntityId = legalEntityId;
  if (q.isCustomer !== undefined) filters.isCustomer = q.isCustomer;
  if (q.isSupplier !== undefined) filters.isSupplier = q.isSupplier;
  if (q.isEmployee !== undefined) filters.isEmployee = q.isEmployee;
  if (q.isTaxAuthority !== undefined) filters.isTaxAuthority = q.isTaxAuthority;
  if (q.isBank !== undefined) filters.isBank = q.isBank;
  if (q.search !== undefined) filters.search = q.search;
  filters.includeSelf = q.includeSelf;
  filters.includeInactive = q.includeInactive;

  return ok({
    filters,
    cursor,
    limit: q.limit ?? DEFAULT_LIST_LIMIT,
  });
}

export type ParsedPartyIdParam =
  | { kind: 'ok'; id: PartyId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_party_id'; details: InvalidIdError };

export function parsePartyIdPathParam(raw: unknown): ParsedPartyIdParam {
  // Validate the structural shape only; UUID format is `parsePartyId`'s
  // job. Zod's `.uuid()` is RFC-strict and rejects sentinel-shaped UUIDs
  // (e.g., all-zero version/variant nibbles) that our codebase legitimately
  // uses for fixtures and the SYSTEM_ACTOR_ID — see uuid-id.ts.
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parsePartyId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_party_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}
