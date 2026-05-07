import {
  type InvalidIdError,
  type LegalEntityId,
  type Result,
  type SourceRecordId,
  err,
  isOk,
  ok,
  parseLegalEntityId,
  parseSourceRecordId,
} from '@bi/core';
import {
  type IngestManualSourceRecordInput,
  SOURCE_SYSTEMS,
  type SourceRecordCursor,
  type SourceRecordListFilters,
  type SourceSystem,
} from '@bi/financial';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../cursors.js';
import { jsonValueSchema } from './json-shapes.js';

/**
 * Two-stage validation for SourceRecord endpoints. Zod validates body
 * shape (including the closed `sourceSystem` enum and the
 * `sourceRecordType` format regex); domain parsers
 * (`parseLegalEntityId`, `parseSourceRecordId`, `decodeCursor`) lift
 * validated strings into branded values.
 *
 * Path UUIDs use `z.string()` then domain `parse*` per the codebase's
 * convention (Zod's `.uuid()` is RFC-strict and rejects sentinel-shaped
 * UUIDs such as `SYSTEM_ACTOR_ID`).
 */

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

const sourceSystemEnum = z.enum(SOURCE_SYSTEMS);
const sourceRecordTypeRegex = /^[a-z][a-z0-9_]*$/u;

// -----------------------------------------------------------------------------
// GET /v1/source-records query
// -----------------------------------------------------------------------------

export const listSourceRecordsQuerySchema = z.object({
  legalEntityId: z.string().optional(),
  sourceSystem: sourceSystemEnum.optional(),
  sourceRecordType: z
    .string()
    .regex(sourceRecordTypeRegex, 'invalid sourceRecordType format')
    .optional(),
  receivedAfter: z.string().datetime().optional(),
  receivedBefore: z.string().datetime().optional(),
  // SHA-256 hex is exactly 64 lowercase hex digits.
  payloadHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/u, 'payloadHash must be a 64-char lowercase hex string')
    .optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListSourceRecordsValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListSourceRecordsQuery = {
  filters: SourceRecordListFilters;
  cursor: SourceRecordCursor | null;
  limit: number;
};

function validateSourceRecordCursor(parsed: unknown): SourceRecordCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.receivedAt !== 'string') {
    throw new Error('cursor.receivedAt: expected string');
  }
  if (typeof obj.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseSourceRecordId(obj.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { receivedAt: obj.receivedAt, id: idResult.value };
}

export function parseListSourceRecordsQuery(
  raw: unknown,
): Result<ParsedListSourceRecordsQuery, ListSourceRecordsValidationError> {
  const shape = listSourceRecordsQuerySchema.safeParse(raw);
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

  let cursor: SourceRecordCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateSourceRecordCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  const filters: SourceRecordListFilters = {};
  if (legalEntityId !== undefined) filters.legalEntityId = legalEntityId;
  if (q.sourceSystem !== undefined) filters.sourceSystem = q.sourceSystem as SourceSystem;
  if (q.sourceRecordType !== undefined) filters.sourceRecordType = q.sourceRecordType;
  if (q.receivedAfter !== undefined) filters.receivedAfter = new Date(q.receivedAfter);
  if (q.receivedBefore !== undefined) filters.receivedBefore = new Date(q.receivedBefore);
  if (q.payloadHash !== undefined) filters.payloadHash = q.payloadHash;

  return ok({
    filters,
    cursor,
    limit: q.limit ?? DEFAULT_LIST_LIMIT,
  });
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedSourceRecordIdParam =
  | { kind: 'ok'; id: SourceRecordId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_source_record_id'; details: InvalidIdError };

export function parseSourceRecordIdPathParam(raw: unknown): ParsedSourceRecordIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseSourceRecordId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_source_record_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

// -----------------------------------------------------------------------------
// POST /v1/source-records/manual body
// -----------------------------------------------------------------------------

export const ingestManualSourceRecordBodySchema = z
  .object({
    legalEntityId: z.string(),
    sourceRecordType: z.string().regex(sourceRecordTypeRegex, 'invalid sourceRecordType format'),
    externalId: z.string().min(1),
    rawPayload: jsonValueSchema,
    sourceTimestamp: z.string().datetime().optional(),
    notes: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type IngestManualSourceRecordValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError };

export function parseIngestManualSourceRecordBody(
  raw: unknown,
): Result<IngestManualSourceRecordInput, IngestManualSourceRecordValidationError> {
  const shape = ingestManualSourceRecordBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const legalEntityIdResult = parseLegalEntityId(body.legalEntityId);
  if (!isOk(legalEntityIdResult)) {
    return err({ kind: 'InvalidLegalEntityId', details: legalEntityIdResult.error });
  }

  const input: IngestManualSourceRecordInput = {
    legalEntityId: legalEntityIdResult.value,
    sourceRecordType: body.sourceRecordType,
    externalId: body.externalId,
    rawPayload: body.rawPayload,
  };
  if (body.sourceTimestamp !== undefined) {
    input.sourceTimestamp = new Date(body.sourceTimestamp);
  }
  if (body.notes !== undefined) input.notes = body.notes;
  if (body.metadata !== undefined) input.metadata = body.metadata;
  return ok(input);
}

// -----------------------------------------------------------------------------
// PATCH /v1/source-records/:id/notes body
// -----------------------------------------------------------------------------

export const updateSourceRecordNotesBodySchema = z
  .object({
    notes: z.union([z.string(), z.null()]),
  })
  .strict();

export type UpdateSourceRecordNotesValidationError = {
  kind: 'InvalidBody';
  issues: z.core.$ZodIssue[];
};

export function parseUpdateSourceRecordNotesBody(
  raw: unknown,
): Result<{ notes: string | null }, UpdateSourceRecordNotesValidationError> {
  const shape = updateSourceRecordNotesBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  return ok({ notes: shape.data.notes });
}
