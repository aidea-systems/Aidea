import {
  type InvalidIdError,
  type LegalEntityId,
  type PartyId,
  type PartyTaxIdId,
  type Result,
  err,
  isOk,
  ok,
  parseLegalEntityId,
  parsePartyId,
  parsePartyTaxIdId,
} from '@bi/core';
import type { AddPartyTaxIdInput, CreatePartyInput, UpdatablePartyRowFields } from '@bi/financial';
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

/**
 * Path parameter parsers shared by all write endpoints under
 * `/v1/parties/:id` and `/v1/parties/:id/tax-ids/:taxIdId`. Each returns
 * a discriminated-union result; the route handlers map each variant
 * to a distinct 400 shape.
 */
export type ParsedPartyTaxIdsPathParams =
  | { kind: 'ok'; partyId: PartyId; taxIdId: PartyTaxIdId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_party_id'; details: InvalidIdError }
  | { kind: 'invalid_tax_id_id'; details: InvalidIdError };

export function parsePartyTaxIdsPathParams(raw: unknown): ParsedPartyTaxIdsPathParams {
  const shape = z.object({ id: z.string(), taxIdId: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const partyResult = parsePartyId(shape.data.id);
  if (!isOk(partyResult)) return { kind: 'invalid_party_id', details: partyResult.error };
  const taxResult = parsePartyTaxIdId(shape.data.taxIdId);
  if (!isOk(taxResult)) return { kind: 'invalid_tax_id_id', details: taxResult.error };
  return { kind: 'ok', partyId: partyResult.value, taxIdId: taxResult.value };
}

/**
 * Two-stage Zod-then-domain-parser body schemas for the Party write
 * endpoints. The Zod stage validates shape; the domain stage lifts
 * branded IDs and OIBs into typed values.
 *
 * jsonb-shaped fields (addresses, contacts, bankAccounts, relationships,
 * metadata) are parsed structurally — the same shape conventions as the
 * row→domain mapper on the read path, applied in reverse here. Strict
 * structure: extra keys would silently flow into jsonb columns and
 * surface much later as parser failures on read.
 */

const addressKindEnum = z.enum(['billing', 'shipping', 'registered']);
const addressShape = z.object({
  kind: addressKindEnum,
  street: z.string(),
  city: z.string(),
  postalCode: z.string(),
  country: z.string(),
});

const contactShape = z.object({
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  role: z.string().nullable(),
});

const currencyEnum = z.enum(['EUR', 'USD', 'GBP', 'CHF', 'HRK']);
const bankAccountShape = z.object({
  iban: z.string(),
  swift: z.string().nullable(),
  bankName: z.string(),
  currency: currencyEnum,
  isPrimary: z.boolean(),
});

const relationshipsShape = z.object({
  is_customer: z.boolean(),
  is_supplier: z.boolean(),
  is_employee: z.boolean(),
  is_tax_authority: z.boolean(),
  is_bank: z.boolean(),
  is_self: z.boolean(),
});

const metadataShape = z.record(z.string(), z.unknown());

const partyTaxIdKindEnum = z.enum(['oib', 'vat', 'other']);

const partyTaxIdInputShape = z.object({
  kind: partyTaxIdKindEnum,
  value: z.string().min(1),
  country: z.string().nullable().optional(),
});

/**
 * `type` enum excludes 'self' at the API boundary. The service-layer
 * `CreatePartyInput.type` already excludes it at compile time; this is
 * the runtime mirror so a client can't sneak it through.
 */
export const createPartyBodySchema = z.object({
  legalEntityId: z.string(),
  type: z.enum(['company', 'individual', 'government']),
  legalName: z.string().min(1),
  displayName: z.string().min(1),
  taxIds: z.array(partyTaxIdInputShape).optional(),
  addresses: z.array(addressShape).optional(),
  contacts: z.array(contactShape).optional(),
  bankAccounts: z.array(bankAccountShape).optional(),
  relationships: relationshipsShape.partial().optional(),
  metadata: metadataShape.optional(),
});

export type CreatePartyValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError };

export function parseCreatePartyBody(
  raw: unknown,
): Result<CreatePartyInput, CreatePartyValidationError> {
  const shape = createPartyBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const legalEntityIdResult = parseLegalEntityId(body.legalEntityId);
  if (!isOk(legalEntityIdResult)) {
    return err({ kind: 'InvalidLegalEntityId', details: legalEntityIdResult.error });
  }

  // Build the input only from fields actually present so
  // exactOptionalPropertyTypes is satisfied. The taxIds country defaults
  // to null when omitted (Zod's `.nullable().optional()` allows both).
  const input: CreatePartyInput = {
    legalEntityId: legalEntityIdResult.value,
    type: body.type,
    legalName: body.legalName,
    displayName: body.displayName,
  };
  if (body.taxIds !== undefined) {
    input.taxIds = body.taxIds.map((t) => ({
      kind: t.kind,
      value: t.value,
      country: t.country ?? null,
    }));
  }
  if (body.addresses !== undefined) input.addresses = body.addresses;
  if (body.contacts !== undefined) input.contacts = body.contacts;
  if (body.bankAccounts !== undefined) input.bankAccounts = body.bankAccounts;
  if (body.relationships !== undefined) {
    // Zod's `.partial()` produces fields typed as `boolean | undefined`;
    // under `exactOptionalPropertyTypes`, each `Partial<PartyRelationships>`
    // key must be present-with-boolean or omitted entirely. Drop the
    // explicitly-undefined keys so the assignment is sound.
    type RelKey = keyof CreatePartyInput['relationships'] & string;
    const dest: Record<string, boolean> = {};
    const entries = Object.entries(body.relationships) as Array<[RelKey, boolean | undefined]>;
    for (const [k, v] of entries) {
      if (v !== undefined) dest[k] = v;
    }
    input.relationships = dest;
  }
  if (body.metadata !== undefined) input.metadata = body.metadata;
  return ok(input);
}

/**
 * PATCH body for `updateParty`. All fields optional; an empty body is a
 * no-op return-current-state outcome (idempotency is the priority over
 * "must contain at least one field"). The Zod schema accepts an empty
 * object.
 */
export const updatePartyBodySchema = z.object({
  displayName: z.string().min(1).optional(),
  addresses: z.array(addressShape).optional(),
  contacts: z.array(contactShape).optional(),
  bankAccounts: z.array(bankAccountShape).optional(),
  relationships: relationshipsShape.optional(),
  metadata: metadataShape.optional(),
});

export type UpdatePartyValidationError = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };

export function parseUpdatePartyBody(
  raw: unknown,
): Result<UpdatablePartyRowFields, UpdatePartyValidationError> {
  const shape = updatePartyBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;
  const fields: UpdatablePartyRowFields = {};
  if (body.displayName !== undefined) fields.displayName = body.displayName;
  if (body.addresses !== undefined) fields.addresses = body.addresses;
  if (body.contacts !== undefined) fields.contacts = body.contacts;
  if (body.bankAccounts !== undefined) fields.bankAccounts = body.bankAccounts;
  if (body.relationships !== undefined) fields.relationships = body.relationships;
  if (body.metadata !== undefined) fields.metadata = body.metadata;
  return ok(fields);
}

/**
 * POST /deactivate and POST /reactivate share a body shape: an optional
 * `reason` string. Empty body, missing body, and `{}` all map to "no
 * reason." Extra keys are rejected.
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
 * POST /v1/parties/:id/tax-ids body. The kind enum mirrors the closed
 * set on `party_tax_ids.kind`; the value's OIB-format check happens
 * inside the service via `parseOib` (so the same validation runs for
 * programmatic callers too).
 */
export const addTaxIdBodySchema = z.object({
  kind: partyTaxIdKindEnum,
  value: z.string().min(1),
  country: z.string().nullable().optional(),
});

export type AddTaxIdValidationError = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };

export function parseAddTaxIdBody(
  raw: unknown,
  partyId: PartyId,
): Result<AddPartyTaxIdInput, AddTaxIdValidationError> {
  const shape = addTaxIdBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;
  return ok({
    partyId,
    kind: body.kind,
    value: body.value,
    country: body.country ?? null,
  });
}
